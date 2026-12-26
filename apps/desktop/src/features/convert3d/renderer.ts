import {
  cleanupGrid,
  ditherThreshold,
  extractPalette,
  labToLch,
  lchToRgbInGamut,
  outlineMask,
  PaletteMatcher,
  parseHex,
  rgba,
  rgbToOklab,
  unpack,
  type Color,
  type Image,
} from "@oxel/core";
import {
  clamp,
  DEG2RAD,
  mat3NormalFromMat4,
  mat4FromTRS,
  mat4Identity,
  mat4LookAt,
  mat4Multiply,
  mat4Ortho,
  mat4Perspective,
  mat4RotateZ,
  quatNormalize,
  quatSlerp,
  vec3Lerp,
  vec3Normalize,
} from "./math";
import type {
  AnimChannel3D,
  AnimationClip3D,
  CameraConfig,
  CameraPreset,
  LightConfig,
  Mat4,
  Quat,
  RasterBuffer,
  RenderResult,
  Scene3D,
  StyleConfig,
  Vec3,
} from "./types";

// ---------- Defaults & Camera Presets ----------

export const CAMERA_PRESETS: Record<CameraPreset, Partial<CameraConfig>> = {
  front: { yaw: 0, pitch: 0, roll: 0, projection: "orthographic", panX: 0, panY: 0 },
  side: { yaw: 90, pitch: 0, roll: 0, projection: "orthographic", panX: 0, panY: 0 },
  iso: { yaw: 45, pitch: 35.264, roll: 0, projection: "orthographic", panX: 0, panY: 0 },
  "three-quarter": { yaw: 34, pitch: 22, roll: 0, projection: "orthographic", panX: 0, panY: 0 },
  turntable: { yaw: 0, pitch: 18, roll: 0, projection: "orthographic", panX: 0, panY: 0 },
};

export function defaultCameraConfig(preset: CameraPreset = "three-quarter"): CameraConfig {
  return {
    yaw: 34,
    pitch: 22,
    roll: 0,
    projection: "orthographic",
    zoom: 1,
    panX: 0,
    panY: 0,
    fov: 38,
    ...CAMERA_PRESETS[preset],
  };
}

export function defaultLightConfig(): LightConfig {
  return {
    azimuth: -38,
    elevation: 44,
    ambient: 0.36,
    rimStrength: 0.35,
    rimColor: [0.9, 0.95, 1.0],
    toonBands: 4,
    shadowTint: [0.8, 0.84, 0.98],
    highlightTint: [1.1, 1.06, 0.98],
  };
}

export function defaultStyleConfig(width = 48, height = 48): StyleConfig {
  return {
    width,
    height,
    paletteMode: "extract",
    maxColors: 16,
    dither: "bayer2",
    ditherStrength: 0.35,
    outline: "selout",
    outlineColor: "#14101c",
    cleanup: true,
    bakeNormalLayer: false,
    supersample: 1,
  };
}

// ---------- Animation Evaluation ----------

function sampleChannel(ch: AnimChannel3D, time: number): Float32Array {
  const times = ch.times;
  const n = times.length;
  const stride = ch.path === "rotation" ? 4 : 3;
  const out = new Float32Array(stride);
  if (n === 0) return out;

  const isCubic = ch.interpolation === "CUBICSPLINE";
  const valueAt = (idx: number, dst: Float32Array) => {
    const base = isCubic ? (idx * 3 + 1) * stride : idx * stride;
    for (let k = 0; k < stride; k++) dst[k] = ch.values[base + k] ?? 0;
  };

  if (n === 1 || time <= times[0]!) {
    valueAt(0, out);
    return out;
  }
  if (time >= times[n - 1]!) {
    valueAt(n - 1, out);
    return out;
  }

  // Binary search segment [lo, lo+1]
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! <= time) lo = mid;
    else hi = mid;
  }
  const t0 = times[lo]!;
  const t1 = times[lo + 1]!;
  const dt = Math.max(1e-6, t1 - t0);
  const alpha = clamp((time - t0) / dt, 0, 1);

  if (ch.interpolation === "STEP") {
    valueAt(lo, out);
    return out;
  }

  if (isCubic) {
    const t2 = alpha * alpha;
    const t3 = t2 * alpha;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + alpha;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    const b0 = lo * 3 * stride;
    const b1 = (lo + 1) * 3 * stride;
    for (let k = 0; k < stride; k++) {
      const p0 = ch.values[b0 + stride + k]!;
      const m0 = ch.values[b0 + 2 * stride + k]! * dt;
      const p1 = ch.values[b1 + stride + k]!;
      const m1 = ch.values[b1 + k]! * dt;
      out[k] = h00 * p0 + h10 * m0 + h01 * p1 + h11 * m1;
    }
    if (stride === 4) {
      const q = quatNormalize([out[0]!, out[1]!, out[2]!, out[3]!]);
      out.set(q);
    }
    return out;
  }

  // LINEAR
  const a = new Float32Array(stride);
  const b = new Float32Array(stride);
  valueAt(lo, a);
  valueAt(lo + 1, b);
  if (stride === 4) {
    const q = quatSlerp([a[0]!, a[1]!, a[2]!, a[3]!], [b[0]!, b[1]!, b[2]!, b[3]!], alpha);
    out.set(q);
  } else {
    const v = vec3Lerp([a[0]!, a[1]!, a[2]!], [b[0]!, b[1]!, b[2]!], alpha);
    out.set(v);
  }
  return out;
}

export interface EvaluatedNode {
  world: Mat4;
  meshIndices: number[];
}

export function evaluateScenePose(
  scene: Scene3D,
  clipName?: string,
  timeSec = 0,
): EvaluatedNode[] {
  const clip: AnimationClip3D | undefined = clipName
    ? scene.animations.find((a) => a.name === clipName)
    : undefined;

  const overrides = new Map<
    number,
    { translation?: Vec3; rotation?: Quat; scale?: Vec3 }
  >();

  if (clip && clip.duration > 0) {
    const wrapped = ((timeSec % clip.duration) + clip.duration) % clip.duration;
    for (const ch of clip.channels) {
      const sampled = sampleChannel(ch, wrapped);
      let entry = overrides.get(ch.nodeIndex);
      if (!entry) {
        entry = {};
        overrides.set(ch.nodeIndex, entry);
      }
      if (ch.path === "translation") {
        entry.translation = [sampled[0]!, sampled[1]!, sampled[2]!];
      } else if (ch.path === "rotation") {
        entry.rotation = [sampled[0]!, sampled[1]!, sampled[2]!, sampled[3]!];
      } else if (ch.path === "scale") {
        entry.scale = [sampled[0]!, sampled[1]!, sampled[2]!];
      }
    }
  }

  const out: EvaluatedNode[] = [];
  const visit = (nodeIdx: number, parentMat: Mat4) => {
    const node = scene.nodes[nodeIdx];
    if (!node) return;
    const ov = overrides.get(nodeIdx);
    const local =
      !ov && node.matrix
        ? node.matrix
        : mat4FromTRS(
            ov?.translation ?? node.translation,
            ov?.rotation ?? node.rotation,
            ov?.scale ?? node.scale,
          );
    const world = mat4Multiply(parentMat, local);
    if (node.meshIndices.length > 0) {
      out.push({ world, meshIndices: node.meshIndices });
    }
    for (const child of node.children) visit(child, world);
  };

  const identity = mat4Identity();
  for (const r of scene.rootNodes) visit(r, identity);
  return out;
}

// ---------- Camera Matrices ----------

export function buildCameraMatrices(
  scene: Scene3D,
  camera: CameraConfig,
  width: number,
  height: number,
): { view: Mat4; proj: Mat4; viewProj: Mat4 } {
  const { center, radius } = scene.bounds;
  const yaw = camera.yaw * DEG2RAD;
  const pitch = clamp(camera.pitch, -85, 85) * DEG2RAD;
  const roll = camera.roll * DEG2RAD;
  const zoom = clamp(camera.zoom, 0.2, 6);
  const aspect = width / Math.max(1, height);

  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);
  const dir: Vec3 = [cosP * Math.sin(yaw), sinP, cosP * Math.cos(yaw)];

  const fovRad = clamp(camera.fov, 15, 90) * DEG2RAD;
  const fitRadius = radius * 1.12;
  const dist =
    camera.projection === "perspective"
      ? fitRadius / (Math.sin(fovRad * 0.5) * zoom)
      : fitRadius * 3.0;

  const eye: Vec3 = [
    center[0] + dir[0] * dist,
    center[1] + dir[1] * dist,
    center[2] + dir[2] * dist,
  ];

  let view = mat4LookAt(eye, center, [0, 1, 0]);
  if (Math.abs(roll) > 1e-5) {
    view = mat4Multiply(mat4RotateZ(roll), view);
  }

  let proj: Mat4;
  if (camera.projection === "orthographic") {
    const halfH = fitRadius / zoom;
    const halfW = halfH * aspect;
    const ox = -camera.panX * halfW;
    const oy = camera.panY * halfH;
    proj = mat4Ortho(
      -halfW + ox,
      halfW + ox,
      -halfH + oy,
      halfH + oy,
      Math.max(0.01, dist - radius * 3.5),
      dist + radius * 3.5,
    );
  } else {
    proj = mat4Perspective(
      fovRad,
      aspect,
      Math.max(0.02, dist - radius * 2.5),
      dist + radius * 4.0,
    );
    // Apply screen-space pan in NDC
    proj[12] = (proj[12] ?? 0) + camera.panX;
    proj[13] = (proj[13] ?? 0) - camera.panY;
  }

  return { view, proj, viewProj: mat4Multiply(proj, view) };
}

// ---------- Deterministic Software Z-Buffer Rasterizer ----------

function lightVectorViewSpace(light: LightConfig): Vec3 {
  const az = light.azimuth * DEG2RAD;
  const el = clamp(light.elevation, -75, 89) * DEG2RAD;
  const cosE = Math.cos(el);
  return vec3Normalize([Math.sin(az) * cosE, Math.sin(el), Math.cos(az) * cosE]);
}

function edgeFn(ax: number, ay: number, bx: number, by: number, px: number, py: number): number {
  return (px - ax) * (by - ay) - (py - ay) * (bx - ax);
}

function isTopLeftEdge(ax: number, ay: number, bx: number, by: number): boolean {
  // With edgeFn > 0 for front-facing CCW triangles in Y-down screen space:
  // left edges go top->bottom (dy > 0) and top horizontal edges go right->left (dy == 0, dx < 0).
  const dy = by - ay;
  const dx = bx - ax;
  return dy > 0 || (dy === 0 && dx < 0);
}

/**
 * Pure deterministic software triangle rasterizer with exact pixel-center sampling,
 * perspective-correct interpolation, Z-buffer, cel/toon lighting, rim lighting,
 * and tangent/camera-space normal map output.
 */
export function rasterizeScene(
  scene: Scene3D,
  camera: CameraConfig,
  light: LightConfig,
  width: number,
  height: number,
  clipName?: string,
  timeSec = 0,
  softBandsForDither = false,
): RasterBuffer {
  const count = width * height;
  const rgbaBuf = new Uint8ClampedArray(count * 4);
  const normalsBuf = new Uint32Array(count);
  const depthBuf = new Float32Array(count);
  depthBuf.fill(Infinity);
  const solidBuf = new Uint8Array(count);

  const { view, proj } = buildCameraMatrices(scene, camera, width, height);
  const nodes = evaluateScenePose(scene, clipName, timeSec);
  const L = lightVectorViewSpace(light);
  const bands = Math.max(2, Math.min(6, Math.round(light.toonBands)));
  const amb = clamp(light.ambient, 0, 0.95);
  const rimStr = clamp(light.rimStrength, 0, 1.5);
  const isPersp = camera.projection === "perspective";

  for (const evalNode of nodes) {
    const modelView = mat4Multiply(view, evalNode.world);
    const mvp = mat4Multiply(proj, modelView);
    const normMat = mat3NormalFromMat4(modelView);

    for (const mIdx of evalNode.meshIndices) {
      const mesh = scene.meshes[mIdx];
      if (!mesh) continue;
      const mat = scene.materials[mesh.materialIndex] ?? scene.materials[0]!;
      const pos = mesh.positions;
      const nrm = mesh.normals;
      const uvs = mesh.uvs;
      const cols = mesh.colors;
      const idx = mesh.indices;
      const tex = mat.texture;

      for (let t = 0; t + 2 < idx.length; t += 3) {
        const i0 = idx[t]!;
        const i1 = idx[t + 1]!;
        const i2 = idx[t + 2]!;

        // Transform positions to clip space
        const px0 = pos[i0 * 3]!;
        const py0 = pos[i0 * 3 + 1]!;
        const pz0 = pos[i0 * 3 + 2]!;
        const px1 = pos[i1 * 3]!;
        const py1 = pos[i1 * 3 + 1]!;
        const pz1 = pos[i1 * 3 + 2]!;
        const px2 = pos[i2 * 3]!;
        const py2 = pos[i2 * 3 + 1]!;
        const pz2 = pos[i2 * 3 + 2]!;

        const cx0 = mvp[0]! * px0 + mvp[4]! * py0 + mvp[8]! * pz0 + mvp[12]!;
        const cy0 = mvp[1]! * px0 + mvp[5]! * py0 + mvp[9]! * pz0 + mvp[13]!;
        const cz0 = mvp[2]! * px0 + mvp[6]! * py0 + mvp[10]! * pz0 + mvp[14]!;
        const cw0 = mvp[3]! * px0 + mvp[7]! * py0 + mvp[11]! * pz0 + mvp[15]!;

        const cx1 = mvp[0]! * px1 + mvp[4]! * py1 + mvp[8]! * pz1 + mvp[12]!;
        const cy1 = mvp[1]! * px1 + mvp[5]! * py1 + mvp[9]! * pz1 + mvp[13]!;
        const cz1 = mvp[2]! * px1 + mvp[6]! * py1 + mvp[10]! * pz1 + mvp[14]!;
        const cw1 = mvp[3]! * px1 + mvp[7]! * py1 + mvp[11]! * pz1 + mvp[15]!;

        const cx2 = mvp[0]! * px2 + mvp[4]! * py2 + mvp[8]! * pz2 + mvp[12]!;
        const cy2 = mvp[1]! * px2 + mvp[5]! * py2 + mvp[9]! * pz2 + mvp[13]!;
        const cz2 = mvp[2]! * px2 + mvp[6]! * py2 + mvp[10]! * pz2 + mvp[14]!;
        const cw2 = mvp[3]! * px2 + mvp[7]! * py2 + mvp[11]! * pz2 + mvp[15]!;

        if (cw0 <= 1e-4 || cw1 <= 1e-4 || cw2 <= 1e-4) continue;

        const invW0 = 1 / cw0;
        const invW1 = 1 / cw1;
        const invW2 = 1 / cw2;

        // Screen coordinates (origin top-left)
        let sx0 = (cx0 * invW0 * 0.5 + 0.5) * width;
        let sy0 = (0.5 - cy0 * invW0 * 0.5) * height;
        const sz0 = cz0 * invW0;

        let sx1 = (cx1 * invW1 * 0.5 + 0.5) * width;
        let sy1 = (0.5 - cy1 * invW1 * 0.5) * height;
        let sz1 = cz1 * invW1;

        let sx2 = (cx2 * invW2 * 0.5 + 0.5) * width;
        let sy2 = (0.5 - cy2 * invW2 * 0.5) * height;
        let sz2 = cz2 * invW2;

        // Signed area in Y-down screen space: front-facing CCW in NDC has edgeFn(s0, s1, s2) > 0.
        const signedArea = edgeFn(sx0, sy0, sx1, sy1, sx2, sy2);
        if (Math.abs(signedArea) < 1e-6) continue;
        const isBackface = signedArea < 0;
        if (isBackface && !mat.doubleSided) continue;

        // Transform vertex normals into view space
        const xformN = (vi: number, flip: number): Vec3 => {
          const nx = nrm[vi * 3]!;
          const ny = nrm[vi * 3 + 1]!;
          const nz = nrm[vi * 3 + 2]!;
          const vx = (normMat[0]! * nx + normMat[3]! * ny + normMat[6]! * nz) * flip;
          const vy = (normMat[1]! * nx + normMat[4]! * ny + normMat[7]! * nz) * flip;
          const vz = (normMat[2]! * nx + normMat[5]! * ny + normMat[8]! * nz) * flip;
          const len = Math.hypot(vx, vy, vz) || 1;
          return [vx / len, vy / len, vz / len];
        };

        const flipN = isBackface ? -1 : 1;
        let vn0 = xformN(i0, flipN);
        let vn1 = xformN(i1, flipN);
        let vn2 = xformN(i2, flipN);

        let u0 = uvs ? uvs[i0 * 2]! : 0;
        let v0 = uvs ? uvs[i0 * 2 + 1]! : 0;
        let u1 = uvs ? uvs[i1 * 2]! : 0;
        let v1 = uvs ? uvs[i1 * 2 + 1]! : 0;
        let u2 = uvs ? uvs[i2 * 2]! : 0;
        let v2 = uvs ? uvs[i2 * 2 + 1]! : 0;

        let cr0 = cols ? cols[i0 * 4]! : 1;
        let cg0 = cols ? cols[i0 * 4 + 1]! : 1;
        let cb0 = cols ? cols[i0 * 4 + 2]! : 1;
        let cr1 = cols ? cols[i1 * 4]! : 1;
        let cg1 = cols ? cols[i1 * 4 + 1]! : 1;
        let cb1 = cols ? cols[i1 * 4 + 2]! : 1;
        let cr2 = cols ? cols[i2 * 4]! : 1;
        let cg2 = cols ? cols[i2 * 4 + 1]! : 1;
        let cb2 = cols ? cols[i2 * 4 + 2]! : 1;

        let iw0 = invW0;
        let iw1 = invW1;
        let iw2 = invW2;

        // Normalize double-sided backfaces so edge area is always positive (> 0).
        if (isBackface) {
          // Swap vertex 1 and 2
          [sx1, sx2] = [sx2, sx1];
          [sy1, sy2] = [sy2, sy1];
          [sz1, sz2] = [sz2, sz1];
          [iw1, iw2] = [iw2, iw1];
          [vn1, vn2] = [vn2, vn1];
          [u1, u2] = [u2, u1];
          [v1, v2] = [v2, v1];
          [cr1, cr2] = [cr2, cr1];
          [cg1, cg2] = [cg2, cg1];
          [cb1, cb2] = [cb2, cb1];
        }

        const area = edgeFn(sx0, sy0, sx1, sy1, sx2, sy2);
        if (area <= 1e-6) continue;
        const invArea = 1 / area;

        const minX = Math.max(0, Math.floor(Math.min(sx0, sx1, sx2)));
        const maxX = Math.min(width - 1, Math.ceil(Math.max(sx0, sx1, sx2)) - 1);
        const minY = Math.max(0, Math.floor(Math.min(sy0, sy1, sy2)));
        const maxY = Math.min(height - 1, Math.ceil(Math.max(sy0, sy1, sy2)) - 1);
        if (minX > maxX || minY > maxY) continue;

        const bias0 = isTopLeftEdge(sx1, sy1, sx2, sy2) ? 0 : -1e-5;
        const bias1 = isTopLeftEdge(sx2, sy2, sx0, sy0) ? 0 : -1e-5;
        const bias2 = isTopLeftEdge(sx0, sy0, sx1, sy1) ? 0 : -1e-5;

        for (let y = minY; y <= maxY; y++) {
          const py = y + 0.5;
          for (let x = minX; x <= maxX; x++) {
            const px = x + 0.5;
            const e0 = edgeFn(sx1, sy1, sx2, sy2, px, py);
            const e1 = edgeFn(sx2, sy2, sx0, sy0, px, py);
            const e2 = edgeFn(sx0, sy0, sx1, sy1, px, py);
            if (e0 < bias0 || e1 < bias1 || e2 < bias2) continue;

            const l0 = e0 * invArea;
            const l1 = e1 * invArea;
            const l2 = e2 * invArea;

            const z = l0 * sz0 + l1 * sz1 + l2 * sz2;
            if (z < -1.001 || z > 1.001) continue;
            const pi = y * width + x;
            if (z >= depthBuf[pi]!) continue;

            // Perspective-correct weights
            let b0 = l0;
            let b1 = l1;
            let b2 = l2;
            if (isPersp) {
              const p0 = l0 * iw0;
              const p1 = l1 * iw1;
              const p2 = l2 * iw2;
              const pSum = p0 + p1 + p2 || 1;
              b0 = p0 / pSum;
              b1 = p1 / pSum;
              b2 = p2 / pSum;
            }

            // Base material + vertex color + optional texture
            let br = mat.baseColor[0] * (b0 * cr0 + b1 * cr1 + b2 * cr2);
            let bg = mat.baseColor[1] * (b0 * cg0 + b1 * cg1 + b2 * cg2);
            let bb = mat.baseColor[2] * (b0 * cb0 + b1 * cb1 + b2 * cb2);
            let ba = mat.baseColor[3];

            if (tex && uvs) {
              const tu = b0 * u0 + b1 * u1 + b2 * u2;
              const tv = b0 * v0 + b1 * v1 + b2 * v2;
              const tx = (((Math.floor(tu * tex.width) % tex.width) + tex.width) % tex.width);
              const ty = (((Math.floor(tv * tex.height) % tex.height) + tex.height) % tex.height);
              const to = (ty * tex.width + tx) * 4;
              const ta = tex.data[to + 3]! / 255;
              if (ta < 0.5) continue; // crisp alpha cutout
              br *= tex.data[to]! / 255;
              bg *= tex.data[to + 1]! / 255;
              bb *= tex.data[to + 2]! / 255;
              ba *= ta;
            }
            if (ba < 0.5) continue;

            depthBuf[pi] = z;
            solidBuf[pi] = 1;

            // Interpolated view-space normal
            let nx = b0 * vn0[0] + b1 * vn1[0] + b2 * vn2[0];
            let ny = b0 * vn0[1] + b1 * vn1[1] + b2 * vn2[1];
            let nz = b0 * vn0[2] + b1 * vn1[2] + b2 * vn2[2];
            const nLen = Math.hypot(nx, ny, nz) || 1;
            nx /= nLen;
            ny /= nLen;
            nz /= nLen;

            // Store OpenGL tangent/view-space normal (R=X, G=Y-up, B=Z-out)
            normalsBuf[pi] = rgba(
              Math.round(clamp(nx * 0.5 + 0.5, 0, 1) * 255),
              Math.round(clamp(ny * 0.5 + 0.5, 0, 1) * 255),
              Math.round(clamp(nz * 0.5 + 0.5, 0, 1) * 255),
              255,
            );

            // Cel/Toon diffuse lighting
            const ndl = clamp(nx * L[0] + ny * L[1] + nz * L[2], 0, 1);
            const stepped = Math.min(bands - 1, Math.floor(ndl * bands)) / (bands - 1);
            // When dithering is active, keep a small continuous component so Bayer dither breaks band seams cleanly
            const shade = softBandsForDither ? stepped * 0.65 + ndl * 0.35 : stepped;

            const lit = amb + (1 - amb) * shade;
            // Subtle hue shift: cool in shadows, warm in highlights
            const shT = 1 - shade;
            const hiT = shade;
            const tr = light.shadowTint[0] * shT + light.highlightTint[0] * hiT;
            const tg = light.shadowTint[1] * shT + light.highlightTint[1] * hiT;
            const tb = light.shadowTint[2] * shT + light.highlightTint[2] * hiT;

            // Rim lighting around silhouette edges
            const ndv = clamp(nz, 0, 1);
            const rim = Math.pow(1 - ndv, 2.4) * rimStr * (0.35 + 0.65 * ndl);

            const fr = clamp(br * lit * tr + rim * light.rimColor[0] + mat.emissive[0], 0, 1);
            const fg = clamp(bg * lit * tg + rim * light.rimColor[1] + mat.emissive[1], 0, 1);
            const fb = clamp(bb * lit * tb + rim * light.rimColor[2] + mat.emissive[2], 0, 1);

            const po = pi * 4;
            rgbaBuf[po] = Math.round(fr * 255);
            rgbaBuf[po + 1] = Math.round(fg * 255);
            rgbaBuf[po + 2] = Math.round(fb * 255);
            rgbaBuf[po + 3] = 255;
          }
        }
      }
    }
  }

  return { width, height, rgba: rgbaBuf, normals: normalsBuf, depth: depthBuf, solid: solidBuf };
}

/** 2x2 crisp coverage-preserving downsample (nearest-depth winner inside each 2x2 block, zero color blurring!). */
function downsample2xCrisp(hi: RasterBuffer, w: number, h: number): RasterBuffer {
  const count = w * h;
  const rgbaBuf = new Uint8ClampedArray(count * 4);
  const normalsBuf = new Uint32Array(count);
  const depthBuf = new Float32Array(count);
  depthBuf.fill(Infinity);
  const solidBuf = new Uint8Array(count);

  const hw = hi.width;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let covered = 0;
      let bestIdx = -1;
      let bestZ = Infinity;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const si = (y * 2 + dy) * hw + (x * 2 + dx);
          if (hi.solid[si]) {
            covered++;
            const z = hi.depth[si]!;
            if (z < bestZ) {
              bestZ = z;
              bestIdx = si;
            }
          }
        }
      }
      if (covered >= 2 && bestIdx >= 0) {
        const di = y * w + x;
        solidBuf[di] = 1;
        depthBuf[di] = bestZ;
        normalsBuf[di] = hi.normals[bestIdx]!;
        rgbaBuf[di * 4] = hi.rgba[bestIdx * 4]!;
        rgbaBuf[di * 4 + 1] = hi.rgba[bestIdx * 4 + 1]!;
        rgbaBuf[di * 4 + 2] = hi.rgba[bestIdx * 4 + 2]!;
        rgbaBuf[di * 4 + 3] = 255;
      }
    }
  }
  return { width: w, height: h, rgba: rgbaBuf, normals: normalsBuf, depth: depthBuf, solid: solidBuf };
}

// ---------- Pixel-Art Stylization Pipeline ----------

function unpackToImage(normals: Uint32Array, width: number, height: number): Image {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < normals.length; i++) {
    const c = normals[i]!;
    if (!c) continue;
    const [r, g, b, a] = unpack(c);
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  return { width, height, data };
}

export function indexedToImage(indexed: Uint8Array, palette: Color[], width: number, height: number): Image {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < indexed.length; i++) {
    const idx = indexed[i]!;
    if (!idx) continue;
    const c = palette[idx] ?? 0;
    const [r, g, b, a] = unpack(c);
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  return { width, height, data };
}

function darkenForSelout(c: Color): Color {
  const [r, g, b] = unpack(c);
  const [L, C, h] = labToLch(rgbToOklab(r, g, b));
  // Darken strongly and shift hue subtly toward cool blue-violet (-1.9 rad)
  const L2 = Math.max(0.11, L * 0.44);
  const C2 = Math.min(0.16, C * 0.85 + 0.015);
  const target = -1.85;
  const delta = Math.atan2(Math.sin(target - h), Math.cos(target - h));
  const h2 = h + Math.sign(delta) * Math.min(Math.abs(delta), 0.35);
  const [rr, gg, bb] = lchToRgbInGamut([L2, C2, h2]);
  return rgba(rr, gg, bb);
}

function safeParseHex(hex: string, fallback = 0x14101cff): Color {
  try {
    return parseHex(hex);
  } catch {
    return fallback;
  }
}

/**
 * Quantize a rasterized buffer using a provided (or auto-extracted) palette,
 * ordered dithering, orphan cleanup, and dark/selout outline.
 */
export function stylizeRasterBuffer(
  buf: RasterBuffer,
  style: StyleConfig,
  fixedPalette?: Color[],
): RenderResult {
  const { width, height } = buf;
  const shadedImage: Image = { width, height, data: buf.rgba };
  const normalImage = unpackToImage(buf.normals, width, height);

  // Build palette (index 0 is always 0 transparent)
  const canExtendPalette = style.paletteMode === "extract" && !fixedPalette;
  let palette: Color[];
  if (fixedPalette && fixedPalette.length > 1) {
    palette = [0, ...fixedPalette.slice(1)];
  } else {
    const k = clamp(Math.round(style.maxColors), 2, 64);
    const extracted = extractPalette(shadedImage, k);
    palette = extracted.length > 0 ? [0, ...extracted] : [0, rgba(200, 200, 200)];
  }

  // Reserve/add outline color if needed
  let darkOutlineIdx = 1;
  if (style.outline === "dark") {
    const targetCol = safeParseHex(style.outlineColor);
    const existing = palette.findIndex((c, i) => i > 0 && c === targetCol);
    if (existing > 0) {
      darkOutlineIdx = existing;
    } else if (canExtendPalette && palette.length < 256) {
      darkOutlineIdx = palette.length;
      palette.push(targetCol);
    } else {
      const m = new PaletteMatcher(palette);
      const [r, g, b] = unpack(targetCol);
      darkOutlineIdx = m.nearest(r, g, b);
    }
  }

  // Quantize filled pixels with optional ordered dithering
  const matcher = new PaletteMatcher(palette);
  let indexed = new Uint8Array(width * height);
  const ditherStr = clamp(style.ditherStrength, 0, 1);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!buf.solid[i]) continue;
      const r = buf.rgba[i * 4]!;
      const g = buf.rgba[i * 4 + 1]!;
      const b = buf.rgba[i * 4 + 2]!;
      if (style.dither === "none" || ditherStr <= 0.01) {
        indexed[i] = matcher.nearest(r, g, b);
      } else {
        const [a, bIdx, t] = matcher.nearestPair(r, g, b);
        const thresh = ditherThreshold(style.dither, x, y);
        indexed[i] = t * ditherStr * 1.15 > thresh ? bIdx : a;
      }
    }
  }

  // Optional orphan cleanup (preserves high-contrast intentional features like eyes/glints)
  if (style.cleanup) {
    const cleaned = cleanupGrid(indexed, width, height, ["orphans"], { palette });
    indexed = new Uint8Array(cleaned.grid);
  }

  // Optional outline pass (dark or selective colored outline)
  const finalSolid = new Uint8Array(width * height);
  for (let i = 0; i < indexed.length; i++) finalSolid[i] = indexed[i] ? 1 : 0;

  if (style.outline !== "none") {
    const outMask = outlineMask(finalSolid, width, height, "outside", false);
    if (style.outline === "dark") {
      for (let i = 0; i < outMask.length; i++) {
        if (outMask[i]) indexed[i] = darkOutlineIdx;
      }
    } else if (style.outline === "selout") {
      // Compute selective darkened outline color per adjacent fill swatch
      const seloutCache = new Map<number, number>();
      const dirs: [number, number][] = [[0, -1], [0, 1], [-1, 0], [1, 0]];
      const seloutMatcher = new PaletteMatcher(palette);

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = y * width + x;
          if (!outMask[i]) continue;
          // Pick the most prominent adjacent solid color (prefer upper/left neighbor for classic light-aware selout)
          let neighborIdx = 0;
          for (const [dx, dy] of dirs) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx >= 0 && ny >= 0 && nx < width && ny < height) {
              const nv = indexed[ny * width + nx]!;
              if (nv > 0) {
                neighborIdx = nv;
                break;
              }
            }
          }
          if (!neighborIdx) continue;
          let outlineIdx = seloutCache.get(neighborIdx);
          if (outlineIdx === undefined) {
            const darkened = darkenForSelout(palette[neighborIdx]!);
            const [dr, dg, db] = unpack(darkened);
            if (canExtendPalette && palette.length < Math.min(256, style.maxColors + 8)) {
              const dup = palette.findIndex((c, idx) => idx > 0 && c === darkened);
              if (dup > 0) {
                outlineIdx = dup;
              } else {
                outlineIdx = palette.length;
                palette.push(darkened);
              }
            } else {
              outlineIdx = seloutMatcher.nearest(dr, dg, db);
            }
            seloutCache.set(neighborIdx, outlineIdx);
          }
          indexed[i] = outlineIdx;
        }
      }
    }
  }

  let coveredPixels = 0;
  for (let i = 0; i < indexed.length; i++) {
    if (indexed[i]) {
      finalSolid[i] = 1;
      coveredPixels++;
    }
  }

  const pixelImage = indexedToImage(indexed, palette, width, height);

  return {
    width,
    height,
    pixelImage,
    shadedImage,
    normalImage,
    normals: buf.normals,
    indexed,
    palette,
    solid: finalSolid,
    coveredPixels,
  };
}

/**
 * Full single-frame 3D-to-2D pixel-art render pipeline.
 * 100% deterministic for identical inputs.
 */
export function renderSceneToPixelArt(
  scene: Scene3D,
  camera: CameraConfig,
  light: LightConfig,
  style: StyleConfig,
  opts: {
    clipName?: string;
    timeSec?: number;
    documentPalette?: Color[];
    fixedPalette?: Color[];
  } = {},
): RenderResult {
  const w = clamp(Math.round(style.width), 8, 256);
  const h = clamp(Math.round(style.height), 8, 256);
  const ss = style.supersample === 2 ? 2 : 1;
  const softBands = style.dither !== "none" && style.ditherStrength > 0.05;

  const rawBuf = rasterizeScene(scene, camera, light, w * ss, h * ss, opts.clipName, opts.timeSec ?? 0, softBands);
  const buf = ss === 2 ? downsample2xCrisp(rawBuf, w, h) : rawBuf;

  const forcedPalette =
    opts.fixedPalette ??
    (style.paletteMode === "document" && opts.documentPalette && opts.documentPalette.length > 1
      ? opts.documentPalette
      : undefined);

  return stylizeRasterBuffer(buf, style, forcedPalette);
}

/**
 * Extract a unified palette across multiple rasterized frames so animations
 * and turntables never flicker or palette-boil between frames!
 */
export function buildUnifiedPalette(
  buffers: RasterBuffer[],
  style: StyleConfig,
  documentPalette?: Color[],
): Color[] {
  if (style.paletteMode === "document" && documentPalette && documentPalette.length > 1) {
    return [0, ...documentPalette.slice(1)];
  }
  if (buffers.length === 0) return [0, rgba(200, 200, 200)];
  const w = buffers[0]!.width;
  const h = buffers[0]!.height;
  // Stitch buffers vertically into a composite image for OKLab k-means
  const combined = new Uint8ClampedArray(w * h * buffers.length * 4);
  for (let i = 0; i < buffers.length; i++) {
    combined.set(buffers[i]!.rgba, i * w * h * 4);
  }
  const k = clamp(Math.round(style.maxColors), 2, 64);
  const extracted = extractPalette({ width: w, height: h * buffers.length, data: combined }, k);
  const palette: Color[] = extracted.length > 0 ? [0, ...extracted] : [0, rgba(200, 200, 200)];

  if (style.outline === "dark") {
    const oc = safeParseHex(style.outlineColor);
    if (!palette.includes(oc) && palette.length < 256) palette.push(oc);
  } else if (style.outline === "selout") {
    // Pre-add up to 6 darkened outline shades for consistent cross-frame selout
    const baseLen = palette.length;
    const step = Math.max(1, Math.floor((baseLen - 1) / 6));
    for (let i = 1; i < baseLen && palette.length < Math.min(256, k + 8); i += step) {
      const dark = darkenForSelout(palette[i]!);
      if (!palette.includes(dark)) palette.push(dark);
    }
  }

  return palette;
}

/** Crisp software wireframe rasterizer for the studio viewport wireframe toggle. */
export function renderSceneWireframe(
  scene: Scene3D,
  camera: CameraConfig,
  width: number,
  height: number,
  clipName?: string,
  timeSec = 0,
): Image {
  const data = new Uint8ClampedArray(width * height * 4);
  const { viewProj } = buildCameraMatrices(scene, camera, width, height);
  const nodes = evaluateScenePose(scene, clipName, timeSec);

  const plotLine = (x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number) => {
    let ix0 = Math.round(x0);
    let iy0 = Math.round(y0);
    const ix1 = Math.round(x1);
    const iy1 = Math.round(y1);
    const dx = Math.abs(ix1 - ix0);
    const dy = Math.abs(iy1 - iy0);
    const sx = ix0 < ix1 ? 1 : -1;
    const sy = iy0 < iy1 ? 1 : -1;
    let err = dx - dy;
    let guard = dx + dy + 2;
    while (guard-- > 0) {
      if (ix0 >= 0 && iy0 >= 0 && ix0 < width && iy0 < height) {
        const o = (iy0 * width + ix0) * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = 255;
      }
      if (ix0 === ix1 && iy0 === iy1) break;
      const e2 = err * 2;
      if (e2 > -dy) {
        err -= dy;
        ix0 += sx;
      }
      if (e2 < dx) {
        err += dx;
        iy0 += sy;
      }
    }
  };

  for (const evalNode of nodes) {
    const mvp = mat4Multiply(viewProj, evalNode.world);
    for (const mIdx of evalNode.meshIndices) {
      const mesh = scene.meshes[mIdx];
      if (!mesh) continue;
      const pos = mesh.positions;
      const idx = mesh.indices;
      for (let t = 0; t + 2 < idx.length; t += 3) {
        const pts: [number, number][] = [];
        let ok = true;
        for (let k = 0; k < 3; k++) {
          const vi = idx[t + k]! * 3;
          const x = pos[vi]!;
          const y = pos[vi + 1]!;
          const z = pos[vi + 2]!;
          const cx = mvp[0]! * x + mvp[4]! * y + mvp[8]! * z + mvp[12]!;
          const cy = mvp[1]! * x + mvp[5]! * y + mvp[9]! * z + mvp[13]!;
          const cw = mvp[3]! * x + mvp[7]! * y + mvp[11]! * z + mvp[15]!;
          if (cw <= 1e-4) {
            ok = false;
            break;
          }
          pts.push([(cx / cw * 0.5 + 0.5) * width, (0.5 - cy / cw * 0.5) * height]);
        }
        if (!ok) continue;
        plotLine(pts[0]![0], pts[0]![1], pts[1]![0], pts[1]![1], 242, 102, 46);
        plotLine(pts[1]![0], pts[1]![1], pts[2]![0], pts[2]![1], 242, 102, 46);
        plotLine(pts[2]![0], pts[2]![1], pts[0]![0], pts[0]![1], 242, 102, 46);
      }
    }
  }

  return { width, height, data };
}
