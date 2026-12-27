import { textMask } from "../ops/font";
import type { Image } from "../render/composite";
import {
  clamp3D,
  computeMeshesBounds3D,
  DEG2RAD_3D,
  mat4Invert3D,
  mat4LookAt3D,
  mat4Multiply3D,
  mat4Ortho3D,
  mat4Perspective3D,
  mat4TransformPoint3D,
  vec3Add,
  vec3Cross,
  vec3Dot,
  vec3Len,
  vec3Normalize,
  vec3Scale,
  vec3Sub,
} from "./math3d";
import { generateProceduralTexture3D } from "./modeling3d";
import { deformMeshSkinned3D, evaluateSkeletonPose3D, type EvaluatedSkeleton3D } from "./rigging3d";
import type {
  AnimClip3D,
  Camera3D,
  MaterialShader3D,
  Project3D,
  RaycastHit3D,
  ShaderMode3D,
  Vec3_3D,
} from "./types3d";

const BAYER4 = [
  0 / 16,  8 / 16,  2 / 16, 10 / 16,
  12 / 16, 4 / 16, 14 / 16,  6 / 16,
  3 / 16, 11 / 16,  1 / 16,  9 / 16,
  15 / 16, 7 / 16, 13 / 16,  5 / 16,
];

const BONE_HEAT_COLORS: Array<Vec3_3D> = [
  [0.95, 0.38, 0.18],
  [0.24, 0.76, 0.95],
  [0.35, 0.88, 0.52],
  [0.96, 0.78, 0.22],
  [0.74, 0.42, 0.96],
  [0.95, 0.36, 0.62],
  [0.32, 0.92, 0.84],
  [0.92, 0.56, 0.32],
];

export function computeCameraEye3D(cam: Camera3D): Vec3_3D {
  const yaw = cam.yawDeg * DEG2RAD_3D;
  const pitch = clamp3D(cam.pitchDeg, -88, 88) * DEG2RAD_3D;
  const d = Math.max(0.15, cam.distance);
  const cp = Math.cos(pitch);
  return [
    cam.target[0] + d * cp * Math.sin(yaw),
    cam.target[1] + d * Math.sin(pitch),
    cam.target[2] + d * cp * Math.cos(yaw),
  ];
}

export function buildCameraMatrices3D(cam: Camera3D, aspect: number) {
  const eye = computeCameraEye3D(cam);
  const view = mat4LookAt3D(eye, cam.target, [0, 1, 0]);
  const proj =
    cam.projection === "orthographic"
      ? mat4Ortho3D(-cam.orthoScale * aspect, cam.orthoScale * aspect, -cam.orthoScale, cam.orthoScale, 0.05, 100)
      : mat4Perspective3D(clamp3D(cam.fovDeg, 12, 110) * DEG2RAD_3D, aspect, 0.05, 100);
  const viewProj = mat4Multiply3D(proj, view);
  return { eye, view, proj, viewProj };
}

// ---------- Exact Surface Raycaster (for Marker Pinning & 3D Sculpting!) ----------

export function pickMeshSurface3D(
  project: Project3D,
  normX: number, // 0..1 from left
  normY: number, // 0..1 from top
  aspect = 1,
  clip?: AnimClip3D | null,
  timeSec = 0,
): RaycastHit3D | null {
  const { viewProj } = buildCameraMatrices3D(project.camera, aspect);
  const invVP = mat4Invert3D(viewProj);
  const ndcX = normX * 2 - 1;
  const ndcY = 1 - normY * 2;
  const nearPt = mat4TransformPoint3D(invVP, [ndcX, ndcY, -1]);
  const farPt = mat4TransformPoint3D(invVP, [ndcX, ndcY, 1]);
  const rayOrig = nearPt;
  const rayDir = vec3Normalize(vec3Sub(farPt, nearPt));

  const evalSkel = evaluateSkeletonPose3D(project, clip, timeSec);
  let bestHit: RaycastHit3D | null = null;

  for (let mIdx = 0; mIdx < project.meshes.length; mIdx++) {
    const mesh = project.meshes[mIdx]!;
    if (!mesh.visible) continue;
    const { worldPositions } = deformMeshSkinned3D(mesh, evalSkel);
    const indices = mesh.indices;

    for (let f = 0; f * 3 + 2 < indices.length; f++) {
      const i0 = indices[f * 3]!;
      const i1 = indices[f * 3 + 1]!;
      const i2 = indices[f * 3 + 2]!;
      const v0: Vec3_3D = [worldPositions[i0 * 3]!, worldPositions[i0 * 3 + 1]!, worldPositions[i0 * 3 + 2]!];
      const v1: Vec3_3D = [worldPositions[i1 * 3]!, worldPositions[i1 * 3 + 1]!, worldPositions[i1 * 3 + 2]!];
      const v2: Vec3_3D = [worldPositions[i2 * 3]!, worldPositions[i2 * 3 + 1]!, worldPositions[i2 * 3 + 2]!];

      // Möller–Trumbore ray-triangle intersection
      const e1 = vec3Sub(v1, v0);
      const e2 = vec3Sub(v2, v0);
      const h = vec3Cross(rayDir, e2);
      const a = vec3Dot(e1, h);
      if (Math.abs(a) < 1e-7) continue;
      const invA = 1 / a;
      const s = vec3Sub(rayOrig, v0);
      const u = invA * vec3Dot(s, h);
      if (u < 0 || u > 1) continue;
      const q = vec3Cross(s, e1);
      const v = invA * vec3Dot(rayDir, q);
      if (v < 0 || u + v > 1) continue;
      const t = invA * vec3Dot(e2, q);
      if (t <= 0.01) continue;

      if (!bestHit || t < bestHit.distance) {
        const w0 = 1 - u - v;
        const point = vec3Add(rayOrig, vec3Scale(rayDir, t));
        let faceNormal = vec3Normalize(vec3Cross(e1, e2));
        if (vec3Dot(faceNormal, rayDir) > 0) faceNormal = vec3Scale(faceNormal, -1);
        const nearestVert = w0 >= u && w0 >= v ? i0 : u >= v ? i1 : i2;
        const uv0x = mesh.uvs[i0 * 2] ?? 0, uv0y = mesh.uvs[i0 * 2 + 1] ?? 0;
        const uv1x = mesh.uvs[i1 * 2] ?? 0, uv1y = mesh.uvs[i1 * 2 + 1] ?? 0;
        const uv2x = mesh.uvs[i2 * 2] ?? 0, uv2y = mesh.uvs[i2 * 2 + 1] ?? 0;

        bestHit = {
          meshId: mesh.id,
          meshIndex: mIdx,
          faceIndex: f,
          vertexIndex: nearestVert,
          distance: t,
          point,
          normal: faceNormal,
          uv: [w0 * uv0x + u * uv1x + v * uv2x, w0 * uv0y + u * uv1y + v * uv2y],
        };
      }
    }
  }
  return bestHit;
}

// ---------- Software Multi-Shader Z-Buffer Renderer ----------

function sampleTexture(tex: Image, u: number, v: number, nearest = false): [number, number, number, number] {
  const wu = ((u % 1) + 1) % 1;
  const wv = ((v % 1) + 1) % 1;
  if (nearest || tex.width <= 64) {
    const px = Math.min(tex.width - 1, Math.floor(wu * tex.width));
    const py = Math.min(tex.height - 1, Math.floor(wv * tex.height));
    const o = (py * tex.width + px) * 4;
    return [tex.data[o]! / 255, tex.data[o + 1]! / 255, tex.data[o + 2]! / 255, tex.data[o + 3]! / 255];
  }
  const fx = wu * (tex.width - 1);
  const fy = wv * (tex.height - 1);
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const x1 = Math.min(tex.width - 1, x0 + 1);
  const y1 = Math.min(tex.height - 1, y0 + 1);
  const tx = fx - x0, ty = fy - y0;
  const o00 = (y0 * tex.width + x0) * 4;
  const o10 = (y0 * tex.width + x1) * 4;
  const o01 = (y1 * tex.width + x0) * 4;
  const o11 = (y1 * tex.width + x1) * 4;
  const out: [number, number, number, number] = [0, 0, 0, 1];
  for (let c = 0; c < 4; c++) {
    const top = tex.data[o00 + c]! * (1 - tx) + tex.data[o10 + c]! * tx;
    const bot = tex.data[o01 + c]! * (1 - tx) + tex.data[o11 + c]! * tx;
    out[c] = (top * (1 - ty) + bot * ty) / 255;
  }
  return out;
}

function drawLine2D(
  data: Uint8ClampedArray,
  W: number,
  H: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  r: number,
  g: number,
  b: number,
  alpha = 1,
) {
  let ix0 = Math.round(x0), iy0 = Math.round(y0);
  const ix1 = Math.round(x1), iy1 = Math.round(y1);
  const dx = Math.abs(ix1 - ix0), sx = ix0 < ix1 ? 1 : -1;
  const dy = -Math.abs(iy1 - iy0), sy = iy0 < iy1 ? 1 : -1;
  let err = dx + dy;
  let guard = 0;
  while (guard++ < 2048) {
    if (ix0 >= 0 && ix0 < W && iy0 >= 0 && iy0 < H) {
      const o = (iy0 * W + ix0) * 4;
      data[o] = Math.round(data[o]! * (1 - alpha) + r * alpha);
      data[o + 1] = Math.round(data[o + 1]! * (1 - alpha) + g * alpha);
      data[o + 2] = Math.round(data[o + 2]! * (1 - alpha) + b * alpha);
      data[o + 3] = Math.max(data[o + 3]!, Math.round(alpha * 255));
    }
    if (ix0 === ix1 && iy0 === iy1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; ix0 += sx; }
    if (e2 <= dx) { err += dx; iy0 += sy; }
  }
}

function drawDot2D(data: Uint8ClampedArray, W: number, H: number, cx: number, cy: number, rad: number, r: number, g: number, b: number) {
  const ix = Math.round(cx), iy = Math.round(cy);
  for (let dy = -rad; dy <= rad; dy++) {
    for (let dx = -rad; dx <= rad; dx++) {
      if (dx * dx + dy * dy > rad * rad) continue;
      const px = ix + dx, py = iy + dy;
      if (px >= 0 && px < W && py >= 0 && py < H) {
        const o = (py * W + px) * 4;
        const edge = dx * dx + dy * dy >= (rad - 1) * (rad - 1);
        data[o] = edge ? 18 : r;
        data[o + 1] = edge ? 18 : g;
        data[o + 2] = edge ? 22 : b;
        data[o + 3] = 255;
      }
    }
  }
}

function projectToScreen(viewProj: Float32Array, p: Vec3_3D, W: number, H: number): { x: number; y: number; ndcZ: number; clipW: number } | null {
  const cx = viewProj[0]! * p[0] + viewProj[4]! * p[1] + viewProj[8]! * p[2] + viewProj[12]!;
  const cy = viewProj[1]! * p[0] + viewProj[5]! * p[1] + viewProj[9]! * p[2] + viewProj[13]!;
  const cz = viewProj[2]! * p[0] + viewProj[6]! * p[1] + viewProj[10]! * p[2] + viewProj[14]!;
  const cw = viewProj[3]! * p[0] + viewProj[7]! * p[1] + viewProj[11]! * p[2] + viewProj[15]!;
  if (cw <= 0.02) return null;
  const invW = 1 / cw;
  const ndcX = cx * invW;
  const ndcY = cy * invW;
  const ndcZ = cz * invW;
  return {
    x: (ndcX * 0.5 + 0.5) * W,
    y: (0.5 - ndcY * 0.5) * H,
    ndcZ,
    clipW: cw,
  };
}

export interface RenderProjectOptions3D {
  cameraOverride?: Camera3D;
  shaderOverride?: ShaderMode3D;
  clip?: AnimClip3D | null;
  timeSec?: number;
  transparentBackground?: boolean;
  showOverlays?: boolean;
  showRulers?: boolean;
}

export function renderProject3D(
  project: Project3D,
  width = 360,
  height = 360,
  opts: RenderProjectOptions3D = {},
): Image {
  const W = clamp3D(Math.round(width), 16, 1024);
  const H = clamp3D(Math.round(height), 16, 1024);
  const data = new Uint8ClampedArray(W * H * 4);
  const zbuf = new Float32Array(W * H).fill(Infinity);
  const outlineMaskBuf = new Uint8Array(W * H);

  const env = project.environment;
  if (!opts.transparentBackground) {
    const br = Math.round(env.backgroundColor[0] * 255);
    const bg = Math.round(env.backgroundColor[1] * 255);
    const bb = Math.round(env.backgroundColor[2] * 255);
    const ba = Math.round(env.backgroundColor[3] * 255);
    for (let i = 0; i < W * H; i++) {
      // Subtle vertical studio gradient
      const gy = 1 - (Math.floor(i / W) / H) * 0.25;
      data[i * 4] = Math.round(br * gy);
      data[i * 4 + 1] = Math.round(bg * gy);
      data[i * 4 + 2] = Math.round(bb * gy);
      data[i * 4 + 3] = ba;
    }
  }

  const cam = opts.cameraOverride ?? project.camera;
  const { eye, viewProj } = buildCameraMatrices3D(cam, W / H);
  const showOverlays = opts.showOverlays ?? true;

  // 1. Optional Floor Grid (drawn before geometry so meshes occlude it naturally)
  if (showOverlays && env.showFloorGrid && !opts.transparentBackground) {
    const half = 2;
    const step = 0.5;
    for (let g = -half; g <= half + 1e-4; g += step) {
      const isAxis = Math.abs(g) < 1e-4;
      const a1 = projectToScreen(viewProj, [g, 0, -half], W, H);
      const a2 = projectToScreen(viewProj, [g, 0, half], W, H);
      if (a1 && a2) drawLine2D(data, W, H, a1.x, a1.y, a2.x, a2.y, isAxis ? 75 : 46, isAxis ? 120 : 48, isAxis ? 210 : 56, 0.55);
      const b1 = projectToScreen(viewProj, [-half, 0, g], W, H);
      const b2 = projectToScreen(viewProj, [half, 0, g], W, H);
      if (b1 && b2) drawLine2D(data, W, H, b1.x, b1.y, b2.x, b2.y, isAxis ? 215 : 46, isAxis ? 78 : 48, isAxis ? 68 : 56, 0.55);
    }
  }

  // Light direction
  const az = env.keyLightAzimuthDeg * DEG2RAD_3D;
  const el = env.keyLightElevationDeg * DEG2RAD_3D;
  const lightDir = vec3Normalize([
    Math.cos(el) * Math.sin(az),
    Math.sin(el),
    Math.cos(el) * Math.cos(az),
  ]);

  // Cache procedural textures per material
  const matMap = new Map<string, MaterialShader3D>();
  const texCache = new Map<string, Image | undefined>();
  for (const m of project.materials) {
    matMap.set(m.id, m);
    if (m.albedoTexture) {
      texCache.set(m.id, m.albedoTexture);
    } else if (m.proceduralPattern !== "none") {
      texCache.set(m.id, generateProceduralTexture3D(m.proceduralPattern, 128, m.baseColor, m.secondaryPatternColor));
    }
  }
  const fallbackMat: MaterialShader3D = project.materials[0] ?? {
    id: "default",
    name: "Default",
    shader: "pbr",
    baseColor: [0.76, 0.78, 0.84, 1],
    metallic: 0.15,
    roughness: 0.55,
    emissive: [0, 0, 0],
    emissiveIntensity: 1,
    rimColor: [0.95, 0.55, 0.35],
    rimPower: 2.5,
    toonSteps: 4,
    outlineWidth: 1.5,
    outlineColor: [0.08, 0.07, 0.1],
    uvTiling: [1, 1],
    uvOffset: [0, 0],
    triplanar: false,
    wireframeOverlay: false,
    doubleSided: false,
    proceduralPattern: "none",
    secondaryPatternColor: [0.22, 0.24, 0.28, 1],
  };

  const evalSkel: EvaluatedSkeleton3D | null = evaluateSkeletonPose3D(project, opts.clip, opts.timeSec ?? 0);

  // 2. Rasterize all visible meshes
  for (const mesh of project.meshes) {
    if (!mesh.visible) continue;
    const mat = matMap.get(mesh.materialId) ?? fallbackMat;
    const shader = opts.shaderOverride ?? mat.shader;
    const tex = texCache.get(mat.id);
    const { worldPositions, worldNormals } = deformMeshSkinned3D(mesh, evalSkel);
    const indices = mesh.indices;

    // Precompute per-vertex weight heatmap color if in weight-heatmap mode
    let heatColors: Float32Array | null = null;
    if (shader === "weight-heatmap") {
      const vc = worldPositions.length / 3;
      heatColors = new Float32Array(vc * 3);
      const activeB = env.activeBoneIndex;
      for (let v = 0; v < vc; v++) {
        if (!mesh.joints || !mesh.weights) {
          heatColors[v * 3] = 0.35; heatColors[v * 3 + 1] = 0.35; heatColors[v * 3 + 2] = 0.4;
          continue;
        }
        if (activeB >= 0) {
          // Single-bone classic Blender blue->cyan->green->yellow->red weight heatmap!
          let wActive = 0;
          for (let k = 0; k < 4; k++) {
            if (mesh.joints[v * 4 + k] === activeB) wActive += mesh.weights[v * 4 + k]!;
          }
          const t = clamp3D(wActive, 0, 1);
          heatColors[v * 3] = clamp3D(t * 2 - 0.5, 0, 1);
          heatColors[v * 3 + 1] = clamp3D(1 - Math.abs(t - 0.5) * 2, 0, 1);
          heatColors[v * 3 + 2] = clamp3D(1 - t * 2, 0.12, 1);
        } else {
          // Multi-bone blended partition map
          let r = 0, g = 0, b = 0;
          for (let k = 0; k < 4; k++) {
            const w = mesh.weights[v * 4 + k]!;
            const j = mesh.joints[v * 4 + k]!;
            const hc = BONE_HEAT_COLORS[j % BONE_HEAT_COLORS.length]!;
            r += hc[0] * w; g += hc[1] * w; b += hc[2] * w;
          }
          heatColors[v * 3] = r; heatColors[v * 3 + 1] = g; heatColors[v * 3 + 2] = b;
        }
      }
    }

    for (let f = 0; f + 2 < indices.length; f += 3) {
      const i0 = indices[f]!;
      const i1 = indices[f + 1]!;
      const i2 = indices[f + 2]!;

      const p0: Vec3_3D = [worldPositions[i0 * 3]!, worldPositions[i0 * 3 + 1]!, worldPositions[i0 * 3 + 2]!];
      const p1: Vec3_3D = [worldPositions[i1 * 3]!, worldPositions[i1 * 3 + 1]!, worldPositions[i1 * 3 + 2]!];
      const p2: Vec3_3D = [worldPositions[i2 * 3]!, worldPositions[i2 * 3 + 1]!, worldPositions[i2 * 3 + 2]!];

      const s0 = projectToScreen(viewProj, p0, W, H);
      const s1 = projectToScreen(viewProj, p1, W, H);
      const s2 = projectToScreen(viewProj, p2, W, H);
      if (!s0 || !s1 || !s2) continue;

      // PS1 vertex snapping
      const sx0 = shader === "ps1-retro" ? Math.round(s0.x * 0.5) * 2 : s0.x;
      const sy0 = shader === "ps1-retro" ? Math.round(s0.y * 0.5) * 2 : s0.y;
      const sx1 = shader === "ps1-retro" ? Math.round(s1.x * 0.5) * 2 : s1.x;
      const sy1 = shader === "ps1-retro" ? Math.round(s1.y * 0.5) * 2 : s1.y;
      const sx2 = shader === "ps1-retro" ? Math.round(s2.x * 0.5) * 2 : s2.x;
      const sy2 = shader === "ps1-retro" ? Math.round(s2.y * 0.5) * 2 : s2.y;

      const area = (sx1 - sx0) * (sy2 - sy0) - (sy1 - sy0) * (sx2 - sx0);
      if (Math.abs(area) < 1e-4) continue;
      // Screen Y points downward, so CCW front faces have negative signed screen area
      if (!mat.doubleSided && area > 0) continue;

      const minX = Math.max(0, Math.floor(Math.min(sx0, sx1, sx2)));
      const maxX = Math.min(W - 1, Math.ceil(Math.max(sx0, sx1, sx2)));
      const minY = Math.max(0, Math.floor(Math.min(sy0, sy1, sy2)));
      const maxY = Math.min(H - 1, Math.ceil(Math.max(sy0, sy1, sy2)));
      if (minX > maxX || minY > maxY) continue;

      const faceN = vec3Normalize(vec3Cross(vec3Sub(p1, p0), vec3Sub(p2, p0)));
      const n0: Vec3_3D = mesh.flatShading ? faceN : [worldNormals[i0 * 3]!, worldNormals[i0 * 3 + 1]!, worldNormals[i0 * 3 + 2]!];
      const n1: Vec3_3D = mesh.flatShading ? faceN : [worldNormals[i1 * 3]!, worldNormals[i1 * 3 + 1]!, worldNormals[i1 * 3 + 2]!];
      const n2: Vec3_3D = mesh.flatShading ? faceN : [worldNormals[i2 * 3]!, worldNormals[i2 * 3 + 1]!, worldNormals[i2 * 3 + 2]!];

      const u0 = mesh.uvs[i0 * 2] ?? 0, v0 = mesh.uvs[i0 * 2 + 1] ?? 0;
      const u1 = mesh.uvs[i1 * 2] ?? 0, v1 = mesh.uvs[i1 * 2 + 1] ?? 0;
      const u2 = mesh.uvs[i2 * 2] ?? 0, v2 = mesh.uvs[i2 * 2 + 1] ?? 0;

      const invArea = 1 / area;
      const invW0 = 1 / s0.clipW, invW1 = 1 / s1.clipW, invW2 = 1 / s2.clipW;

      for (let py = minY; py <= maxY; py++) {
        const fy = py + 0.5;
        for (let px = minX; px <= maxX; px++) {
          const fx = px + 0.5;
          const b0 = ((sx1 - fx) * (sy2 - fy) - (sy1 - fy) * (sx2 - fx)) * invArea;
          const b1 = ((sx2 - fx) * (sy0 - fy) - (sy2 - fy) * (sx0 - fx)) * invArea;
          const b2 = 1 - b0 - b1;
          if (b0 < -1e-4 || b1 < -1e-4 || b2 < -1e-4) continue;

          const z = b0 * s0.ndcZ + b1 * s1.ndcZ + b2 * s2.ndcZ;
          const pIdx = py * W + px;
          if (z < -1 || z >= zbuf[pIdx]!) continue;
          zbuf[pIdx] = z;
          if (shader === "toon" && mat.outlineWidth > 0) outlineMaskBuf[pIdx] = 1;

          // Perspective-correct interpolation (except PS1 affine mode!)
          let w0 = b0, w1 = b1, w2 = b2;
          if (shader !== "ps1-retro") {
            const denom = b0 * invW0 + b1 * invW1 + b2 * invW2;
            if (denom > 1e-8) {
              w0 = (b0 * invW0) / denom;
              w1 = (b1 * invW1) / denom;
              w2 = (b2 * invW2) / denom;
            }
          }

          let nx = w0 * n0[0] + w1 * n1[0] + w2 * n2[0];
          let ny = w0 * n0[1] + w1 * n1[1] + w2 * n2[1];
          let nz = w0 * n0[2] + w1 * n1[2] + w2 * n2[2];
          const nl = Math.hypot(nx, ny, nz) || 1;
          nx /= nl; ny /= nl; nz /= nl;
          if (area > 0) { nx = -nx; ny = -ny; nz = -nz; }

          const wpX = w0 * p0[0] + w1 * p1[0] + w2 * p2[0];
          const wpY = w0 * p0[1] + w1 * p1[1] + w2 * p2[1];
          const wpZ = w0 * p0[2] + w1 * p1[2] + w2 * p2[2];

          // Base albedo
          let ar = mat.baseColor[0];
          let ag = mat.baseColor[1];
          let ab = mat.baseColor[2];
          if (mesh.colors) {
            ar *= w0 * (mesh.colors[i0 * 4] ?? 1) + w1 * (mesh.colors[i1 * 4] ?? 1) + w2 * (mesh.colors[i2 * 4] ?? 1);
            ag *= w0 * (mesh.colors[i0 * 4 + 1] ?? 1) + w1 * (mesh.colors[i1 * 4 + 1] ?? 1) + w2 * (mesh.colors[i2 * 4 + 1] ?? 1);
            ab *= w0 * (mesh.colors[i0 * 4 + 2] ?? 1) + w1 * (mesh.colors[i1 * 4 + 2] ?? 1) + w2 * (mesh.colors[i2 * 4 + 2] ?? 1);
          }

          if (tex) {
            let tu: number, tv: number;
            if (mat.triplanar) {
              const anx = Math.abs(nx), any = Math.abs(ny), anz = Math.abs(nz);
              if (anx >= any && anx >= anz) { tu = wpZ; tv = 1 - wpY; }
              else if (any >= anx && any >= anz) { tu = wpX; tv = wpZ; }
              else { tu = wpX; tv = 1 - wpY; }
            } else {
              tu = w0 * u0 + w1 * u1 + w2 * u2;
              tv = w0 * v0 + w1 * v1 + w2 * v2;
            }
            const ts = sampleTexture(
              tex,
              tu * mat.uvTiling[0] + mat.uvOffset[0],
              tv * mat.uvTiling[1] + mat.uvOffset[1],
              shader === "ps1-retro",
            );
            ar *= ts[0]; ag *= ts[1]; ab *= ts[2];
          }

          const viewDir = vec3Normalize([eye[0] - wpX, eye[1] - wpY, eye[2] - wpZ]);
          const ndotl = Math.max(0, nx * lightDir[0] + ny * lightDir[1] + nz * lightDir[2]);
          const ndotv = Math.max(0, nx * viewDir[0] + ny * viewDir[1] + nz * viewDir[2]);
          const hemi = ny * 0.5 + 0.5;
          const ambR = (env.groundAmbientColor[0] * (1 - hemi) + env.skyAmbientColor[0] * hemi) * env.ambientIntensity;
          const ambG = (env.groundAmbientColor[1] * (1 - hemi) + env.skyAmbientColor[1] * hemi) * env.ambientIntensity;
          const ambB = (env.groundAmbientColor[2] * (1 - hemi) + env.skyAmbientColor[2] * hemi) * env.ambientIntensity;

          let cr = ar, cg = ag, cb = ab;

          if (shader === "unlit") {
            // Pure unlit albedo + emissive
            cr = ar + mat.emissive[0] * mat.emissiveIntensity;
            cg = ag + mat.emissive[1] * mat.emissiveIntensity;
            cb = ab + mat.emissive[2] * mat.emissiveIntensity;
          } else if (shader === "normal-debug") {
            cr = nx * 0.5 + 0.5;
            cg = ny * 0.5 + 0.5;
            cb = nz * 0.5 + 0.5;
          } else if (shader === "weight-heatmap" && heatColors) {
            const hr = w0 * heatColors[i0 * 3]! + w1 * heatColors[i1 * 3]! + w2 * heatColors[i2 * 3]!;
            const hg = w0 * heatColors[i0 * 3 + 1]! + w1 * heatColors[i1 * 3 + 1]! + w2 * heatColors[i2 * 3 + 1]!;
            const hb = w0 * heatColors[i0 * 3 + 2]! + w1 * heatColors[i1 * 3 + 2]! + w2 * heatColors[i2 * 3 + 2]!;
            const shade = 0.45 + 0.55 * ndotl;
            cr = hr * shade; cg = hg * shade; cb = hb * shade;
          } else if (shader === "matcap-clay") {
            // Warm studio clay matcap: dual key/fill + soft specular + cavity rim
            const halfV = vec3Normalize(vec3Add(lightDir, viewDir));
            const spec = Math.pow(Math.max(0, nx * halfV[0] + ny * halfV[1] + nz * halfV[2]), 22) * 0.28;
            const fill = Math.max(0, -nx * 0.5 + ny * 0.4 + nz * 0.6) * 0.25;
            const fres = Math.pow(1 - ndotv, 3) * 0.18;
            const lit = 0.28 + ndotl * 0.72 + fill;
            cr = ar * lit + spec + fres;
            cg = ag * lit + spec * 0.92 + fres * 0.85;
            cb = ab * lit + spec * 0.85 + fres * 0.78;
          } else if (shader === "toon") {
            const steps = Math.max(2, Math.round(mat.toonSteps));
            const qLit = Math.floor(ndotl * steps) / (steps - 1);
            const rim = Math.pow(1 - ndotv, mat.rimPower) > 0.55 ? 0.35 : 0;
            const diff = 0.3 + qLit * 0.78 * env.keyLightIntensity;
            cr = ar * diff + mat.rimColor[0] * rim + mat.emissive[0] * mat.emissiveIntensity;
            cg = ag * diff + mat.rimColor[1] * rim + mat.emissive[1] * mat.emissiveIntensity;
            cb = ab * diff + mat.rimColor[2] * rim + mat.emissive[2] * mat.emissiveIntensity;
          } else if (shader === "ps1-retro") {
            const lit = 0.25 + ndotl * 0.85;
            const dither = (BAYER4[(py & 3) * 4 + (px & 3)]! - 0.5) * 0.08;
            // 5-bit color quantization (32 levels per channel like PS1!)
            cr = Math.round(clamp3D(ar * lit + dither, 0, 1) * 31) / 31;
            cg = Math.round(clamp3D(ag * lit + dither, 0, 1) * 31) / 31;
            cb = Math.round(clamp3D(ab * lit + dither, 0, 1) * 31) / 31;
          } else if (shader === "fresnel-holo") {
            const fres = Math.pow(1 - ndotv, 2.2);
            const scan = ((py >> 1) & 1) === 0 ? 1.0 : 0.68;
            cr = (ar * 0.25 + mat.rimColor[0] * fres * 1.25 + mat.emissive[0]) * scan;
            cg = (ag * 0.35 + mat.rimColor[1] * fres * 1.25 + 0.35 * fres + mat.emissive[1]) * scan;
            cb = (ab * 0.45 + mat.rimColor[2] * fres * 1.35 + 0.55 * fres + mat.emissive[2]) * scan;
          } else {
            // Standard Game-Engine PBR (GGX-inspired specular + metallic energy conservation + hemisphere ambient + rim)
            const rough = clamp3D(mat.roughness, 0.06, 1);
            const metal = clamp3D(mat.metallic, 0, 1);
            const halfV = vec3Normalize(vec3Add(lightDir, viewDir));
            const ndoth = Math.max(0, nx * halfV[0] + ny * halfV[1] + nz * halfV[2]);
            const shininess = Math.pow(2, (1 - rough) * 9 + 1);
            const specPower = Math.pow(ndoth, shininess) * ((shininess + 2) / 16);
            const f0r = 0.04 * (1 - metal) + ar * metal;
            const f0g = 0.04 * (1 - metal) + ag * metal;
            const f0b = 0.04 * (1 - metal) + ab * metal;
            const fresnel = Math.pow(1 - ndotv, 5);
            const fr = f0r + (1 - f0r) * fresnel;
            const fg = f0g + (1 - f0g) * fresnel;
            const fb = f0b + (1 - f0b) * fresnel;
            const kd = (1 - metal) * (1 - 0.5 * fresnel);

            const keyR = env.keyLightColor[0] * env.keyLightIntensity * ndotl;
            const keyG = env.keyLightColor[1] * env.keyLightIntensity * ndotl;
            const keyB = env.keyLightColor[2] * env.keyLightIntensity * ndotl;
            const rim = Math.pow(1 - ndotv, mat.rimPower) * 0.22;

            cr = ar * (ambR + kd * keyR) + fr * specPower * keyR + mat.rimColor[0] * rim + mat.emissive[0] * mat.emissiveIntensity;
            cg = ag * (ambG + kd * keyG) + fg * specPower * keyG + mat.rimColor[1] * rim + mat.emissive[1] * mat.emissiveIntensity;
            cb = ab * (ambB + kd * keyB) + fb * specPower * keyB + mat.rimColor[2] * rim + mat.emissive[2] * mat.emissiveIntensity;
          }

          // Optional wireframe barycentric edge overlay
          if (mat.wireframeOverlay && (b0 < 0.035 || b1 < 0.035 || b2 < 0.035)) {
            cr = 0.95; cg = 0.42; cb = 0.2;
          }

          const o = pIdx * 4;
          data[o] = Math.round(clamp3D(cr, 0, 1) * 255);
          data[o + 1] = Math.round(clamp3D(cg, 0, 1) * 255);
          data[o + 2] = Math.round(clamp3D(cb, 0, 1) * 255);
          data[o + 3] = Math.round(clamp3D(mat.baseColor[3], 0, 1) * 255);
        }
      }
    }
  }

  // 3. Screen-space Toon Silhouette Outline Pass
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const idx = y * W + x;
      if (outlineMaskBuf[idx]) continue;
      const hasNeighbor =
        outlineMaskBuf[idx - 1] ||
        outlineMaskBuf[idx + 1] ||
        outlineMaskBuf[idx - W] ||
        outlineMaskBuf[idx + W];
      if (hasNeighbor && zbuf[idx]! === Infinity) {
        const o = idx * 4;
        data[o] = 20; data[o + 1] = 18; data[o + 2] = 26; data[o + 3] = 255;
      }
    }
  }

  // 4. X-Ray Skeleton Armature Bones & Semantic Marker Overlays
  if (showOverlays && env.showBones && evalSkel) {
    evalSkel.boneEndpoints.forEach((ep, idx) => {
      const sh = projectToScreen(viewProj, ep.head, W, H);
      const st = projectToScreen(viewProj, ep.tail, W, H);
      if (!sh || !st) return;
      const active = idx === env.activeBoneIndex;
      const r = active ? 242 : 95;
      const g = active ? 102 : 210;
      const b = active ? 46 : 245;
      drawLine2D(data, W, H, sh.x, sh.y, st.x, st.y, r, g, b, 0.9);
      drawDot2D(data, W, H, sh.x, sh.y, active ? 4 : 3, r, g, b);
    });
  }

  if (showOverlays && env.showMarkers && project.markers.length > 0) {
    for (const m of project.markers) {
      const sp = projectToScreen(viewProj, m.position, W, H);
      if (!sp) continue;
      const isLeft = /\.L$/i.test(m.name);
      const r = isLeft ? 76 : 242;
      const g = isLeft ? 195 : 176;
      const b = isLeft ? 138 : 66;
      drawDot2D(data, W, H, sp.x, sp.y, 4, r, g, b);
    }
  }

  if (opts.showRulers) {
    // Draw XYZ world axis gizmo in bottom-left corner
    const ox = 24, oy = H - 24;
    const axX = projectToScreen(viewProj, vec3Add(cam.target, [0.4, 0, 0]), W, H);
    const axY = projectToScreen(viewProj, vec3Add(cam.target, [0, 0.4, 0]), W, H);
    const axZ = projectToScreen(viewProj, vec3Add(cam.target, [0, 0, 0.4]), W, H);
    const orig = projectToScreen(viewProj, cam.target, W, H);
    if (orig) {
      const drawGizmoAxis = (pt: { x: number; y: number } | null, r: number, g: number, b: number) => {
        if (!pt) return;
        const dx = pt.x - orig.x, dy = pt.y - orig.y;
        const l = Math.hypot(dx, dy) || 1;
        drawLine2D(data, W, H, ox, oy, ox + (dx / l) * 16, oy + (dy / l) * 16, r, g, b, 1);
      };
      drawGizmoAxis(axX, 235, 75, 75);
      drawGizmoAxis(axY, 85, 220, 120);
      drawGizmoAxis(axZ, 85, 150, 245);
    }
  }

  return { width: W, height: H, data };
}

// ---------- AI 4-Panel Spatial Perception Contact Sheet & Scene Diagnostics ----------

export interface AiSceneDiagnostics3D {
  projectName: string;
  meshCount: number;
  vertexCount: number;
  triangleCount: number;
  bounds: { min: Vec3_3D; max: Vec3_3D; size: Vec3_3D; center: Vec3_3D };
  markerCount: number;
  markers: Array<{ name: string; role: string; position: Vec3_3D; mirrorX: boolean; chainSegments: number; functionNote: string }>;
  boneCount: number;
  unskinnedMeshCount: number;
  animationClips: Array<{ name: string; durationSec: number; trackCount: number }>;
  materials: Array<{ name: string; shader: string; pattern: string }>;
  warnings: string[];
}

function stampPanelLabel(img: Image, label: string) {
  const tm = textMask(label.toUpperCase(), 2);
  const ox = 6;
  const oy = 6;
  for (let y = 0; y < tm.h; y++) {
    for (let x = 0; x < tm.w; x++) {
      if (!tm.mask[y * tm.w + x]) continue;
      const px = ox + x;
      const py = oy + y;
      if (px >= 0 && px < img.width && py >= 0 && py < img.height) {
        const o = (py * img.width + px) * 4;
        img.data[o] = 242;
        img.data[o + 1] = 242;
        img.data[o + 2] = 246;
        img.data[o + 3] = 255;
      }
    }
  }
}

export function analyzeProjectForAi3D(project: Project3D): AiSceneDiagnostics3D {
  const b = computeMeshesBounds3D(project.meshes);
  let vertexCount = 0;
  let triangleCount = 0;
  let unskinnedMeshCount = 0;

  for (const m of project.meshes) {
    if (!m.visible) continue;
    vertexCount += m.positions.length / 3;
    triangleCount += Math.floor(m.indices.length / 3);
    if (project.skeleton && (!m.joints || !m.weights)) unskinnedMeshCount++;
  }

  const warnings: string[] = [];
  if (project.meshes.length === 0) warnings.push("Scene has 0 meshes.");
  if (project.markers.length > 0 && !project.skeleton) {
    warnings.push("Markers are pinned, but rig has not been built yet (call studio3d_build_rig).");
  }
  if (unskinnedMeshCount > 0) {
    warnings.push(`${unskinnedMeshCount} mesh(es) lack skin weights after geometry edit — rebuild rig to re-skin.`);
  }
  if (vertexCount < 50 && project.meshes.some((m) => !m.flatShading)) {
    warnings.push("Low vertex count (<50 verts) — subdivide before using 3D sculpt brushes for fine detail.");
  }

  const round3 = (v: Vec3_3D): Vec3_3D => [Number(v[0].toFixed(3)), Number(v[1].toFixed(3)), Number(v[2].toFixed(3))];

  return {
    projectName: project.name,
    meshCount: project.meshes.length,
    vertexCount,
    triangleCount,
    bounds: {
      min: round3(b.min),
      max: round3(b.max),
      size: round3(b.size),
      center: round3(b.center),
    },
    markerCount: project.markers.length,
    markers: project.markers.map((mk) => ({
      name: mk.name,
      role: mk.role,
      position: round3(mk.position),
      mirrorX: Boolean(mk.mirrorX),
      chainSegments: mk.chainSegments ?? 1,
      functionNote: mk.functionNote,
    })),
    boneCount: project.skeleton?.bones.length ?? 0,
    unskinnedMeshCount,
    animationClips: project.animations.map((a) => ({
      name: a.name,
      durationSec: Number(a.durationSec.toFixed(2)),
      trackCount: a.tracks.length,
    })),
    materials: project.materials.map((m) => ({
      name: m.name,
      shader: m.shader,
      pattern: m.proceduralPattern,
    })),
    warnings,
  };
}

/**
 * Renders a 2x2 multi-angle AI spatial perception contact sheet:
 * Top-Left: FRONT (+Z ortho) | Top-Right: RIGHT (+X ortho)
 * Bottom-Left: 3/4 SHADED    | Bottom-Right: RIG & WEIGHT HEATMAP
 */
export function renderAiInspectionSheet3D(
  project: Project3D,
  panelSize = 200,
  clip?: AnimClip3D | null,
  timeSec = 0,
): { sheet: Image; diagnostics: AiSceneDiagnostics3D } {
  const S = clamp3D(Math.round(panelSize), 96, 360);
  const b = computeMeshesBounds3D(project.meshes);
  const maxSpan = Math.max(b.size[0], b.size[1], b.size[2]);
  const orthoScale = Math.max(0.25, maxSpan * 0.72);
  const dist = Math.max(0.9, maxSpan * 1.85 + b.radius * 1.25);

  const frontCam: Camera3D = {
    yawDeg: 0,
    pitchDeg: 0,
    rollDeg: 0,
    distance: dist,
    target: b.center,
    fovDeg: 38,
    projection: "orthographic",
    orthoScale,
  };
  const sideCam: Camera3D = { ...frontCam, yawDeg: 90 };
  const perspCam: Camera3D = {
    yawDeg: 34,
    pitchDeg: 20,
    rollDeg: 0,
    distance: dist,
    target: b.center,
    fovDeg: 38,
    projection: "perspective",
    orthoScale,
  };

  const pFront = renderProject3D(project, S, S, { cameraOverride: frontCam, clip, timeSec, showOverlays: true, showRulers: true });
  const pSide = renderProject3D(project, S, S, { cameraOverride: sideCam, clip, timeSec, showOverlays: true, showRulers: true });
  const pPersp = renderProject3D(project, S, S, { cameraOverride: perspCam, clip, timeSec, showOverlays: false, showRulers: true });
  const pWeights = renderProject3D(project, S, S, {
    cameraOverride: perspCam,
    shaderOverride: project.skeleton ? "weight-heatmap" : "normal-debug",
    clip,
    timeSec,
    showOverlays: true,
    showRulers: true,
  });

  stampPanelLabel(pFront, "FRONT +Z");
  stampPanelLabel(pSide, "RIGHT +X");
  stampPanelLabel(pPersp, "3-4 SHADED");
  stampPanelLabel(pWeights, project.skeleton ? "RIG WEIGHTS" : "NORMALS");

  const W = S * 2 + 2;
  const H = S * 2 + 2;
  const out = new Uint8ClampedArray(W * H * 4);
  // Divider lines
  for (let i = 0; i < W * H; i++) {
    out[i * 4] = 36; out[i * 4 + 1] = 36; out[i * 4 + 2] = 42; out[i * 4 + 3] = 255;
  }

  const blit = (src: Image, ox: number, oy: number) => {
    for (let y = 0; y < S; y++) {
      const srcOff = y * S * 4;
      const dstOff = ((oy + y) * W + ox) * 4;
      out.set(src.data.subarray(srcOff, srcOff + S * 4), dstOff);
    }
  };
  blit(pFront, 0, 0);
  blit(pSide, S + 2, 0);
  blit(pPersp, 0, S + 2);
  blit(pWeights, S + 2, S + 2);

  void vec3Len;
  return {
    sheet: { width: W, height: H, data: out },
    diagnostics: analyzeProjectForAi3D(project),
  };
}
