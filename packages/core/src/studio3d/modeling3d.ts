import { newId } from "../model/ids";
import type { Image } from "../render/composite";
import {
  clamp3D,
  computeMeshNormals3D,
  defaultTRS3D,
  mat4FromTRS3D,
  mat4TransformDir3D,
  mat4TransformPoint3D,
  vec3Add,
  vec3Cross,
  vec3Dot,
  vec3Len,
  vec3Normalize,
  vec3Scale,
  vec3Sub,
} from "./math3d";
import type {
  MaterialShader3D,
  MeshObject3D,
  PrimitiveKind3D,
  ProceduralTexturePattern3D,
  Project3D,
  SculptStroke3D,
  Vec2_3D,
  Vec3_3D,
  Vec4_3D,
} from "./types3d";

export interface PrimitiveOptions3D {
  name?: string;
  materialId?: string;
  size?: Vec3_3D;
  radius?: number;
  tubeRadius?: number;
  height?: number;
  radialSegments?: number;
  heightSegments?: number;
  subdivisions?: number;
  /** For lathe: 2D profile points [radius, y][] */
  profile?: Vec2_3D[];
  /** For tube: 3D path points + optional per-point radius */
  path?: Array<{ pos: Vec3_3D; radius: number }>;
  position?: Vec3_3D;
  flatShading?: boolean;
}

export function createDefaultMaterial3D(name = "Standard PBR", baseColor: Vec4_3D = [0.76, 0.78, 0.84, 1]): MaterialShader3D {
  return {
    id: newId("mat"),
    name,
    shader: "pbr",
    baseColor,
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
}

export function createEmptyProject3D(name = "Untitled 3D"): Project3D {
  const defaultMat = createDefaultMaterial3D("Clay Base", [0.78, 0.76, 0.74, 1]);
  return {
    id: newId("p3d"),
    name,
    meshes: [],
    materials: [defaultMat],
    markers: [],
    skeleton: null,
    animations: [],
    poseEulerDeg: {},
    poseTranslation: {},
    camera: {
      yawDeg: 32,
      pitchDeg: 20,
      rollDeg: 0,
      distance: 3.2,
      target: [0, 0.75, 0],
      fovDeg: 40,
      projection: "perspective",
      orthoScale: 1.6,
    },
    environment: {
      keyLightAzimuthDeg: -38,
      keyLightElevationDeg: 46,
      keyLightIntensity: 1.15,
      keyLightColor: [1.0, 0.97, 0.92],
      skyAmbientColor: [0.56, 0.65, 0.82],
      groundAmbientColor: [0.26, 0.22, 0.2],
      ambientIntensity: 0.42,
      backgroundColor: [0.08, 0.085, 0.1, 1],
      showFloorGrid: true,
      showMarkers: true,
      showBones: true,
      activeBoneIndex: -1,
    },
  };
}

// ---------- Geometric Primitives ----------

function buildSubdividedBox(sx: number, sy: number, sz: number, seg: number) {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const hx = sx * 0.5, hy = sy * 0.5, hz = sz * 0.5;
  const n = Math.max(1, Math.min(24, Math.round(seg)));

  // 6 faces with (n+1)x(n+1) grid so box can be sculpted/subdivided/bent smoothly!
  const faces: Array<{ origin: Vec3_3D; uDir: Vec3_3D; vDir: Vec3_3D }> = [
    { origin: [-hx, -hy, hz], uDir: [sx, 0, 0], vDir: [0, sy, 0] },   // +Z front
    { origin: [hx, -hy, -hz], uDir: [-sx, 0, 0], vDir: [0, sy, 0] },  // -Z back
    { origin: [hx, -hy, hz], uDir: [0, 0, -sz], vDir: [0, sy, 0] },   // +X right
    { origin: [-hx, -hy, -hz], uDir: [0, 0, sz], vDir: [0, sy, 0] },  // -X left
    { origin: [-hx, hy, hz], uDir: [sx, 0, 0], vDir: [0, 0, -sz] },   // +Y top
    { origin: [-hx, -hy, -hz], uDir: [sx, 0, 0], vDir: [0, 0, sz] },  // -Y bottom
  ];

  // Weld vertices across edges so sculpting & subdivision don't split box seams!
  const vMap = new Map<string, number>();
  const addVert = (p: Vec3_3D, u: number, v: number): number => {
    const key = `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)},${Math.round(p[2] * 1e4)}`;
    const existing = vMap.get(key);
    if (existing !== undefined) return existing;
    const vi = pos.length / 3;
    pos.push(p[0], p[1], p[2]);
    uv.push(u, v);
    vMap.set(key, vi);
    return vi;
  };

  for (const f of faces) {
    const grid: number[] = [];
    for (let j = 0; j <= n; j++) {
      const vt = j / n;
      for (let i = 0; i <= n; i++) {
        const ut = i / n;
        const p: Vec3_3D = [
          f.origin[0] + f.uDir[0] * ut + f.vDir[0] * vt,
          f.origin[1] + f.uDir[1] * ut + f.vDir[1] * vt,
          f.origin[2] + f.uDir[2] * ut + f.vDir[2] * vt,
        ];
        grid.push(addVert(p, ut, vt));
      }
    }
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const a = grid[j * (n + 1) + i]!;
        const b = grid[j * (n + 1) + i + 1]!;
        const c = grid[(j + 1) * (n + 1) + i + 1]!;
        const d = grid[(j + 1) * (n + 1) + i]!;
        idx.push(a, b, c, a, c, d);
      }
    }
  }
  return { positions: new Float32Array(pos), uvs: new Float32Array(uv), indices: new Uint32Array(idx) };
}

function buildUvSphere(radius: number, radialSeg: number, heightSeg: number) {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const rs = Math.max(6, radialSeg);
  const hs = Math.max(4, heightSeg);
  for (let y = 0; y <= hs; y++) {
    const v = y / hs;
    const phi = v * Math.PI;
    for (let x = 0; x <= rs; x++) {
      const u = x / rs;
      const theta = u * Math.PI * 2;
      const px = -radius * Math.cos(theta) * Math.sin(phi);
      const py = radius * Math.cos(phi);
      const pz = radius * Math.sin(theta) * Math.sin(phi);
      pos.push(px, py, pz);
      uv.push(u, 1 - v);
    }
  }
  for (let y = 0; y < hs; y++) {
    for (let x = 0; x < rs; x++) {
      const a = y * (rs + 1) + x;
      const b = a + 1;
      const c = a + (rs + 1) + 1;
      const d = a + (rs + 1);
      if (y !== 0) idx.push(a, d, b);
      if (y !== hs - 1) idx.push(b, d, c);
    }
  }
  return { positions: new Float32Array(pos), uvs: new Float32Array(uv), indices: new Uint32Array(idx) };
}

function buildIcosphere(radius: number, subdivisions: number) {
  const t = (1 + Math.sqrt(5)) / 2;
  const rawVerts: Vec3_3D[] = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ].map((v) => vec3Normalize(v as Vec3_3D));

  let faces: Array<[number, number, number]> = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];

  const sub = clamp3D(Math.round(subdivisions), 0, 4);
  for (let s = 0; s < sub; s++) {
    const midCache = new Map<string, number>();
    const mid = (i0: number, i1: number): number => {
      const k = i0 < i1 ? `${i0}_${i1}` : `${i1}_${i0}`;
      const hit = midCache.get(k);
      if (hit !== undefined) return hit;
      const a = rawVerts[i0]!;
      const b = rawVerts[i1]!;
      const m = vec3Normalize([(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5]);
      const idx = rawVerts.length;
      rawVerts.push(m);
      midCache.set(k, idx);
      return idx;
    };
    const nextFaces: Array<[number, number, number]> = [];
    for (const [a, b, c] of faces) {
      const ab = mid(a, b);
      const bc = mid(b, c);
      const ca = mid(c, a);
      nextFaces.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    faces = nextFaces;
  }

  const positions = new Float32Array(rawVerts.length * 3);
  const uvs = new Float32Array(rawVerts.length * 2);
  for (let i = 0; i < rawVerts.length; i++) {
    const v = rawVerts[i]!;
    positions[i * 3] = v[0] * radius;
    positions[i * 3 + 1] = v[1] * radius;
    positions[i * 3 + 2] = v[2] * radius;
    uvs[i * 2] = 0.5 + Math.atan2(v[2], v[0]) / (2 * Math.PI);
    uvs[i * 2 + 1] = 0.5 + Math.asin(clamp3D(v[1], -1, 1)) / Math.PI;
  }
  const indices = new Uint32Array(faces.length * 3);
  for (let i = 0; i < faces.length; i++) {
    indices[i * 3] = faces[i]![0];
    indices[i * 3 + 1] = faces[i]![1];
    indices[i * 3 + 2] = faces[i]![2];
  }
  return { positions, uvs, indices };
}

function buildLathe(profile: Vec2_3D[], radialSeg: number) {
  const rs = Math.max(6, radialSeg);
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const rows = profile.length;
  for (let j = 0; j < rows; j++) {
    const [r, y] = profile[j]!;
    const v = rows > 1 ? j / (rows - 1) : 0;
    for (let i = 0; i <= rs; i++) {
      const u = i / rs;
      const th = u * Math.PI * 2;
      pos.push(Math.cos(th) * r, y, Math.sin(th) * r);
      uv.push(u, v);
    }
  }
  for (let j = 0; j < rows - 1; j++) {
    for (let i = 0; i < rs; i++) {
      const a = j * (rs + 1) + i;
      const b = a + 1;
      const c = a + (rs + 1) + 1;
      const d = a + (rs + 1);
      idx.push(a, b, c, a, c, d);
    }
  }
  return { positions: new Float32Array(pos), uvs: new Float32Array(uv), indices: new Uint32Array(idx) };
}

function buildTube(path: Array<{ pos: Vec3_3D; radius: number }>, radialSeg: number) {
  const rs = Math.max(5, radialSeg);
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const pts = path.length >= 2 ? path : [{ pos: [0, 0, 0] as Vec3_3D, radius: 0.2 }, { pos: [0, 1, 0] as Vec3_3D, radius: 0.1 }];

  let prevNormal: Vec3_3D = [1, 0, 0];
  for (let j = 0; j < pts.length; j++) {
    const cur = pts[j]!;
    const prev = pts[Math.max(0, j - 1)]!;
    const next = pts[Math.min(pts.length - 1, j + 1)]!;
    const tangent = vec3Normalize(vec3Sub(next.pos, prev.pos));
    if (j === 0) {
      const up: Vec3_3D = Math.abs(tangent[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      prevNormal = vec3Normalize(vec3Cross(up, tangent));
    } else {
      const proj = vec3Sub(prevNormal, vec3Scale(tangent, vec3Dot(prevNormal, tangent)));
      if (vec3Len(proj) > 1e-5) prevNormal = vec3Normalize(proj);
    }
    const binormal = vec3Normalize(vec3Cross(tangent, prevNormal));
    const v = j / (pts.length - 1);
    for (let i = 0; i <= rs; i++) {
      const u = i / rs;
      const th = u * Math.PI * 2;
      const c = Math.cos(th) * cur.radius;
      const s = Math.sin(th) * cur.radius;
      const p: Vec3_3D = [
        cur.pos[0] + prevNormal[0] * c + binormal[0] * s,
        cur.pos[1] + prevNormal[1] * c + binormal[1] * s,
        cur.pos[2] + prevNormal[2] * c + binormal[2] * s,
      ];
      pos.push(p[0], p[1], p[2]);
      uv.push(u, v);
    }
  }
  for (let j = 0; j < pts.length - 1; j++) {
    for (let i = 0; i < rs; i++) {
      const a = j * (rs + 1) + i;
      const b = a + 1;
      const c = a + (rs + 1) + 1;
      const d = a + (rs + 1);
      idx.push(a, c, b, a, d, c);
    }
  }
  return { positions: new Float32Array(pos), uvs: new Float32Array(uv), indices: new Uint32Array(idx) };
}

export function createPrimitive3D(kind: PrimitiveKind3D, opts: PrimitiveOptions3D = {}): MeshObject3D {
  const r = opts.radius ?? 0.5;
  const h = opts.height ?? 1.0;
  const rs = opts.radialSegments ?? 20;
  const hs = opts.heightSegments ?? 12;
  let geo: { positions: Float32Array; uvs: Float32Array; indices: Uint32Array };

  switch (kind) {
    case "box": {
      const [sx, sy, sz] = opts.size ?? [1, 1, 1];
      geo = buildSubdividedBox(sx, sy, sz, opts.subdivisions ?? 3);
      break;
    }
    case "sphere":
      geo = buildUvSphere(r, rs, hs);
      break;
    case "icosphere":
      geo = buildIcosphere(r, opts.subdivisions ?? 2);
      break;
    case "cylinder": {
      const hy = h * 0.5;
      const prof: Vec2_3D[] = [[0.0001, -hy], [r, -hy]];
      const steps = Math.max(2, Math.round(hs / 2));
      for (let i = 1; i < steps; i++) prof.push([r, -hy + (h * i) / steps]);
      prof.push([r, hy], [0.0001, hy]);
      geo = buildLathe(prof, rs);
      break;
    }
    case "cone": {
      const hy = h * 0.5;
      const prof: Vec2_3D[] = [[0.0001, -hy], [r, -hy], [r * 0.5, 0], [0.0001, hy]];
      geo = buildLathe(prof, rs);
      break;
    }
    case "capsule": {
      const cylH = Math.max(0.05, h - 2 * r);
      const prof: Vec2_3D[] = [];
      const capSeg = 6;
      for (let i = 0; i <= capSeg; i++) {
        const a = -Math.PI * 0.5 + (Math.PI * 0.5 * i) / capSeg;
        prof.push([Math.max(0.0001, Math.cos(a) * r), -cylH * 0.5 + Math.sin(a) * r]);
      }
      for (let i = 1; i < 4; i++) {
        prof.push([r, -cylH * 0.5 + (cylH * i) / 4]);
      }
      for (let i = 0; i <= capSeg; i++) {
        const a = (Math.PI * 0.5 * i) / capSeg;
        prof.push([Math.max(0.0001, Math.cos(a) * r), cylH * 0.5 + Math.sin(a) * r]);
      }
      geo = buildLathe(prof, rs);
      break;
    }
    case "torus": {
      const tr = opts.tubeRadius ?? r * 0.35;
      const pos: number[] = [];
      const uv: number[] = [];
      const idx: number[] = [];
      const segU = Math.max(8, rs);
      const segV = Math.max(6, hs);
      for (let j = 0; j <= segV; j++) {
        const v = (j / segV) * Math.PI * 2;
        for (let i = 0; i <= segU; i++) {
          const u = (i / segU) * Math.PI * 2;
          pos.push((r + tr * Math.cos(v)) * Math.cos(u), tr * Math.sin(v), (r + tr * Math.cos(v)) * Math.sin(u));
          uv.push(i / segU, j / segV);
        }
      }
      for (let j = 0; j < segV; j++) {
        for (let i = 0; i < segU; i++) {
          const a = j * (segU + 1) + i;
          const b = a + 1;
          const c = a + (segU + 1) + 1;
          const d = a + (segU + 1);
          idx.push(a, b, c, a, c, d);
        }
      }
      geo = { positions: new Float32Array(pos), uvs: new Float32Array(uv), indices: new Uint32Array(idx) };
      break;
    }
    case "plane": {
      const [sx, , sz] = opts.size ?? [2, 0, 2];
      const n = Math.max(1, opts.subdivisions ?? 8);
      const pos: number[] = [];
      const uv: number[] = [];
      const idx: number[] = [];
      for (let j = 0; j <= n; j++) {
        for (let i = 0; i <= n; i++) {
          const u = i / n, v = j / n;
          pos.push((u - 0.5) * sx, 0, (v - 0.5) * sz);
          uv.push(u, v);
        }
      }
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const a = j * (n + 1) + i;
          const b = a + 1;
          const c = a + (n + 1) + 1;
          const d = a + (n + 1);
          idx.push(a, d, c, a, c, b);
        }
      }
      geo = { positions: new Float32Array(pos), uvs: new Float32Array(uv), indices: new Uint32Array(idx) };
      break;
    }
    case "lathe": {
      const prof = opts.profile ?? [[0.001, 0], [0.35, 0], [0.45, 0.3], [0.22, 0.65], [0.32, 0.9], [0.001, 1.0]];
      geo = buildLathe(prof, rs);
      break;
    }
    case "tube": {
      const path = opts.path ?? [
        { pos: [0, 0, 0], radius: 0.2 },
        { pos: [0, 0.4, 0.1], radius: 0.15 },
        { pos: [0, 0.8, 0.3], radius: 0.08 },
        { pos: [0, 1.1, 0.55], radius: 0.015 },
      ];
      geo = buildTube(path, rs);
      break;
    }
  }

  const trs = defaultTRS3D();
  if (opts.position) trs.translation = [...opts.position];
  const flatShading = opts.flatShading ?? false;

  return {
    id: newId("msh"),
    name: opts.name ?? kind[0]!.toUpperCase() + kind.slice(1),
    positions: geo.positions,
    normals: computeMeshNormals3D(geo.positions, geo.indices, flatShading),
    uvs: geo.uvs,
    indices: geo.indices,
    materialId: opts.materialId ?? "default",
    transform: trs,
    visible: true,
    locked: false,
    flatShading,
  };
}

// ---------- Mesh Adjacency Helper ----------

export function buildVertexAdjacency3D(vertexCount: number, indices: Uint32Array): number[][] {
  const adj: Array<Set<number>> = Array.from({ length: vertexCount }, () => new Set<number>());
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i]!;
    const b = indices[i + 1]!;
    const c = indices[i + 2]!;
    if (a < vertexCount && b < vertexCount && c < vertexCount) {
      adj[a]!.add(b); adj[a]!.add(c);
      adj[b]!.add(a); adj[b]!.add(c);
      adj[c]!.add(a); adj[c]!.add(b);
    }
  }
  return adj.map((s) => Array.from(s));
}

function taubinSmoothPositions(positions: Float32Array, adj: number[][], iterations: number, strength = 1) {
  const vCount = positions.length / 3;
  const tmp = new Float32Array(positions.length);
  const stepPass = (factor: number) => {
    tmp.set(positions);
    for (let v = 0; v < vCount; v++) {
      const nbrs = adj[v]!;
      if (nbrs.length === 0) continue;
      let sx = 0, sy = 0, sz = 0;
      for (const n of nbrs) {
        sx += tmp[n * 3]!;
        sy += tmp[n * 3 + 1]!;
        sz += tmp[n * 3 + 2]!;
      }
      const inv = 1 / nbrs.length;
      const lx = sx * inv - tmp[v * 3]!;
      const ly = sy * inv - tmp[v * 3 + 1]!;
      const lz = sz * inv - tmp[v * 3 + 2]!;
      positions[v * 3] = tmp[v * 3]! + lx * factor;
      positions[v * 3 + 1] = tmp[v * 3 + 1]! + ly * factor;
      positions[v * 3 + 2] = tmp[v * 3 + 2]! + lz * factor;
    }
  };
  const lambda = 0.5 * clamp3D(strength, 0, 1);
  const mu = -0.53 * clamp3D(strength, 0, 1);
  for (let it = 0; it < iterations; it++) {
    stepPass(lambda);
    stepPass(mu);
  }
}

// ---------- High-Quality Subdivision Surface (1-to-4 Split + Volume-Preserving Smooth) ----------

export function subdivideMesh3D(mesh: MeshObject3D, iterations = 1, smoothStrength = 0.85): MeshObject3D {
  let curPos = new Float32Array(mesh.positions);
  let curUv = new Float32Array(mesh.uvs);
  let curIdx = new Uint32Array(mesh.indices);
  const iters = clamp3D(Math.round(iterations), 1, 3);

  for (let it = 0; it < iters; it++) {
    const posList = Array.from(curPos);
    const uvList = Array.from(curUv);
    const edgeMid = new Map<string, number>();

    const getMid = (i0: number, i1: number): number => {
      const key = i0 < i1 ? `${i0}_${i1}` : `${i1}_${i0}`;
      const hit = edgeMid.get(key);
      if (hit !== undefined) return hit;
      const vi = posList.length / 3;
      posList.push(
        (posList[i0 * 3]! + posList[i1 * 3]!) * 0.5,
        (posList[i0 * 3 + 1]! + posList[i1 * 3 + 1]!) * 0.5,
        (posList[i0 * 3 + 2]! + posList[i1 * 3 + 2]!) * 0.5,
      );
      uvList.push(
        ((uvList[i0 * 2] ?? 0) + (uvList[i1 * 2] ?? 0)) * 0.5,
        ((uvList[i0 * 2 + 1] ?? 0) + (uvList[i1 * 2 + 1] ?? 0)) * 0.5,
      );
      edgeMid.set(key, vi);
      return vi;
    };

    const nextIdx = new Uint32Array(curIdx.length * 4);
    let outPtr = 0;
    for (let f = 0; f + 2 < curIdx.length; f += 3) {
      const a = curIdx[f]!;
      const b = curIdx[f + 1]!;
      const c = curIdx[f + 2]!;
      const ab = getMid(a, b);
      const bc = getMid(b, c);
      const ca = getMid(c, a);
      nextIdx[outPtr++] = a;  nextIdx[outPtr++] = ab; nextIdx[outPtr++] = ca;
      nextIdx[outPtr++] = b;  nextIdx[outPtr++] = bc; nextIdx[outPtr++] = ab;
      nextIdx[outPtr++] = c;  nextIdx[outPtr++] = ca; nextIdx[outPtr++] = bc;
      nextIdx[outPtr++] = ab; nextIdx[outPtr++] = bc; nextIdx[outPtr++] = ca;
    }

    curPos = new Float32Array(posList);
    curUv = new Float32Array(uvList);
    curIdx = nextIdx;

    if (smoothStrength > 0) {
      const adj = buildVertexAdjacency3D(curPos.length / 3, curIdx);
      taubinSmoothPositions(curPos, adj, 2, smoothStrength);
    }
  }

  return {
    ...mesh,
    positions: curPos,
    uvs: curUv,
    indices: curIdx,
    normals: computeMeshNormals3D(curPos, curIdx, false),
    flatShading: false,
    // Invalidate stale per-vertex skin arrays so auto-rigger re-skins cleanly at new vertex count
    ...(mesh.joints ? { joints: undefined, weights: undefined } : {}),
  };
}

// ---------- Low-Poly Vertex Clustering Decimator & Mesh Deformers ----------

export function decimateLowPoly3D(mesh: MeshObject3D, gridCellSize = 0.08): MeshObject3D {
  const cell = Math.max(0.005, gridCellSize);
  const buckets = new Map<string, { sum: Vec3_3D; uvSum: Vec2_3D; count: number; newIdx: number }>();
  const oldCount = mesh.positions.length / 3;
  const remap = new Uint32Array(oldCount);
  let nextVertCount = 0;

  for (let i = 0; i < oldCount; i++) {
    const px = mesh.positions[i * 3]!;
    const py = mesh.positions[i * 3 + 1]!;
    const pz = mesh.positions[i * 3 + 2]!;
    const k = `${Math.round(px / cell)}_${Math.round(py / cell)}_${Math.round(pz / cell)}`;
    let b = buckets.get(k);
    if (!b) {
      b = { sum: [0, 0, 0], uvSum: [0, 0], count: 0, newIdx: nextVertCount++ };
      buckets.set(k, b);
    }
    b.sum[0] += px;
    b.sum[1] += py;
    b.sum[2] += pz;
    b.uvSum[0] += mesh.uvs[i * 2] ?? 0;
    b.uvSum[1] += mesh.uvs[i * 2 + 1] ?? 0;
    b.count++;
    remap[i] = b.newIdx;
  }

  const nextPos = new Float32Array(nextVertCount * 3);
  const nextUv = new Float32Array(nextVertCount * 2);
  for (const b of buckets.values()) {
    const inv = 1 / b.count;
    nextPos[b.newIdx * 3] = b.sum[0] * inv;
    nextPos[b.newIdx * 3 + 1] = b.sum[1] * inv;
    nextPos[b.newIdx * 3 + 2] = b.sum[2] * inv;
    nextUv[b.newIdx * 2] = b.uvSum[0] * inv;
    nextUv[b.newIdx * 2 + 1] = b.uvSum[1] * inv;
  }

  const keptIdx: number[] = [];
  for (let f = 0; f + 2 < mesh.indices.length; f += 3) {
    const a = remap[mesh.indices[f]!]!;
    const b = remap[mesh.indices[f + 1]!]!;
    const c = remap[mesh.indices[f + 2]!]!;
    if (a !== b && b !== c && a !== c) {
      keptIdx.push(a, b, c);
    }
  }
  const indices = new Uint32Array(keptIdx);
  return {
    ...mesh,
    positions: nextPos,
    uvs: nextUv,
    indices,
    normals: computeMeshNormals3D(nextPos, indices, true),
    flatShading: true,
    ...(mesh.joints ? { joints: undefined, weights: undefined } : {}),
  };
}

export function extrudeFaces3D(
  mesh: MeshObject3D,
  faceIndices: number[],
  distance: number,
  insetScale = 0.85,
): MeshObject3D {
  const faceSet = new Set(faceIndices);
  const pos = Array.from(mesh.positions);
  const uv = Array.from(mesh.uvs);
  const nextIndices: number[] = [];
  const totalFaces = Math.floor(mesh.indices.length / 3);

  for (let f = 0; f < totalFaces; f++) {
    const i0 = mesh.indices[f * 3]!;
    const i1 = mesh.indices[f * 3 + 1]!;
    const i2 = mesh.indices[f * 3 + 2]!;
    if (!faceSet.has(f)) {
      nextIndices.push(i0, i1, i2);
      continue;
    }
    const p0: Vec3_3D = [pos[i0 * 3]!, pos[i0 * 3 + 1]!, pos[i0 * 3 + 2]!];
    const p1: Vec3_3D = [pos[i1 * 3]!, pos[i1 * 3 + 1]!, pos[i1 * 3 + 2]!];
    const p2: Vec3_3D = [pos[i2 * 3]!, pos[i2 * 3 + 1]!, pos[i2 * 3 + 2]!];
    const fn = vec3Normalize(vec3Cross(vec3Sub(p1, p0), vec3Sub(p2, p0)));
    const center: Vec3_3D = [
      (p0[0] + p1[0] + p2[0]) / 3,
      (p0[1] + p1[1] + p2[1]) / 3,
      (p0[2] + p1[2] + p2[2]) / 3,
    ];
    const mkCap = (origIdx: number, p: Vec3_3D): number => {
      const scaled = vec3Add(center, vec3Scale(vec3Sub(p, center), insetScale));
      const lifted = vec3Add(scaled, vec3Scale(fn, distance));
      const ni = pos.length / 3;
      pos.push(lifted[0], lifted[1], lifted[2]);
      uv.push(uv[origIdx * 2] ?? 0.5, uv[origIdx * 2 + 1] ?? 0.5);
      return ni;
    };
    const e0 = mkCap(i0, p0);
    const e1 = mkCap(i1, p1);
    const e2 = mkCap(i2, p2);
    // Cap face
    nextIndices.push(e0, e1, e2);
    // 3 side quads
    nextIndices.push(i0, i1, e1, i0, e1, e0);
    nextIndices.push(i1, i2, e2, i1, e2, e1);
    nextIndices.push(i2, i0, e0, i2, e0, e2);
  }

  const positions = new Float32Array(pos);
  const uvs = new Float32Array(uv);
  const indices = new Uint32Array(nextIndices);
  return {
    ...mesh,
    positions,
    uvs,
    indices,
    normals: computeMeshNormals3D(positions, indices, mesh.flatShading),
  };
}

export function deformMesh3D(
  mesh: MeshObject3D,
  op:
    | { kind: "taper"; axis: "x" | "y" | "z"; amount: number }
    | { kind: "twist"; axis: "x" | "y" | "z"; totalDeg: number }
    | { kind: "bend"; axis: "y"; angleDeg: number }
    | { kind: "mirror-x" },
): MeshObject3D {
  if (op.kind === "mirror-x") {
    const vCount = mesh.positions.length / 3;
    const pos = new Float32Array(mesh.positions.length * 2);
    const uv = new Float32Array(mesh.uvs.length * 2);
    pos.set(mesh.positions, 0);
    uv.set(mesh.uvs, 0);
    for (let i = 0; i < vCount; i++) {
      pos[(vCount + i) * 3] = -mesh.positions[i * 3]!;
      pos[(vCount + i) * 3 + 1] = mesh.positions[i * 3 + 1]!;
      pos[(vCount + i) * 3 + 2] = mesh.positions[i * 3 + 2]!;
      uv[(vCount + i) * 2] = mesh.uvs[i * 2] ?? 0;
      uv[(vCount + i) * 2 + 1] = mesh.uvs[i * 2 + 1] ?? 0;
    }
    const idx = new Uint32Array(mesh.indices.length * 2);
    idx.set(mesh.indices, 0);
    for (let f = 0; f + 2 < mesh.indices.length; f += 3) {
      // Reverse winding for mirrored half
      idx[mesh.indices.length + f] = vCount + mesh.indices[f]!;
      idx[mesh.indices.length + f + 1] = vCount + mesh.indices[f + 2]!;
      idx[mesh.indices.length + f + 2] = vCount + mesh.indices[f + 1]!;
    }
    return {
      ...mesh,
      positions: pos,
      uvs: uv,
      indices: idx,
      normals: computeMeshNormals3D(pos, idx, mesh.flatShading),
    };
  }

  const pos = new Float32Array(mesh.positions);
  const vCount = pos.length / 3;
  let minA = Infinity, maxA = -Infinity;
  const axIdx = op.axis === "x" ? 0 : op.axis === "y" ? 1 : 2;
  for (let i = 0; i < vCount; i++) {
    const v = pos[i * 3 + axIdx]!;
    if (v < minA) minA = v;
    if (v > maxA) maxA = v;
  }
  const span = Math.max(1e-5, maxA - minA);

  for (let i = 0; i < vCount; i++) {
    const x = pos[i * 3]!;
    const y = pos[i * 3 + 1]!;
    const z = pos[i * 3 + 2]!;
    const t = (pos[i * 3 + axIdx]! - minA) / span; // 0..1

    if (op.kind === "taper") {
      const s = Math.max(0.02, 1 + op.amount * (t - 0.5));
      if (axIdx === 1) {
        pos[i * 3] = x * s;
        pos[i * 3 + 2] = z * s;
      } else if (axIdx === 0) {
        pos[i * 3 + 1] = y * s;
        pos[i * 3 + 2] = z * s;
      } else {
        pos[i * 3] = x * s;
        pos[i * 3 + 1] = y * s;
      }
    } else if (op.kind === "twist") {
      const ang = ((t - 0.5) * op.totalDeg * Math.PI) / 180;
      const c = Math.cos(ang), s = Math.sin(ang);
      if (axIdx === 1) {
        pos[i * 3] = x * c - z * s;
        pos[i * 3 + 2] = x * s + z * c;
      } else if (axIdx === 0) {
        pos[i * 3 + 1] = y * c - z * s;
        pos[i * 3 + 2] = y * s + z * c;
      } else {
        pos[i * 3] = x * c - y * s;
        pos[i * 3 + 1] = x * s + y * c;
      }
    } else if (op.kind === "bend") {
      const rad = (op.angleDeg * Math.PI) / 180;
      if (Math.abs(rad) > 1e-4) {
        const R = span / rad;
        const theta = (t - 0.5) * rad;
        pos[i * 3] = (R - x) * Math.sin(theta);
        pos[i * 3 + 1] = (minA + maxA) * 0.5 + (R - x) * (1 - Math.cos(theta)) + (y - (minA + maxA) * 0.5) * Math.cos(theta);
      }
    }
  }

  return {
    ...mesh,
    positions: pos,
    normals: computeMeshNormals3D(pos, mesh.indices, mesh.flatShading),
  };
}

export function mergeMeshes3D(meshes: MeshObject3D[], name = "Merged Mesh"): MeshObject3D {
  let totalVerts = 0;
  let totalIndices = 0;
  for (const m of meshes) {
    totalVerts += m.positions.length / 3;
    totalIndices += m.indices.length;
  }
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const indices = new Uint32Array(totalIndices);

  let vOffset = 0;
  let iOffset = 0;
  for (const m of meshes) {
    const mat = mat4FromTRS3D(m.transform.translation, m.transform.rotation, m.transform.scale);
    const vc = m.positions.length / 3;
    for (let i = 0; i < vc; i++) {
      const wp = mat4TransformPoint3D(mat, [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!]);
      const wn = mat4TransformDir3D(mat, [m.normals[i * 3] ?? 0, m.normals[i * 3 + 1] ?? 1, m.normals[i * 3 + 2] ?? 0]);
      positions[(vOffset + i) * 3] = wp[0];
      positions[(vOffset + i) * 3 + 1] = wp[1];
      positions[(vOffset + i) * 3 + 2] = wp[2];
      normals[(vOffset + i) * 3] = wn[0];
      normals[(vOffset + i) * 3 + 1] = wn[1];
      normals[(vOffset + i) * 3 + 2] = wn[2];
      uvs[(vOffset + i) * 2] = m.uvs[i * 2] ?? 0;
      uvs[(vOffset + i) * 2 + 1] = m.uvs[i * 2 + 1] ?? 0;
    }
    for (let j = 0; j < m.indices.length; j++) {
      indices[iOffset + j] = m.indices[j]! + vOffset;
    }
    vOffset += vc;
    iOffset += m.indices.length;
  }

  return {
    id: newId("msh"),
    name,
    positions,
    normals,
    uvs,
    indices,
    materialId: meshes[0]?.materialId ?? "default",
    transform: defaultTRS3D(),
    visible: true,
    locked: false,
    flatShading: meshes[0]?.flatShading ?? false,
  };
}

// ---------- 3D Vertex Sculpting Brush Engine ----------

function falloffWeight(dNorm: number, mode: SculptStroke3D["falloff"]): number {
  if (dNorm >= 1) return 0;
  if (mode === "constant") return 1;
  if (mode === "sharp") return (1 - dNorm) * (1 - dNorm) * (1 - dNorm);
  // Smooth cosine/cubic hermite bell curve
  const t = 1 - dNorm * dNorm;
  return t * t;
}

export function sculptMesh3D(mesh: MeshObject3D, stroke: SculptStroke3D): MeshObject3D {
  const pos = new Float32Array(mesh.positions);
  const orig = mesh.positions;
  const nrm = mesh.normals;
  const vCount = pos.length / 3;
  const radius = Math.max(1e-4, stroke.radius);
  const adj = stroke.brush === "smooth" ? buildVertexAdjacency3D(vCount, mesh.indices) : null;

  // Transform world-space brush center/normal into mesh local space
  const tx = mesh.transform.translation;
  const sx = mesh.transform.scale[0] || 1;
  const sy = mesh.transform.scale[1] || 1;
  const sz = mesh.transform.scale[2] || 1;

  const applyDab = (centerWorld: Vec3_3D, normalWorld: Vec3_3D, grabWorld?: Vec3_3D) => {
    const cx = (centerWorld[0] - tx[0]) / sx;
    const cy = (centerWorld[1] - tx[1]) / sy;
    const cz = (centerWorld[2] - tx[2]) / sz;
    const nLocal = vec3Normalize([normalWorld[0] / sx, normalWorld[1] / sy, normalWorld[2] / sz]);
    const localRad = radius / ((Math.abs(sx) + Math.abs(sy) + Math.abs(sz)) / 3);

    for (let i = 0; i < vCount; i++) {
      const vx = orig[i * 3]!;
      const vy = orig[i * 3 + 1]!;
      const vz = orig[i * 3 + 2]!;
      const dist = Math.hypot(vx - cx, vy - cy, vz - cz);
      if (dist >= localRad) continue;
      const w = falloffWeight(dist / localRad, stroke.falloff);
      const amt = w * stroke.strength;

      switch (stroke.brush) {
        case "draw": {
          const disp = amt * localRad * 0.35;
          pos[i * 3] = pos[i * 3]! + nLocal[0] * disp;
          pos[i * 3 + 1] = pos[i * 3 + 1]! + nLocal[1] * disp;
          pos[i * 3 + 2] = pos[i * 3 + 2]! + nLocal[2] * disp;
          break;
        }
        case "inflate": {
          const disp = amt * localRad * 0.35;
          const vnx = nrm[i * 3] ?? nLocal[0];
          const vny = nrm[i * 3 + 1] ?? nLocal[1];
          const vnz = nrm[i * 3 + 2] ?? nLocal[2];
          pos[i * 3] = pos[i * 3]! + vnx * disp;
          pos[i * 3 + 1] = pos[i * 3 + 1]! + vny * disp;
          pos[i * 3 + 2] = pos[i * 3 + 2]! + vnz * disp;
          break;
        }
        case "flatten": {
          const dx = vx - cx, dy = vy - cy, dz = vz - cz;
          const planeDist = dx * nLocal[0] + dy * nLocal[1] + dz * nLocal[2];
          const blend = clamp3D(Math.abs(amt), 0, 1);
          pos[i * 3] = pos[i * 3]! - nLocal[0] * planeDist * blend;
          pos[i * 3 + 1] = pos[i * 3 + 1]! - nLocal[1] * planeDist * blend;
          pos[i * 3 + 2] = pos[i * 3 + 2]! - nLocal[2] * planeDist * blend;
          break;
        }
        case "smooth": {
          const nbrs = adj![i]!;
          if (nbrs.length > 0) {
            let ax = 0, ay = 0, az = 0;
            for (const nb of nbrs) {
              ax += orig[nb * 3]!;
              ay += orig[nb * 3 + 1]!;
              az += orig[nb * 3 + 2]!;
            }
            const inv = 1 / nbrs.length;
            const blend = clamp3D(Math.abs(amt), 0, 0.9);
            pos[i * 3] = pos[i * 3]! + (ax * inv - vx) * blend;
            pos[i * 3 + 1] = pos[i * 3 + 1]! + (ay * inv - vy) * blend;
            pos[i * 3 + 2] = pos[i * 3 + 2]! + (az * inv - vz) * blend;
          }
          break;
        }
        case "grab": {
          const gd = grabWorld ?? [0, 0, 0];
          pos[i * 3] = pos[i * 3]! + (gd[0] / sx) * w;
          pos[i * 3 + 1] = pos[i * 3 + 1]! + (gd[1] / sy) * w;
          pos[i * 3 + 2] = pos[i * 3 + 2]! + (gd[2] / sz) * w;
          break;
        }
        case "pinch": {
          const blend = clamp3D(amt * 0.5, -0.8, 0.8);
          pos[i * 3] = pos[i * 3]! + (cx - vx) * blend;
          pos[i * 3 + 1] = pos[i * 3 + 1]! + (cy - vy) * blend;
          pos[i * 3 + 2] = pos[i * 3 + 2]! + (cz - vz) * blend;
          break;
        }
        case "crease": {
          const sharpW = Math.pow(1 - dist / localRad, 4);
          const disp = -sharpW * stroke.strength * localRad * 0.4;
          const pinch = sharpW * Math.abs(stroke.strength) * 0.25;
          pos[i * 3] = pos[i * 3]! + nLocal[0] * disp + (cx - vx) * pinch;
          pos[i * 3 + 1] = pos[i * 3 + 1]! + nLocal[1] * disp + (cy - vy) * pinch;
          pos[i * 3 + 2] = pos[i * 3 + 2]! + nLocal[2] * disp + (cz - vz) * pinch;
          break;
        }
      }
    }
  };

  applyDab(stroke.center, stroke.normal, stroke.grabDelta);
  if (stroke.symmetryX && Math.abs(stroke.center[0]) > 1e-4) {
    applyDab(
      [-stroke.center[0], stroke.center[1], stroke.center[2]],
      [-stroke.normal[0], stroke.normal[1], stroke.normal[2]],
      stroke.grabDelta ? [-stroke.grabDelta[0], stroke.grabDelta[1], stroke.grabDelta[2]] : undefined,
    );
  }

  return {
    ...mesh,
    positions: pos,
    normals: computeMeshNormals3D(pos, mesh.indices, mesh.flatShading),
  };
}

// ---------- UV Unwrapping & Procedural Textures ----------

export function unwrapMeshUV3D(
  mesh: MeshObject3D,
  mode: "box" | "spherical" | "cylindrical" | "planar",
): MeshObject3D {
  const vCount = mesh.positions.length / 3;
  const uvs = new Float32Array(vCount * 2);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vCount; i++) {
    const x = mesh.positions[i * 3]!, y = mesh.positions[i * 3 + 1]!, z = mesh.positions[i * 3 + 2]!;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;
  const sx = Math.max(1e-4, maxX - minX);
  const sy = Math.max(1e-4, maxY - minY);
  const sz = Math.max(1e-4, maxZ - minZ);

  for (let i = 0; i < vCount; i++) {
    const x = mesh.positions[i * 3]!;
    const y = mesh.positions[i * 3 + 1]!;
    const z = mesh.positions[i * 3 + 2]!;
    const nx = Math.abs(mesh.normals[i * 3] ?? 0);
    const ny = Math.abs(mesh.normals[i * 3 + 1] ?? 1);
    const nz = Math.abs(mesh.normals[i * 3 + 2] ?? 0);

    if (mode === "planar") {
      uvs[i * 2] = (x - minX) / sx;
      uvs[i * 2 + 1] = 1 - (y - minY) / sy;
    } else if (mode === "cylindrical") {
      uvs[i * 2] = 0.5 + Math.atan2(z - cz, x - cx) / (2 * Math.PI);
      uvs[i * 2 + 1] = 1 - (y - minY) / sy;
    } else if (mode === "spherical") {
      const dir = vec3Normalize([x - cx, y - cy, z - cz]);
      uvs[i * 2] = 0.5 + Math.atan2(dir[2], dir[0]) / (2 * Math.PI);
      uvs[i * 2 + 1] = 0.5 - Math.asin(clamp3D(dir[1], -1, 1)) / Math.PI;
    } else {
      // Triplanar box UV projection
      if (nx >= ny && nx >= nz) {
        uvs[i * 2] = (z - minZ) / sz;
        uvs[i * 2 + 1] = 1 - (y - minY) / sy;
      } else if (ny >= nx && ny >= nz) {
        uvs[i * 2] = (x - minX) / sx;
        uvs[i * 2 + 1] = (z - minZ) / sz;
      } else {
        uvs[i * 2] = (x - minX) / sx;
        uvs[i * 2 + 1] = 1 - (y - minY) / sy;
      }
    }
  }
  return { ...mesh, uvs };
}

function hash2D(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function valueNoise2D(x: number, y: number): number {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2D(ix, iy);
  const b = hash2D(ix + 1, iy);
  const c = hash2D(ix, iy + 1);
  const d = hash2D(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

export function generateProceduralTexture3D(
  pattern: ProceduralTexturePattern3D,
  size = 128,
  colorA: Vec4_3D = [0.82, 0.84, 0.88, 1],
  colorB: Vec4_3D = [0.24, 0.26, 0.32, 1],
): Image {
  const s = clamp3D(Math.round(size), 16, 512);
  const data = new Uint8ClampedArray(s * s * 4);
  for (let y = 0; y < s; y++) {
    const v = y / s;
    for (let x = 0; x < s; x++) {
      const u = x / s;
      let t = 0.5;
      switch (pattern) {
        case "none":
          t = 1;
          break;
        case "checker":
          t = ((Math.floor(u * 8) + Math.floor(v * 8)) & 1) === 0 ? 1 : 0;
          break;
        case "grid-uv": {
          const gx = (u * 8) % 1;
          const gy = (v * 8) % 1;
          t = gx < 0.08 || gy < 0.08 ? 0 : 0.85 + 0.15 * (((Math.floor(u * 8) + Math.floor(v * 8)) & 1));
          break;
        }
        case "noise-stone": {
          const fbm = valueNoise2D(u * 8, v * 8) * 0.55 + valueNoise2D(u * 20, v * 20) * 0.3 + valueNoise2D(u * 44, v * 44) * 0.15;
          t = clamp3D(fbm, 0, 1);
          break;
        }
        case "wood-grain": {
          const n = valueNoise2D(u * 4, v * 12);
          const rings = Math.sin((u * 10 + n * 2.2) * Math.PI * 2) * 0.5 + 0.5;
          t = Math.pow(rings, 0.65);
          break;
        }
        case "brushed-metal": {
          const streak = valueNoise2D(u * 80, v * 3) * 0.7 + valueNoise2D(u * 140, v * 6) * 0.3;
          t = 0.45 + streak * 0.55;
          break;
        }
        case "scales": {
          const row = Math.floor(v * 10);
          const su = ((u * 10 + (row & 1 ? 0.5 : 0)) % 1) - 0.5;
          const sv = (v * 10) % 1;
          const d = Math.hypot(su, sv * 0.85);
          t = d < 0.48 ? clamp3D(1 - d * 1.4, 0.15, 1) : 0.05;
          break;
        }
        case "neon-circuit": {
          const cellX = Math.floor(u * 8), cellY = Math.floor(v * 8);
          const lu = (u * 8) % 1, lv = (v * 8) % 1;
          const h = hash2D(cellX, cellY);
          const line = h > 0.5 ? Math.abs(lu - 0.5) < 0.07 : Math.abs(lv - 0.5) < 0.07;
          const node = Math.hypot(lu - 0.5, lv - 0.5) < 0.16 && h > 0.68;
          t = line || node ? 1 : 0.08;
          break;
        }
      }
      const o = (y * s + x) * 4;
      data[o] = Math.round((colorB[0] + (colorA[0] - colorB[0]) * t) * 255);
      data[o + 1] = Math.round((colorB[1] + (colorA[1] - colorB[1]) * t) * 255);
      data[o + 2] = Math.round((colorB[2] + (colorA[2] - colorB[2]) * t) * 255);
      data[o + 3] = Math.round((colorB[3] + (colorA[3] - colorB[3]) * t) * 255);
    }
  }
  return { width: s, height: s, data };
}
