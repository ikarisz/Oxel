import { decodePng, fromBase64, type Image } from "@oxel/core";
import { computeSceneBounds, computeVertexNormals, quatIdentity } from "./math";
import type {
  AnimChannel3D,
  AnimationClip3D,
  AnimInterpolation3D,
  AnimPath3D,
  Material3D,
  Mat4,
  Mesh3D,
  Node3D,
  Quat,
  Scene3D,
  Vec3,
  Vec4,
} from "./types";

// ---------- Deterministic fallback colors for untextured OBJ materials ----------

const DEFAULT_MAT_COLORS: Vec4[] = [
  [0.72, 0.76, 0.82, 1],
  [0.78, 0.45, 0.36, 1],
  [0.36, 0.56, 0.78, 1],
  [0.52, 0.72, 0.44, 1],
  [0.84, 0.7, 0.36, 1],
  [0.64, 0.48, 0.74, 1],
  [0.44, 0.72, 0.72, 1],
  [0.76, 0.62, 0.5, 1],
];

function defaultMaterial(name: string, index: number): Material3D {
  const c = DEFAULT_MAT_COLORS[index % DEFAULT_MAT_COLORS.length]!;
  return {
    name,
    baseColor: [c[0], c[1], c[2], c[3]],
    metallic: 0.1,
    roughness: 0.7,
    emissive: [0, 0, 0],
  };
}

// ---------- MTL Parser (optional companion for OBJ) ----------

export function parseMtl(text: string): Map<string, Material3D> {
  const map = new Map<string, Material3D>();
  let cur: Material3D | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    const kw = parts[0]!;
    if (kw === "newmtl" && parts[1]) {
      const name = parts.slice(1).join(" ");
      cur = {
        name,
        baseColor: [0.75, 0.75, 0.78, 1],
        metallic: 0.1,
        roughness: 0.7,
        emissive: [0, 0, 0],
      };
      map.set(name, cur);
    } else if (cur && kw === "Kd" && parts.length >= 4) {
      cur.baseColor[0] = Number(parts[1]) || 0;
      cur.baseColor[1] = Number(parts[2]) || 0;
      cur.baseColor[2] = Number(parts[3]) || 0;
    } else if (cur && kw === "Ke" && parts.length >= 4) {
      cur.emissive = [Number(parts[1]) || 0, Number(parts[2]) || 0, Number(parts[3]) || 0];
    } else if (cur && kw === "d" && parts[1]) {
      cur.baseColor[3] = Math.max(0, Math.min(1, Number(parts[1]) || 1));
    }
  }
  return map;
}

// ---------- Wavefront OBJ Parser ----------

interface ObjGroupBucket {
  objectName: string;
  materialIndex: number;
  positions: number[];
  normals: number[];
  uvs: number[];
  colors: number[];
  hasNormals: boolean;
  hasUvs: boolean;
  hasColors: boolean;
  indices: number[];
}

export function parseObj(text: string, name = "Model.obj", mtlText?: string): Scene3D {
  const mtlMap = mtlText ? parseMtl(mtlText) : new Map<string, Material3D>();
  const posList: number[] = [];
  const colList: number[] = [];
  let hasVertexColors = false;
  const normList: number[] = [];
  const uvList: number[] = [];

  const materials: Material3D[] = [defaultMaterial("default", 0)];
  const matIndexByName = new Map<string, number>([["default", 0]]);

  const getMaterialIndex = (matName: string): number => {
    const existing = matIndexByName.get(matName);
    if (existing !== undefined) return existing;
    const fromMtl = mtlMap.get(matName);
    const idx = materials.length;
    materials.push(fromMtl ? { ...fromMtl } : defaultMaterial(matName, idx));
    matIndexByName.set(matName, idx);
    return idx;
  };

  let curObj = "default";
  let curMat = 0;
  const buckets = new Map<string, ObjGroupBucket>();

  const getBucket = (): ObjGroupBucket => {
    const key = `${curObj}::${curMat}`;
    let b = buckets.get(key);
    if (!b) {
      b = {
        objectName: curObj,
        materialIndex: curMat,
        positions: [],
        normals: [],
        uvs: [],
        colors: [],
        hasNormals: false,
        hasUvs: false,
        hasColors: false,
        indices: [],
      };
      buckets.set(key, b);
    }
    return b;
  };

  const resolveIdx = (raw: string | undefined, count: number): number => {
    if (!raw) return -1;
    const n = parseInt(raw, 10);
    if (!Number.isFinite(n) || n === 0) return -1;
    return n > 0 ? n - 1 : count + n;
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    const kw = parts[0]!;

    if (kw === "v" && parts.length >= 4) {
      posList.push(Number(parts[1]) || 0, Number(parts[2]) || 0, Number(parts[3]) || 0);
      if (parts.length >= 7) {
        hasVertexColors = true;
        colList.push(Number(parts[4]) || 1, Number(parts[5]) || 1, Number(parts[6]) || 1, 1);
      } else {
        colList.push(1, 1, 1, 1);
      }
    } else if (kw === "vn" && parts.length >= 4) {
      normList.push(Number(parts[1]) || 0, Number(parts[2]) || 0, Number(parts[3]) || 0);
    } else if (kw === "vt" && parts.length >= 3) {
      uvList.push(Number(parts[1]) || 0, Number(parts[2]) || 0);
    } else if ((kw === "o" || kw === "g") && parts[1]) {
      curObj = parts.slice(1).join(" ");
    } else if (kw === "usemtl" && parts[1]) {
      curMat = getMaterialIndex(parts.slice(1).join(" "));
    } else if (kw === "f" && parts.length >= 4) {
      const b = getBucket();
      const vCount = posList.length / 3;
      const vtCount = uvList.length / 2;
      const vnCount = normList.length / 3;

      const faceVerts: number[] = [];
      for (let i = 1; i < parts.length; i++) {
        const segs = parts[i]!.split("/");
        const vi = resolveIdx(segs[0], vCount);
        const ti = resolveIdx(segs[1], vtCount);
        const ni = resolveIdx(segs[2], vnCount);
        if (vi < 0 || vi >= vCount) continue;

        const outIdx = b.positions.length / 3;
        b.positions.push(posList[vi * 3]!, posList[vi * 3 + 1]!, posList[vi * 3 + 2]!);

        if (ni >= 0 && ni < vnCount) {
          b.hasNormals = true;
          b.normals.push(normList[ni * 3]!, normList[ni * 3 + 1]!, normList[ni * 3 + 2]!);
        } else {
          b.normals.push(0, 0, 0);
        }

        if (ti >= 0 && ti < vtCount) {
          b.hasUvs = true;
          b.uvs.push(uvList[ti * 2]!, 1 - uvList[ti * 2 + 1]!);
        } else {
          b.uvs.push(0, 0);
        }

        if (hasVertexColors) {
          if (!b.hasColors) {
            b.hasColors = true;
            // Backfill earlier vertices in this bucket so colors stays aligned with positions
            const existingVerts = b.positions.length / 3 - 1;
            for (let k = 0; k < existingVerts; k++) b.colors.push(1, 1, 1, 1);
          }
          b.colors.push(colList[vi * 4]!, colList[vi * 4 + 1]!, colList[vi * 4 + 2]!, colList[vi * 4 + 3]!);
        } else if (b.hasColors) {
          b.colors.push(1, 1, 1, 1);
        }

        faceVerts.push(outIdx);
      }

      // Fan triangulate convex polygons (triangles, quads, n-gons)
      for (let i = 1; i + 1 < faceVerts.length; i++) {
        b.indices.push(faceVerts[0]!, faceVerts[i]!, faceVerts[i + 1]!);
      }
    }
  }

  const meshes: Mesh3D[] = [];
  const objMeshes = new Map<string, number[]>();

  for (const b of buckets.values()) {
    if (b.indices.length < 3) continue;
    const positions = new Float32Array(b.positions);
    const indices = new Uint32Array(b.indices);
    const normals = b.hasNormals ? new Float32Array(b.normals) : computeVertexNormals(positions, indices);
    const mesh: Mesh3D = {
      name: b.objectName,
      positions,
      normals,
      indices,
      materialIndex: b.materialIndex,
      ...(b.hasUvs ? { uvs: new Float32Array(b.uvs) } : {}),
      ...(b.hasColors ? { colors: new Float32Array(b.colors) } : {}),
    };
    const mIdx = meshes.length;
    meshes.push(mesh);
    const list = objMeshes.get(b.objectName) ?? [];
    list.push(mIdx);
    objMeshes.set(b.objectName, list);
  }

  if (meshes.length === 0) {
    throw new Error(`OBJ "${name}" contains no valid triangles.`);
  }

  const nodes: Node3D[] = [];
  const rootNodes: number[] = [];
  let nodeCounter = 0;
  for (const [objName, meshIndices] of objMeshes.entries()) {
    const idx = nodeCounter++;
    nodes.push({
      id: `obj_${idx}`,
      name: objName,
      meshIndices,
      children: [],
      translation: [0, 0, 0],
      rotation: quatIdentity(),
      scale: [1, 1, 1],
    });
    rootNodes.push(idx);
  }

  return {
    name: name.replace(/\.obj$/i, ""),
    source: name,
    meshes,
    materials,
    nodes,
    rootNodes,
    animations: [],
    bounds: computeSceneBounds(nodes, rootNodes, meshes),
  };
}

// ---------- glTF 2.0 / GLB Binary Parser ----------

interface GltfBuffer {
  uri?: string;
  byteLength: number;
}

interface GltfBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  normalized?: boolean;
  count: number;
  type: "SCALAR" | "VEC2" | "VEC3" | "VEC4" | "MAT2" | "MAT3" | "MAT4";
}

interface GltfPrimitive {
  attributes: Record<string, number>;
  indices?: number;
  material?: number;
  mode?: number;
}

interface GltfMesh {
  name?: string;
  primitives: GltfPrimitive[];
}

interface GltfMaterial {
  name?: string;
  pbrMetallicRoughness?: {
    baseColorFactor?: number[];
    baseColorTexture?: { index: number };
    metallicFactor?: number;
    roughnessFactor?: number;
  };
  emissiveFactor?: number[];
  doubleSided?: boolean;
}

interface GltfTexture {
  source?: number;
}

interface GltfImage {
  uri?: string;
  mimeType?: string;
  bufferView?: number;
}

interface GltfNode {
  name?: string;
  mesh?: number;
  children?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  matrix?: number[];
}

interface GltfAnimation {
  name?: string;
  channels: {
    sampler: number;
    target: { node?: number; path: string };
  }[];
  samplers: {
    input: number;
    interpolation?: string;
    output: number;
  }[];
}

interface GltfRoot {
  asset?: { version?: string };
  scene?: number;
  scenes?: { nodes?: number[] }[];
  buffers?: GltfBuffer[];
  bufferViews?: GltfBufferView[];
  accessors?: GltfAccessor[];
  meshes?: GltfMesh[];
  materials?: GltfMaterial[];
  textures?: GltfTexture[];
  images?: GltfImage[];
  nodes?: GltfNode[];
  animations?: GltfAnimation[];
}

const TYPE_COMPONENTS: Record<GltfAccessor["type"], number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
};

const COMP_BYTES: Record<number, number> = {
  5120: 1, // BYTE
  5121: 1, // UNSIGNED_BYTE
  5122: 2, // SHORT
  5123: 2, // UNSIGNED_SHORT
  5125: 4, // UNSIGNED_INT
  5126: 4, // FLOAT
};

function readComponent(dv: DataView, byteOffset: number, componentType: number, normalized: boolean): number {
  switch (componentType) {
    case 5120: {
      const v = dv.getInt8(byteOffset);
      return normalized ? Math.max(v / 127, -1) : v;
    }
    case 5121: {
      const v = dv.getUint8(byteOffset);
      return normalized ? v / 255 : v;
    }
    case 5122: {
      const v = dv.getInt16(byteOffset, true);
      return normalized ? Math.max(v / 32767, -1) : v;
    }
    case 5123: {
      const v = dv.getUint16(byteOffset, true);
      return normalized ? v / 65535 : v;
    }
    case 5125:
      return dv.getUint32(byteOffset, true);
    case 5126:
      return dv.getFloat32(byteOffset, true);
    default:
      throw new Error(`Unsupported glTF componentType: ${componentType}`);
  }
}

function decodeDataUri(uri: string): Uint8Array | null {
  const idx = uri.indexOf(";base64,");
  if (idx < 0) return null;
  return fromBase64(uri.slice(idx + 8));
}

function readAccessorFloat(
  gltf: GltfRoot,
  buffers: Uint8Array[],
  accessorIdx: number,
): Float32Array {
  const acc = gltf.accessors?.[accessorIdx];
  if (!acc) throw new Error(`Missing glTF accessor ${accessorIdx}`);
  const numComp = TYPE_COMPONENTS[acc.type];
  const compSize = COMP_BYTES[acc.componentType];
  if (!numComp || !compSize) throw new Error(`Invalid glTF accessor ${accessorIdx}`);
  const out = new Float32Array(acc.count * numComp);
  if (acc.bufferView === undefined) return out; // Spec: zero-initialized
  const bv = gltf.bufferViews?.[acc.bufferView];
  if (!bv) throw new Error(`Missing glTF bufferView ${acc.bufferView}`);
  const buf = buffers[bv.buffer];
  if (!buf) throw new Error(`Missing glTF buffer ${bv.buffer}`);

  const baseOffset = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const stride = bv.byteStride ?? numComp * compSize;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const norm = Boolean(acc.normalized);

  for (let i = 0; i < acc.count; i++) {
    const elemOff = baseOffset + i * stride;
    for (let c = 0; c < numComp; c++) {
      out[i * numComp + c] = readComponent(dv, elemOff + c * compSize, acc.componentType, norm);
    }
  }
  return out;
}

function readAccessorIndices(
  gltf: GltfRoot,
  buffers: Uint8Array[],
  accessorIdx: number,
): Uint32Array {
  const acc = gltf.accessors?.[accessorIdx];
  if (!acc) throw new Error(`Missing glTF index accessor ${accessorIdx}`);
  const compSize = COMP_BYTES[acc.componentType];
  if (!compSize) throw new Error(`Invalid glTF index componentType ${acc.componentType}`);
  const out = new Uint32Array(acc.count);
  if (acc.bufferView === undefined) return out;
  const bv = gltf.bufferViews?.[acc.bufferView];
  if (!bv) throw new Error(`Missing glTF bufferView ${acc.bufferView}`);
  const buf = buffers[bv.buffer];
  if (!buf) throw new Error(`Missing glTF buffer ${bv.buffer}`);

  const baseOffset = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const stride = bv.byteStride ?? compSize;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  for (let i = 0; i < acc.count; i++) {
    out[i] = readComponent(dv, baseOffset + i * stride, acc.componentType, false) >>> 0;
  }
  return out;
}

function decodeEmbeddedImage(
  gltf: GltfRoot,
  buffers: Uint8Array[],
  imageIdx: number,
): Image | undefined {
  const img = gltf.images?.[imageIdx];
  if (!img) return undefined;
  let bytes: Uint8Array | null = null;
  if (img.bufferView !== undefined) {
    const bv = gltf.bufferViews?.[img.bufferView];
    if (bv) {
      const buf = buffers[bv.buffer];
      if (buf) {
        const start = bv.byteOffset ?? 0;
        bytes = buf.subarray(start, start + bv.byteLength);
      }
    }
  } else if (img.uri) {
    bytes = decodeDataUri(img.uri);
  }
  if (!bytes || bytes.length < 8) return undefined;
  // Check PNG signature (137 80 78 71)
  if (bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71) {
    try {
      return decodePng(bytes);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function expandTopology(raw: Uint32Array, mode: number): Uint32Array {
  if (mode === 4) return raw; // TRIANGLES
  if (mode === 5) {
    // TRIANGLE_STRIP
    if (raw.length < 3) return new Uint32Array(0);
    const out = new Uint32Array((raw.length - 2) * 3);
    for (let i = 0; i < raw.length - 2; i++) {
      if ((i & 1) === 0) {
        out[i * 3] = raw[i]!;
        out[i * 3 + 1] = raw[i + 1]!;
        out[i * 3 + 2] = raw[i + 2]!;
      } else {
        out[i * 3] = raw[i + 1]!;
        out[i * 3 + 1] = raw[i]!;
        out[i * 3 + 2] = raw[i + 2]!;
      }
    }
    return out;
  }
  if (mode === 6) {
    // TRIANGLE_FAN
    if (raw.length < 3) return new Uint32Array(0);
    const out = new Uint32Array((raw.length - 2) * 3);
    for (let i = 0; i < raw.length - 2; i++) {
      out[i * 3] = raw[0]!;
      out[i * 3 + 1] = raw[i + 1]!;
      out[i * 3 + 2] = raw[i + 2]!;
    }
    return out;
  }
  return new Uint32Array(0);
}

export function parseGltfJson(
  gltf: GltfRoot,
  binBuffers: Uint8Array[] = [],
  name = "Model.gltf",
): Scene3D {
  const buffers: Uint8Array[] = [];
  const gltfBuffers = gltf.buffers ?? [];
  for (let i = 0; i < gltfBuffers.length; i++) {
    const b = gltfBuffers[i]!;
    if (binBuffers[i]) {
      buffers.push(binBuffers[i]!);
    } else if (b.uri) {
      const decoded = decodeDataUri(b.uri);
      if (!decoded) {
        throw new Error(`External glTF buffer URI "${b.uri}" is not embedded; use .glb or embedded .gltf.`);
      }
      buffers.push(decoded);
    } else {
      buffers.push(new Uint8Array(b.byteLength));
    }
  }

  // Decode materials + optional embedded PNG textures
  const decodedImages = new Map<number, Image | undefined>();
  const materials: Material3D[] = (gltf.materials ?? []).map((m, i) => {
    const pbr = m.pbrMetallicRoughness;
    const bc = pbr?.baseColorFactor ?? [1, 1, 1, 1];
    const em = m.emissiveFactor ?? [0, 0, 0];
    let texture: Image | undefined;
    const texIdx = pbr?.baseColorTexture?.index;
    if (texIdx !== undefined) {
      const imgIdx = gltf.textures?.[texIdx]?.source;
      if (imgIdx !== undefined) {
        if (!decodedImages.has(imgIdx)) {
          decodedImages.set(imgIdx, decodeEmbeddedImage(gltf, buffers, imgIdx));
        }
        texture = decodedImages.get(imgIdx);
      }
    }
    return {
      name: m.name ?? `material_${i}`,
      baseColor: [bc[0] ?? 1, bc[1] ?? 1, bc[2] ?? 1, bc[3] ?? 1],
      metallic: pbr?.metallicFactor ?? 0,
      roughness: pbr?.roughnessFactor ?? 1,
      emissive: [em[0] ?? 0, em[1] ?? 0, em[2] ?? 0],
      ...(texture ? { texture } : {}),
      ...(m.doubleSided ? { doubleSided: true } : {}),
    };
  });
  if (materials.length === 0) {
    materials.push(defaultMaterial("default", 0));
  }

  // Decode meshes (a glTF mesh can contain multiple primitives -> flattened into Scene3D.meshes)
  const meshes: Mesh3D[] = [];
  const gltfMeshToIndices: number[][] = [];
  for (let mi = 0; mi < (gltf.meshes ?? []).length; mi++) {
    const gm = gltf.meshes![mi]!;
    const mapped: number[] = [];
    for (let pi = 0; pi < gm.primitives.length; pi++) {
      const prim = gm.primitives[pi]!;
      const mode = prim.mode ?? 4;
      if (mode !== 4 && mode !== 5 && mode !== 6) continue;
      const posAcc = prim.attributes.POSITION;
      if (posAcc === undefined) continue;

      const positions = readAccessorFloat(gltf, buffers, posAcc);
      const vertCount = positions.length / 3;
      const rawIndices =
        prim.indices !== undefined
          ? readAccessorIndices(gltf, buffers, prim.indices)
          : Uint32Array.from({ length: vertCount }, (_, k) => k);
      const indices = expandTopology(rawIndices, mode);
      if (indices.length < 3) continue;

      const normals =
        prim.attributes.NORMAL !== undefined
          ? readAccessorFloat(gltf, buffers, prim.attributes.NORMAL)
          : computeVertexNormals(positions, indices);

      const uvs =
        prim.attributes.TEXCOORD_0 !== undefined
          ? readAccessorFloat(gltf, buffers, prim.attributes.TEXCOORD_0)
          : undefined;

      let colors: Float32Array | undefined;
      if (prim.attributes.COLOR_0 !== undefined) {
        const rawCol = readAccessorFloat(gltf, buffers, prim.attributes.COLOR_0);
        const cAcc = gltf.accessors?.[prim.attributes.COLOR_0];
        if (cAcc?.type === "VEC3") {
          colors = new Float32Array(vertCount * 4);
          for (let v = 0; v < vertCount; v++) {
            colors[v * 4] = rawCol[v * 3]!;
            colors[v * 4 + 1] = rawCol[v * 3 + 1]!;
            colors[v * 4 + 2] = rawCol[v * 3 + 2]!;
            colors[v * 4 + 3] = 1;
          }
        } else {
          colors = rawCol;
        }
      }

      const materialIndex =
        prim.material !== undefined && prim.material < materials.length ? prim.material : 0;

      const idx = meshes.length;
      meshes.push({
        name: gm.name ? `${gm.name}_${pi}` : `mesh_${mi}_${pi}`,
        positions,
        normals,
        indices,
        materialIndex,
        ...(uvs ? { uvs } : {}),
        ...(colors ? { colors } : {}),
      });
      mapped.push(idx);
    }
    gltfMeshToIndices.push(mapped);
  }

  if (meshes.length === 0) {
    throw new Error(`glTF "${name}" contains no supported triangle meshes.`);
  }

  // Decode nodes
  const gltfNodes = gltf.nodes ?? [];
  const nodes: Node3D[] = gltfNodes.map((gn, idx) => {
    const t = gn.translation;
    const r = gn.rotation;
    const s = gn.scale;
    const node: Node3D = {
      id: `gltf_${idx}`,
      name: gn.name ?? `node_${idx}`,
      meshIndices: gn.mesh !== undefined ? [...(gltfMeshToIndices[gn.mesh] ?? [])] : [],
      children: gn.children ? [...gn.children] : [],
      translation: t ? [t[0] ?? 0, t[1] ?? 0, t[2] ?? 0] : [0, 0, 0],
      rotation: r ? [r[0] ?? 0, r[1] ?? 0, r[2] ?? 0, r[3] ?? 1] : quatIdentity(),
      scale: s ? [s[0] ?? 1, s[1] ?? 1, s[2] ?? 1] : [1, 1, 1],
    };
    if (gn.matrix && gn.matrix.length === 16) {
      node.matrix = new Float32Array(gn.matrix) as Mat4;
    }
    return node;
  });

  // Determine root nodes
  let rootNodes: number[] = [];
  const sceneIdx = gltf.scene ?? 0;
  const activeScene = gltf.scenes?.[sceneIdx];
  if (activeScene?.nodes && activeScene.nodes.length > 0) {
    rootNodes = [...activeScene.nodes];
  } else if (nodes.length > 0) {
    const childSet = new Set<number>();
    for (const n of nodes) for (const c of n.children) childSet.add(c);
    rootNodes = nodes.map((_, i) => i).filter((i) => !childSet.has(i));
  } else {
    // No nodes defined: wrap all meshes in one root node
    nodes.push({
      id: "gltf_root",
      name: "root",
      meshIndices: meshes.map((_, i) => i),
      children: [],
      translation: [0, 0, 0],
      rotation: quatIdentity(),
      scale: [1, 1, 1],
    });
    rootNodes = [0];
  }

  // Decode keyframe animations
  const animations: AnimationClip3D[] = [];
  for (let ai = 0; ai < (gltf.animations ?? []).length; ai++) {
    const ga = gltf.animations![ai]!;
    const channels: AnimChannel3D[] = [];
    let duration = 0;
    for (const ch of ga.channels) {
      const nodeIndex = ch.target.node;
      const path = ch.target.path;
      if (nodeIndex === undefined || nodeIndex < 0 || nodeIndex >= nodes.length) continue;
      if (path !== "translation" && path !== "rotation" && path !== "scale") continue;
      const sampler = ga.samplers[ch.sampler];
      if (!sampler) continue;
      const times = readAccessorFloat(gltf, buffers, sampler.input);
      const values = readAccessorFloat(gltf, buffers, sampler.output);
      if (times.length === 0) continue;
      const maxT = times[times.length - 1]!;
      if (maxT > duration) duration = maxT;
      const interp =
        sampler.interpolation === "STEP" || sampler.interpolation === "CUBICSPLINE"
          ? (sampler.interpolation as AnimInterpolation3D)
          : "LINEAR";
      channels.push({
        nodeIndex,
        path: path as AnimPath3D,
        times,
        values,
        interpolation: interp,
      });
    }
    if (channels.length > 0) {
      animations.push({
        name: ga.name ?? `clip_${ai}`,
        duration: Math.max(0.01, duration),
        channels,
      });
    }
  }

  return {
    name: name.replace(/\.(glb|gltf)$/i, ""),
    source: name,
    meshes,
    materials,
    nodes,
    rootNodes,
    animations,
    bounds: computeSceneBounds(nodes, rootNodes, meshes),
  };
}

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"

export function parseGlb(bytes: Uint8Array, name = "Model.glb"): Scene3D {
  if (bytes.byteLength < 20) throw new Error("Invalid GLB: file too small.");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = dv.getUint32(0, true);
  const version = dv.getUint32(4, true);
  const totalLen = dv.getUint32(8, true);
  if (magic !== GLB_MAGIC) throw new Error("Invalid GLB: missing glTF magic header.");
  if (version !== 2) throw new Error(`Unsupported GLB version ${version} (expected 2).`);
  if (totalLen > bytes.byteLength) throw new Error("Truncated GLB file.");

  let offset = 12;
  let gltfJson: GltfRoot | null = null;
  let binChunk: Uint8Array | null = null;

  while (offset + 8 <= totalLen) {
    const chunkLen = dv.getUint32(offset, true);
    const chunkType = dv.getUint32(offset + 4, true);
    offset += 8;
    if (offset + chunkLen > totalLen) throw new Error("Truncated GLB chunk.");
    const chunkBytes = bytes.subarray(offset, offset + chunkLen);
    if (chunkType === CHUNK_JSON) {
      const text = new TextDecoder("utf-8").decode(chunkBytes);
      gltfJson = JSON.parse(text) as GltfRoot;
    } else if (chunkType === CHUNK_BIN) {
      binChunk = chunkBytes;
    }
    offset += chunkLen;
  }

  if (!gltfJson) throw new Error("Invalid GLB: missing JSON chunk.");
  return parseGltfJson(gltfJson, binChunk ? [binChunk] : [], name);
}

/** Auto-detect and parse `.glb`, `.gltf`, or `.obj` from raw bytes. */
export function loadModelFromBytes(bytes: Uint8Array, filename: string): Scene3D {
  const lower = filename.toLowerCase();
  if (bytes.byteLength >= 4) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (dv.getUint32(0, true) === GLB_MAGIC || lower.endsWith(".glb")) {
      return parseGlb(bytes, filename);
    }
  }
  const text = new TextDecoder("utf-8").decode(bytes);
  return loadModelFromText(text, filename);
}

export function loadModelFromText(text: string, filename: string): Scene3D {
  const lower = filename.toLowerCase();
  const trimmed = text.trimStart();
  if (lower.endsWith(".gltf") || trimmed.startsWith("{")) {
    const json = JSON.parse(text) as GltfRoot;
    return parseGltfJson(json, [], filename);
  }
  if (lower.endsWith(".obj") || (!lower.includes(".") && /(?:^|\n)\s*(?:v|vn|vt|f|o|g|mtllib|usemtl)\s+/m.test(text))) {
    return parseObj(text, filename);
  }
  throw new Error(`Unsupported 3D model format for "${filename}". Supported formats: .glb, .gltf, .obj.`);
}

/** Count total triangles across all instanced nodes in a scene. */
export function countSceneTriangles(scene: Scene3D): number {
  let tris = 0;
  const visit = (idx: number) => {
    const node = scene.nodes[idx];
    if (!node) return;
    for (const mi of node.meshIndices) {
      const m = scene.meshes[mi];
      if (m) tris += Math.floor(m.indices.length / 3);
    }
    for (const c of node.children) visit(c);
  };
  for (const r of scene.rootNodes) visit(r);
  return tris;
}
