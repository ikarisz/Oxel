import { strFromU8, strToU8 } from "fflate";
import { fromBase64 } from "../codec/patch";
import { newId } from "../model/ids";
import type { Image } from "../render/composite";
import { decodePng, encodePng } from "../render/png";
import {
  computeMeshesBounds3D,
  computeMeshNormals3D,
  defaultTRS3D,
  mat4FromTRS3D,
  mat4Identity3D,
  mat4Invert3D,
  mat4Multiply3D,
  mat4TransformDir3D,
  mat4TransformPoint3D,
  quatIdentity3D,
  vec3Add,
  vec3Lerp,
} from "./math3d";
import { createDefaultMaterial3D, createEmptyProject3D, generateProceduralTexture3D } from "./modeling3d";
import type {
  AnimClip3D,
  Bone3D,
  BoneKeyframe3D,
  BoneTrack3D,
  MaterialShader3D,
  MeshObject3D,
  Project3D,
  Quat3D,
  Skeleton3D,
  Vec3_3D,
  Vec4_3D,
} from "./types3d";

function fitCameraToProject(proj: Project3D) {
  const b = computeMeshesBounds3D(proj.meshes);
  proj.camera.target = [...b.center];
  proj.camera.distance = Math.max(0.9, b.radius * 2.55);
  proj.camera.orthoScale = Math.max(0.3, Math.max(b.size[0], b.size[1], b.size[2]) * 0.68);
}

// ---------- 1. Wavefront OBJ + MTL Importer & Exporter ----------

function parseMtlSimple(mtlText: string): Map<string, { baseColor: Vec4_3D; emissive: Vec3_3D }> {
  const map = new Map<string, { baseColor: Vec4_3D; emissive: Vec3_3D }>();
  let cur: { baseColor: Vec4_3D; emissive: Vec3_3D } | null = null;
  for (const raw of mtlText.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    const kw = parts[0]!;
    if (kw === "newmtl" && parts[1]) {
      cur = { baseColor: [0.76, 0.78, 0.82, 1], emissive: [0, 0, 0] };
      map.set(parts.slice(1).join(" "), cur);
    } else if (cur && kw === "Kd" && parts.length >= 4) {
      cur.baseColor = [Number(parts[1]) || 0, Number(parts[2]) || 0, Number(parts[3]) || 0, cur.baseColor[3]];
    } else if (cur && kw === "Ke" && parts.length >= 4) {
      cur.emissive = [Number(parts[1]) || 0, Number(parts[2]) || 0, Number(parts[3]) || 0];
    } else if (cur && kw === "d" && parts[1]) {
      cur.baseColor[3] = Math.max(0, Math.min(1, Number(parts[1]) || 1));
    }
  }
  return map;
}

export function importObjToProject3D(objText: string, name = "Model", mtlText?: string): Project3D {
  const proj = createEmptyProject3D(name.replace(/\.obj$/i, ""));
  proj.materials = [];
  const mtlMap: Map<string, { baseColor: Vec4_3D; emissive: Vec3_3D }> = mtlText ? parseMtlSimple(mtlText) : new Map();
  const matIdByName = new Map<string, string>();

  const PALETTE_FALLBACK: Vec4_3D[] = [
    [0.74, 0.76, 0.82, 1],
    [0.82, 0.48, 0.36, 1],
    [0.38, 0.62, 0.82, 1],
    [0.52, 0.76, 0.46, 1],
    [0.86, 0.72, 0.38, 1],
  ];

  const ensureMat = (mName: string): string => {
    const hit = matIdByName.get(mName);
    if (hit) return hit;
    const mtl = mtlMap.get(mName);
    const col = mtl ? mtl.baseColor : PALETTE_FALLBACK[proj.materials.length % PALETTE_FALLBACK.length]!;
    const mat = createDefaultMaterial3D(mName, [...col]);
    if (mtl) mat.emissive = [...mtl.emissive];
    proj.materials.push(mat);
    matIdByName.set(mName, mat.id);
    return mat.id;
  };

  const vPos: number[] = [];
  const vNorm: number[] = [];
  const vUv: number[] = [];
  let curObj = "Mesh";
  let curMatId = ensureMat("Default");

  interface Bucket {
    name: string;
    matId: string;
    pos: number[];
    nrm: number[];
    uv: number[];
    hasNrm: boolean;
    idx: number[];
    vCache: Map<string, number>;
  }
  const buckets = new Map<string, Bucket>();
  const getBucket = (): Bucket => {
    const k = `${curObj}::${curMatId}`;
    let b = buckets.get(k);
    if (!b) {
      b = { name: curObj, matId: curMatId, pos: [], nrm: [], uv: [], hasNrm: false, idx: [], vCache: new Map() };
      buckets.set(k, b);
    }
    return b;
  };

  const resIdx = (tok: string | undefined, total: number): number => {
    if (!tok) return -1;
    const n = parseInt(tok, 10);
    if (!Number.isFinite(n) || n === 0) return -1;
    return n > 0 ? n - 1 : total + n;
  };

  for (const raw of objText.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    const kw = parts[0]!;
    if (kw === "v" && parts.length >= 4) {
      vPos.push(Number(parts[1]) || 0, Number(parts[2]) || 0, Number(parts[3]) || 0);
    } else if (kw === "vn" && parts.length >= 4) {
      vNorm.push(Number(parts[1]) || 0, Number(parts[2]) || 0, Number(parts[3]) || 0);
    } else if (kw === "vt" && parts.length >= 3) {
      vUv.push(Number(parts[1]) || 0, 1 - (Number(parts[2]) || 0));
    } else if ((kw === "o" || kw === "g") && parts[1]) {
      curObj = parts.slice(1).join(" ");
    } else if (kw === "usemtl" && parts[1]) {
      curMatId = ensureMat(parts.slice(1).join(" "));
    } else if (kw === "f" && parts.length >= 4) {
      const b = getBucket();
      const faceVerts: number[] = [];
      const pCount = vPos.length / 3;
      const tCount = vUv.length / 2;
      const nCount = vNorm.length / 3;

      for (let i = 1; i < parts.length; i++) {
        const tok = parts[i]!;
        let vi = b.vCache.get(tok);
        if (vi === undefined) {
          const segs = tok.split("/");
          const pi = resIdx(segs[0], pCount);
          if (pi < 0 || pi >= pCount) continue;
          const ti = resIdx(segs[1], tCount);
          const ni = resIdx(segs[2], nCount);
          vi = b.pos.length / 3;
          b.pos.push(vPos[pi * 3]!, vPos[pi * 3 + 1]!, vPos[pi * 3 + 2]!);
          if (ti >= 0 && ti < tCount) b.uv.push(vUv[ti * 2]!, vUv[ti * 2 + 1]!);
          else b.uv.push(0, 0);
          if (ni >= 0 && ni < nCount) {
            b.nrm.push(vNorm[ni * 3]!, vNorm[ni * 3 + 1]!, vNorm[ni * 3 + 2]!);
            b.hasNrm = true;
          } else {
            b.nrm.push(0, 1, 0);
          }
          b.vCache.set(tok, vi);
        }
        faceVerts.push(vi);
      }
      for (let i = 1; i + 1 < faceVerts.length; i++) {
        b.idx.push(faceVerts[0]!, faceVerts[i]!, faceVerts[i + 1]!);
      }
    }
  }

  for (const b of buckets.values()) {
    if (b.idx.length < 3) continue;
    const positions = new Float32Array(b.pos);
    const indices = new Uint32Array(b.idx);
    const normals = b.hasNrm ? new Float32Array(b.nrm) : computeMeshNormals3D(positions, indices, false);
    proj.meshes.push({
      id: newId("msh"),
      name: b.name,
      positions,
      normals,
      uvs: new Float32Array(b.uv),
      indices,
      materialId: b.matId,
      transform: defaultTRS3D(),
      visible: true,
      locked: false,
      flatShading: false,
    });
  }

  fitCameraToProject(proj);
  return proj;
}

export function exportObjFromProject3D(project: Project3D): { obj: string; mtl: string } {
  const objLines: string[] = [`# Oxel 3D Studio Export: ${project.name}`, `mtllib ${project.name.replace(/\s+/g, "_")}.mtl`];
  const mtlLines: string[] = [`# Oxel 3D Materials`];
  const matNameById = new Map<string, string>();

  project.materials.forEach((m, idx) => {
    const safe = (m.name || `Mat_${idx}`).replace(/[^a-zA-Z0-9_.-]/g, "_");
    matNameById.set(m.id, safe);
    mtlLines.push(
      `newmtl ${safe}`,
      `Kd ${m.baseColor[0].toFixed(4)} ${m.baseColor[1].toFixed(4)} ${m.baseColor[2].toFixed(4)}`,
      `Ke ${m.emissive[0].toFixed(4)} ${m.emissive[1].toFixed(4)} ${m.emissive[2].toFixed(4)}`,
      `d ${m.baseColor[3].toFixed(4)}`,
      "",
    );
  });

  let vOffset = 1;
  for (const mesh of project.meshes) {
    if (!mesh.visible) continue;
    objLines.push(`o ${mesh.name.replace(/\s+/g, "_")}`);
    const mName = matNameById.get(mesh.materialId);
    if (mName) objLines.push(`usemtl ${mName}`);
    const mat = mat4FromTRS3D(mesh.transform.translation, mesh.transform.rotation, mesh.transform.scale);
    const vc = mesh.positions.length / 3;
    for (let i = 0; i < vc; i++) {
      const wp = mat4TransformPoint3D(mat, [mesh.positions[i * 3]!, mesh.positions[i * 3 + 1]!, mesh.positions[i * 3 + 2]!]);
      objLines.push(`v ${wp[0].toFixed(5)} ${wp[1].toFixed(5)} ${wp[2].toFixed(5)}`);
    }
    for (let i = 0; i < vc; i++) {
      objLines.push(`vt ${(mesh.uvs[i * 2] ?? 0).toFixed(5)} ${(1 - (mesh.uvs[i * 2 + 1] ?? 0)).toFixed(5)}`);
    }
    for (let i = 0; i < vc; i++) {
      const wn = mat4TransformDir3D(mat, [mesh.normals[i * 3] ?? 0, mesh.normals[i * 3 + 1] ?? 1, mesh.normals[i * 3 + 2] ?? 0]);
      objLines.push(`vn ${wn[0].toFixed(5)} ${wn[1].toFixed(5)} ${wn[2].toFixed(5)}`);
    }
    for (let f = 0; f + 2 < mesh.indices.length; f += 3) {
      const a = mesh.indices[f]! + vOffset;
      const b = mesh.indices[f + 1]! + vOffset;
      const c = mesh.indices[f + 2]! + vOffset;
      objLines.push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c}`);
    }
    vOffset += vc;
  }

  return { obj: objLines.join("\n"), mtl: mtlLines.join("\n") };
}

// ---------- 2. glTF 2.0 / Binary .GLB Importer (with Skins, Weights, PNG Textures & Animations) ----------

interface GltfRoot {
  buffers?: Array<{ uri?: string; byteLength: number }>;
  bufferViews?: Array<{ buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }>;
  accessors?: Array<{
    bufferView?: number;
    byteOffset?: number;
    componentType: number;
    normalized?: boolean;
    count: number;
    type: string;
  }>;
  images?: Array<{ uri?: string; mimeType?: string; bufferView?: number }>;
  textures?: Array<{ source?: number }>;
  materials?: Array<{
    name?: string;
    doubleSided?: boolean;
    emissiveFactor?: number[];
    pbrMetallicRoughness?: {
      baseColorFactor?: number[];
      baseColorTexture?: { index: number };
      metallicFactor?: number;
      roughnessFactor?: number;
    };
  }>;
  meshes?: Array<{
    name?: string;
    primitives: Array<{
      attributes: Record<string, number>;
      indices?: number;
      material?: number;
      mode?: number;
    }>;
  }>;
  nodes?: Array<{
    name?: string;
    mesh?: number;
    skin?: number;
    children?: number[];
    translation?: number[];
    rotation?: number[];
    scale?: number[];
    matrix?: number[];
  }>;
  skins?: Array<{
    name?: string;
    inverseBindMatrices?: number;
    joints: number[];
  }>;
  animations?: Array<{
    name?: string;
    samplers: Array<{ input: number; output: number; interpolation?: string }>;
    channels: Array<{ sampler: number; target: { node?: number; path: string } }>;
  }>;
  scenes?: Array<{ nodes?: number[] }>;
  scene?: number;
}

const TYPE_COMPONENTS: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT4: 16,
};

function compBytes(ct: number): number {
  if (ct === 5120 || ct === 5121) return 1;
  if (ct === 5122 || ct === 5123) return 2;
  return 4;
}

function readGltfFloatAccessor(gltf: GltfRoot, bins: Uint8Array[], accIdx: number | undefined): Float32Array | null {
  if (accIdx === undefined) return null;
  const acc = gltf.accessors?.[accIdx];
  if (!acc) return null;
  const numComp = TYPE_COMPONENTS[acc.type] ?? 1;
  const out = new Float32Array(acc.count * numComp);
  if (acc.bufferView === undefined) return out;
  const bv = gltf.bufferViews?.[acc.bufferView];
  if (!bv) return null;
  const bin = bins[bv.buffer ?? 0];
  if (!bin) return null;

  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const cSize = compBytes(acc.componentType);
  const stride = bv.byteStride && bv.byteStride > 0 ? bv.byteStride : numComp * cSize;
  const baseOff = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);

  for (let i = 0; i < acc.count; i++) {
    const elemOff = baseOff + i * stride;
    for (let c = 0; c < numComp; c++) {
      const p = elemOff + c * cSize;
      if (p + cSize > bin.byteLength) continue;
      let v = 0;
      if (acc.componentType === 5126) v = dv.getFloat32(p, true);
      else if (acc.componentType === 5121) v = acc.normalized ? dv.getUint8(p) / 255 : dv.getUint8(p);
      else if (acc.componentType === 5120) v = acc.normalized ? Math.max(-1, dv.getInt8(p) / 127) : dv.getInt8(p);
      else if (acc.componentType === 5123) v = acc.normalized ? dv.getUint16(p, true) / 65535 : dv.getUint16(p, true);
      else if (acc.componentType === 5122) v = acc.normalized ? Math.max(-1, dv.getInt16(p, true) / 32767) : dv.getInt16(p, true);
      else if (acc.componentType === 5125) v = dv.getUint32(p, true);
      out[i * numComp + c] = v;
    }
  }
  return out;
}

function readGltfUintAccessor(gltf: GltfRoot, bins: Uint8Array[], accIdx: number | undefined): Uint32Array | null {
  const f = readGltfFloatAccessor(gltf, bins, accIdx);
  if (!f) return null;
  const out = new Uint32Array(f.length);
  for (let i = 0; i < f.length; i++) out[i] = Math.max(0, Math.round(f[i]!));
  return out;
}

export function importGlbToProject3D(bytes: Uint8Array, name = "Model.glb"): Project3D {
  let gltf: GltfRoot;
  const bins: Uint8Array[] = [];

  const isGlb =
    bytes.byteLength >= 20 &&
    bytes[0] === 0x67 &&
    bytes[1] === 0x6c &&
    bytes[2] === 0x54 &&
    bytes[3] === 0x46;

  if (isGlb) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 12;
    let jsonStr = "";
    while (offset + 8 <= bytes.byteLength) {
      const cLen = dv.getUint32(offset, true);
      const cType = dv.getUint32(offset + 4, true);
      offset += 8;
      const slice = bytes.subarray(offset, Math.min(bytes.byteLength, offset + cLen));
      if (cType === 0x4e4f534a) {
        jsonStr = strFromU8(slice);
      } else if (cType === 0x004e4942) {
        bins.push(slice);
      }
      offset += cLen;
    }
    gltf = JSON.parse(jsonStr) as GltfRoot;
  } else {
    gltf = JSON.parse(strFromU8(bytes)) as GltfRoot;
  }

  for (let i = 0; i < (gltf.buffers?.length ?? 0); i++) {
    if (bins[i]) continue;
    const uri = gltf.buffers![i]?.uri;
    if (uri?.startsWith("data:")) {
      const comma = uri.indexOf(",");
      if (comma >= 0) bins[i] = fromBase64(uri.slice(comma + 1));
    }
  }

  const proj = createEmptyProject3D(name.replace(/\.(glb|gltf)$/i, ""));
  proj.materials = [];

  // Decode PNG images
  const decodedImages: Array<Image | undefined> = (gltf.images ?? []).map((img) => {
    try {
      let raw: Uint8Array | null = null;
      if (img.bufferView !== undefined) {
        const bv = gltf.bufferViews?.[img.bufferView];
        const bin = bv ? bins[bv.buffer ?? 0] : undefined;
        if (bv && bin) raw = bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength);
      } else if (img.uri?.startsWith("data:")) {
        const comma = img.uri.indexOf(",");
        if (comma >= 0) raw = fromBase64(img.uri.slice(comma + 1));
      }
      if (raw && raw.length > 8 && raw[0] === 0x89 && raw[1] === 0x50) {
        return decodePng(raw);
      }
    } catch {
      // Non-PNG (e.g. JPEG) skipped in pure core; Web UI can decode via ImageBitmap if needed
    }
    return undefined;
  });

  const gltfMats = gltf.materials ?? [];
  const matIds: string[] = [];
  if (gltfMats.length === 0) {
    const def = createDefaultMaterial3D("Default PBR");
    proj.materials.push(def);
    matIds.push(def.id);
  } else {
    gltfMats.forEach((gm, idx) => {
      const pbr = gm.pbrMetallicRoughness;
      const bc = pbr?.baseColorFactor;
      const baseColor: Vec4_3D = bc && bc.length >= 4 ? [bc[0]!, bc[1]!, bc[2]!, bc[3]!] : [0.8, 0.82, 0.85, 1];
      const m: MaterialShader3D = {
        ...createDefaultMaterial3D(gm.name ?? `Material_${idx}`, baseColor),
        metallic: pbr?.metallicFactor ?? 0.1,
        roughness: pbr?.roughnessFactor ?? 0.65,
        doubleSided: gm.doubleSided ?? false,
        emissive: gm.emissiveFactor && gm.emissiveFactor.length >= 3
          ? [gm.emissiveFactor[0]!, gm.emissiveFactor[1]!, gm.emissiveFactor[2]!]
          : [0, 0, 0],
      };
      const texIdx = pbr?.baseColorTexture?.index;
      const srcIdx = texIdx !== undefined ? gltf.textures?.[texIdx]?.source : undefined;
      if (srcIdx !== undefined && decodedImages[srcIdx]) {
        m.albedoTexture = decodedImages[srcIdx];
      }
      proj.materials.push(m);
      matIds.push(m.id);
    });
  }

  // Compute node local & world matrices
  const nodes = gltf.nodes ?? [];
  const parentNodeOf = new Map<number, number>();
  nodes.forEach((nd, ni) => {
    for (const c of nd.children ?? []) parentNodeOf.set(c, ni);
  });

  const localMatOf = (ni: number): Float32Array => {
    const nd = nodes[ni];
    if (!nd) return mat4Identity3D();
    if (nd.matrix && nd.matrix.length === 16) return new Float32Array(nd.matrix);
    const t: Vec3_3D = nd.translation && nd.translation.length >= 3 ? [nd.translation[0]!, nd.translation[1]!, nd.translation[2]!] : [0, 0, 0];
    const r: Quat3D = nd.rotation && nd.rotation.length >= 4 ? [nd.rotation[0]!, nd.rotation[1]!, nd.rotation[2]!, nd.rotation[3]!] : quatIdentity3D();
    const s: Vec3_3D = nd.scale && nd.scale.length >= 3 ? [nd.scale[0]!, nd.scale[1]!, nd.scale[2]!] : [1, 1, 1];
    return mat4FromTRS3D(t, r, s);
  };

  const worldMatCache = new Map<number, Float32Array>();
  const worldMatOf = (ni: number): Float32Array => {
    const hit = worldMatCache.get(ni);
    if (hit) return hit;
    const lm = localMatOf(ni);
    const p = parentNodeOf.get(ni);
    const wm = p !== undefined ? mat4Multiply3D(worldMatOf(p), lm) : lm;
    worldMatCache.set(ni, wm);
    return wm;
  };

  // Reconstruct Skeleton3D if glTF has a skin!
  const firstSkin = gltf.skins?.[0];
  const nodeIndexToBoneIndex = new Map<number, number>();
  const nodeIndexToBoneId = new Map<number, string>();

  if (firstSkin && firstSkin.joints.length > 0) {
    const ibmFlat = readGltfFloatAccessor(gltf, bins, firstSkin.inverseBindMatrices);
    const bones: Bone3D[] = [];
    firstSkin.joints.forEach((jointNodeIdx, bIdx) => {
      const id = newId("bon");
      nodeIndexToBoneIndex.set(jointNodeIdx, bIdx);
      nodeIndexToBoneId.set(jointNodeIdx, id);
    });

    firstSkin.joints.forEach((jointNodeIdx, bIdx) => {
      const nd = nodes[jointNodeIdx];
      const bId = nodeIndexToBoneId.get(jointNodeIdx)!;
      const pNode = parentNodeOf.get(jointNodeIdx);
      const parentBoneId = pNode !== undefined ? (nodeIndexToBoneId.get(pNode) ?? null) : null;
      const wm = worldMatOf(jointNodeIdx);
      const head: Vec3_3D = [wm[12]!, wm[13]!, wm[14]!];
      const firstChildJoint = (nd?.children ?? []).find((c) => nodeIndexToBoneId.has(c));
      const tail: Vec3_3D =
        firstChildJoint !== undefined
          ? [worldMatOf(firstChildJoint)[12]!, worldMatOf(firstChildJoint)[13]!, worldMatOf(firstChildJoint)[14]!]
          : vec3Add(head, [0, 0.12, 0]);

      const t: Vec3_3D = nd?.translation && nd.translation.length >= 3 ? [nd.translation[0]!, nd.translation[1]!, nd.translation[2]!] : [0, 0, 0];
      const r: Quat3D = nd?.rotation && nd.rotation.length >= 4 ? [nd.rotation[0]!, nd.rotation[1]!, nd.rotation[2]!, nd.rotation[3]!] : quatIdentity3D();
      const s: Vec3_3D = nd?.scale && nd.scale.length >= 3 ? [nd.scale[0]!, nd.scale[1]!, nd.scale[2]!] : [1, 1, 1];
      const ibm =
        ibmFlat && ibmFlat.length >= (bIdx + 1) * 16
          ? new Float32Array(ibmFlat.subarray(bIdx * 16, (bIdx + 1) * 16))
          : mat4Invert3D(wm);

      bones.push({
        id: bId,
        name: nd?.name ?? `Bone_${bIdx}`,
        parentId: parentBoneId,
        role: parentBoneId === null ? "root-pelvis" : "spine-chain",
        functionNote: "Imported glTF skin joint",
        head,
        tail,
        restLocal: { translation: t, rotation: r, scale: s },
        inverseBindMatrix: ibm,
        falloffRadius: 0.18,
        springiness: 0,
      });
    });

    proj.skeleton = {
      name: firstSkin.name ?? `${proj.name} Armature`,
      bones,
    };
  }

  // Extract meshes referenced by nodes (or all meshes if no nodes)
  const extractPrimitive = (
    prim: NonNullable<GltfRoot["meshes"]>[number]["primitives"][number],
    meshName: string,
    nodeWorld: Float32Array | null,
    isSkinnedNode: boolean,
  ) => {
    if (prim.mode !== undefined && prim.mode !== 4) return;
    const rawPos = readGltfFloatAccessor(gltf, bins, prim.attributes.POSITION);
    if (!rawPos || rawPos.length < 9) return;
    const vc = rawPos.length / 3;
    const rawNrm = readGltfFloatAccessor(gltf, bins, prim.attributes.NORMAL);
    const rawUv = readGltfFloatAccessor(gltf, bins, prim.attributes.TEXCOORD_0);
    const rawJoints = readGltfUintAccessor(gltf, bins, prim.attributes.JOINTS_0);
    const rawWeights = readGltfFloatAccessor(gltf, bins, prim.attributes.WEIGHTS_0);
    const rawIdx = readGltfUintAccessor(gltf, bins, prim.indices);

    const indices =
      rawIdx ??
      (() => {
        const seq = new Uint32Array(vc);
        for (let i = 0; i < vc; i++) seq[i] = i;
        return seq;
      })();

    const positions = new Float32Array(rawPos.length);
    if (nodeWorld && !isSkinnedNode) {
      for (let i = 0; i < vc; i++) {
        const wp = mat4TransformPoint3D(nodeWorld, [rawPos[i * 3]!, rawPos[i * 3 + 1]!, rawPos[i * 3 + 2]!]);
        positions[i * 3] = wp[0];
        positions[i * 3 + 1] = wp[1];
        positions[i * 3 + 2] = wp[2];
      }
    } else {
      positions.set(rawPos);
    }

    let normals: Float32Array;
    if (rawNrm && rawNrm.length === positions.length) {
      normals = new Float32Array(rawNrm.length);
      if (nodeWorld && !isSkinnedNode) {
        for (let i = 0; i < vc; i++) {
          const wn = mat4TransformDir3D(nodeWorld, [rawNrm[i * 3]!, rawNrm[i * 3 + 1]!, rawNrm[i * 3 + 2]!]);
          normals[i * 3] = wn[0];
          normals[i * 3 + 1] = wn[1];
          normals[i * 3 + 2] = wn[2];
        }
      } else {
        normals.set(rawNrm);
      }
    } else {
      normals = computeMeshNormals3D(positions, indices, false);
    }

    const uvs = rawUv && rawUv.length === vc * 2 ? rawUv : new Float32Array(vc * 2);
    const meshObj: MeshObject3D = {
      id: newId("msh"),
      name: meshName,
      positions,
      normals,
      uvs,
      indices,
      ...(rawJoints && rawJoints.length === vc * 4 ? { joints: new Uint16Array(rawJoints) } : {}),
      ...(rawWeights && rawWeights.length === vc * 4 ? { weights: rawWeights } : {}),
      materialId: matIds[prim.material ?? 0] ?? matIds[0]!,
      transform: defaultTRS3D(),
      visible: true,
      locked: false,
      flatShading: false,
    };
    proj.meshes.push(meshObj);
  };

  if (nodes.length > 0) {
    nodes.forEach((nd, ni) => {
      if (nd.mesh === undefined) return;
      const gm = gltf.meshes?.[nd.mesh];
      if (!gm) return;
      const wm = worldMatOf(ni);
      gm.primitives.forEach((prim, pi) => {
        const pName = gm.primitives.length > 1 ? `${nd.name ?? gm.name ?? "Mesh"}_${pi + 1}` : (nd.name ?? gm.name ?? `Mesh_${ni}`);
        extractPrimitive(prim, pName, wm, nd.skin !== undefined);
      });
    });
  } else {
    (gltf.meshes ?? []).forEach((gm, mi) => {
      gm.primitives.forEach((prim, pi) => {
        extractPrimitive(prim, gm.name ?? `Mesh_${mi}_${pi}`, null, false);
      });
    });
  }

  // Import glTF skeletal animations if present
  if (proj.skeleton && gltf.animations?.length) {
    for (const anim of gltf.animations) {
      let maxT = 0;
      const trackByBoneId = new Map<string, BoneTrack3D>();
      const boneRestById = new Map<string, Bone3D>();
      for (const b of proj.skeleton.bones) boneRestById.set(b.id, b);

      for (const ch of anim.channels) {
        if (ch.target.node === undefined) continue;
        const boneId = nodeIndexToBoneId.get(ch.target.node);
        if (!boneId) continue;
        const bone = boneRestById.get(boneId)!;
        const samp = anim.samplers[ch.sampler];
        if (!samp) continue;
        const times = readGltfFloatAccessor(gltf, bins, samp.input);
        const vals = readGltfFloatAccessor(gltf, bins, samp.output);
        if (!times || !vals || times.length === 0) continue;

        let trk = trackByBoneId.get(boneId);
        if (!trk) {
          trk = { boneId, boneName: bone.name, keyframes: [] };
          trackByBoneId.set(boneId, trk);
        }
        const isCubic = samp.interpolation === "CUBICSPLINE";
        const stride = ch.target.path === "rotation" ? 4 : 3;

        for (let k = 0; k < times.length; k++) {
          const t = times[k]!;
          if (t > maxT) maxT = t;
          const base = isCubic ? (k * 3 + 1) * stride : k * stride;
          let kf = trk.keyframes.find((x) => Math.abs(x.time - t) < 1e-4);
          if (!kf) {
            kf = { time: t };
            trk.keyframes.push(kf);
          }
          if (ch.target.path === "rotation" && base + 3 < vals.length) {
            // Convert absolute glTF joint rotation into delta relative to bone.restLocal.rotation
            const absQ: Quat3D = [vals[base]!, vals[base + 1]!, vals[base + 2]!, vals[base + 3]!];
            const r = bone.restLocal.rotation;
            const invRest: Quat3D = [-r[0], -r[1], -r[2], r[3]];
            const [ax, ay, az, aw] = invRest;
            const [bx, by, bz, bw] = absQ;
            kf.rotationQuat = [
              aw * bx + ax * bw + ay * bz - az * by,
              aw * by - ax * bz + ay * bw + az * bx,
              aw * bz + ax * by - ay * bx + az * bw,
              aw * bw - ax * bx - ay * by - az * bz,
            ];
          } else if (ch.target.path === "translation" && base + 2 < vals.length) {
            kf.translation = [
              vals[base]! - bone.restLocal.translation[0],
              vals[base + 1]! - bone.restLocal.translation[1],
              vals[base + 2]! - bone.restLocal.translation[2],
            ];
          }
        }
      }

      for (const trk of trackByBoneId.values()) {
        trk.keyframes.sort((a, b) => a.time - b.time);
      }

      if (trackByBoneId.size > 0) {
        proj.animations.push({
          id: newId("clp"),
          name: anim.name ?? `Clip_${proj.animations.length + 1}`,
          durationSec: Math.max(0.1, maxT),
          fps: 24,
          loop: true,
          tracks: Array.from(trackByBoneId.values()),
        });
      }
    }
  }

  fitCameraToProject(proj);
  void vec3Lerp;
  return proj;
}

// ---------- 3. Standards-Compliant Binary .GLB Exporter (Meshes + Materials + PNGs + Skins + Animations) ----------

export function exportGlbFromProject3D(project: Project3D): Uint8Array {
  const binChunks: Uint8Array[] = [];
  let binLength = 0;

  const bufferViews: Array<{ buffer: number; byteOffset: number; byteLength: number; target?: number }> = [];
  const accessors: Array<Record<string, unknown>> = [];

  const appendBin = (raw: Uint8Array, target?: number): number => {
    const pad = (4 - (binLength % 4)) % 4;
    if (pad > 0) {
      binChunks.push(new Uint8Array(pad));
      binLength += pad;
    }
    const byteOffset = binLength;
    binChunks.push(raw);
    binLength += raw.byteLength;
    const bvIdx = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset,
      byteLength: raw.byteLength,
      ...(target !== undefined ? { target } : {}),
    });
    return bvIdx;
  };

  const addFloatAccessor = (arr: Float32Array, type: string, computeMinMax = false, target?: number): number => {
    const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const bv = appendBin(copy, target);
    const comps = TYPE_COMPONENTS[type] ?? 1;
    const count = Math.floor(arr.length / comps);
    const acc: Record<string, unknown> = {
      bufferView: bv,
      componentType: 5126, // FLOAT
      count,
      type,
    };
    if (computeMinMax && count > 0) {
      const min = new Array<number>(comps).fill(Infinity);
      const max = new Array<number>(comps).fill(-Infinity);
      for (let i = 0; i < count; i++) {
        for (let c = 0; c < comps; c++) {
          const v = arr[i * comps + c]!;
          if (v < min[c]!) min[c] = v;
          if (v > max[c]!) max[c] = v;
        }
      }
      acc.min = min;
      acc.max = max;
    }
    const idx = accessors.length;
    accessors.push(acc);
    return idx;
  };

  const addUint16Vec4Accessor = (arr: Uint16Array): number => {
    const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const bv = appendBin(copy, 34962);
    const idx = accessors.length;
    accessors.push({
      bufferView: bv,
      componentType: 5123, // UNSIGNED_SHORT
      count: Math.floor(arr.length / 4),
      type: "VEC4",
    });
    return idx;
  };

  const addIndicesAccessor = (arr: Uint32Array): number => {
    const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const bv = appendBin(copy, 34963);
    const idx = accessors.length;
    accessors.push({
      bufferView: bv,
      componentType: 5125, // UNSIGNED_INT
      count: arr.length,
      type: "SCALAR",
    });
    return idx;
  };

  // Materials & Textures
  const images: Array<{ bufferView: number; mimeType: string }> = [];
  const textures: Array<{ source: number }> = [];
  const matIndexById = new Map<string, number>();

  const gltfMaterials = project.materials.map((m, idx) => {
    matIndexById.set(m.id, idx);
    const texImg =
      m.albedoTexture ??
      (m.proceduralPattern !== "none"
        ? generateProceduralTexture3D(m.proceduralPattern, 128, m.baseColor, m.secondaryPatternColor)
        : undefined);
    let baseColorTexture: { index: number } | undefined;
    if (texImg) {
      const pngBytes = encodePng(texImg);
      const bv = appendBin(pngBytes);
      const imgIdx = images.length;
      images.push({ bufferView: bv, mimeType: "image/png" });
      const texIdx = textures.length;
      textures.push({ source: imgIdx });
      baseColorTexture = { index: texIdx };
    }
    return {
      name: m.name,
      doubleSided: m.doubleSided,
      emissiveFactor: m.emissive.map((c) => Math.min(1, c * m.emissiveIntensity)),
      pbrMetallicRoughness: {
        baseColorFactor: texImg ? [1, 1, 1, m.baseColor[3]] : m.baseColor,
        ...(baseColorTexture ? { baseColorTexture } : {}),
        metallicFactor: m.metallic,
        roughnessFactor: m.roughness,
      },
    };
  });

  const nodes: Array<Record<string, unknown>> = [];
  const rootNodes: number[] = [];
  const boneIdToNodeIndex = new Map<string, number>();

  // Export Skeleton as glTF joint nodes + skin
  let skinIndex: number | undefined;
  const skins: Array<Record<string, unknown>> = [];
  if (project.skeleton && project.skeleton.bones.length > 0) {
    const skel = project.skeleton;
    const jointNodes: number[] = [];
    const ibmFlat = new Float32Array(skel.bones.length * 16);

    skel.bones.forEach((b, bi) => {
      const ni = nodes.length;
      boneIdToNodeIndex.set(b.id, ni);
      jointNodes.push(ni);
      ibmFlat.set(b.inverseBindMatrix, bi * 16);
      nodes.push({
        name: b.name,
        translation: b.restLocal.translation,
        rotation: b.restLocal.rotation,
        scale: b.restLocal.scale,
      });
    });

    skel.bones.forEach((b) => {
      const ni = boneIdToNodeIndex.get(b.id)!;
      if (b.parentId && boneIdToNodeIndex.has(b.parentId)) {
        const pNode = nodes[boneIdToNodeIndex.get(b.parentId)!]!;
        const ch = (pNode.children as number[] | undefined) ?? [];
        ch.push(ni);
        pNode.children = ch;
      } else {
        rootNodes.push(ni);
      }
    });

    const ibmAcc = addFloatAccessor(ibmFlat, "MAT4");
    skinIndex = 0;
    skins.push({
      name: skel.name,
      inverseBindMatrices: ibmAcc,
      joints: jointNodes,
    });
  }

  // Export Meshes
  const gltfMeshes: Array<Record<string, unknown>> = [];
  for (const m of project.meshes) {
    if (!m.visible || m.indices.length < 3) continue;
    const isSkinned = skinIndex !== undefined && m.joints !== undefined && m.weights !== undefined;
    // When skinned, transform mesh vertices to world bind space so glTF skin node at identity matches inverseBindMatrices
    const vc = m.positions.length / 3;
    const exportPos = new Float32Array(m.positions.length);
    const exportNrm = new Float32Array(m.normals.length);
    if (isSkinned) {
      const mw = mat4FromTRS3D(m.transform.translation, m.transform.rotation, m.transform.scale);
      for (let i = 0; i < vc; i++) {
        const wp = mat4TransformPoint3D(mw, [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!]);
        const wn = mat4TransformDir3D(mw, [m.normals[i * 3] ?? 0, m.normals[i * 3 + 1] ?? 1, m.normals[i * 3 + 2] ?? 0]);
        exportPos[i * 3] = wp[0]; exportPos[i * 3 + 1] = wp[1]; exportPos[i * 3 + 2] = wp[2];
        exportNrm[i * 3] = wn[0]; exportNrm[i * 3 + 1] = wn[1]; exportNrm[i * 3 + 2] = wn[2];
      }
    } else {
      exportPos.set(m.positions);
      exportNrm.set(m.normals);
    }

    const posAcc = addFloatAccessor(exportPos, "VEC3", true, 34962);
    const nrmAcc = addFloatAccessor(exportNrm, "VEC3", false, 34962);
    const uvAcc = addFloatAccessor(m.uvs, "VEC2", false, 34962);
    const idxAcc = addIndicesAccessor(m.indices);

    const attrs: Record<string, number> = {
      POSITION: posAcc,
      NORMAL: nrmAcc,
      TEXCOORD_0: uvAcc,
    };
    if (isSkinned) {
      attrs.JOINTS_0 = addUint16Vec4Accessor(m.joints!);
      attrs.WEIGHTS_0 = addFloatAccessor(m.weights!, "VEC4", false, 34962);
    }

    const meshIdx = gltfMeshes.length;
    gltfMeshes.push({
      name: m.name,
      primitives: [
        {
          attributes: attrs,
          indices: idxAcc,
          material: matIndexById.get(m.materialId) ?? 0,
        },
      ],
    });

    const nodeIdx = nodes.length;
    nodes.push(
      isSkinned
        ? { name: m.name, mesh: meshIdx, skin: skinIndex }
        : {
            name: m.name,
            mesh: meshIdx,
            translation: m.transform.translation,
            rotation: m.transform.rotation,
            scale: m.transform.scale,
          },
    );
    rootNodes.push(nodeIdx);
  }

  // Export Animations
  const gltfAnimations: Array<Record<string, unknown>> = [];
  if (project.skeleton && project.animations.length > 0) {
    const boneById = new Map<string, Bone3D>();
    for (const b of project.skeleton.bones) boneById.set(b.id, b);

    for (const clip of project.animations) {
      const samplers: Array<Record<string, unknown>> = [];
      const channels: Array<Record<string, unknown>> = [];

      for (const trk of clip.tracks) {
        const nodeIdx = boneIdToNodeIndex.get(trk.boneId);
        const bone = boneById.get(trk.boneId);
        if (nodeIdx === undefined || !bone || trk.keyframes.length === 0) continue;

        const rotKfs = trk.keyframes.filter((k): k is BoneKeyframe3D & { rotationQuat: Quat3D } => k.rotationQuat !== undefined);
        if (rotKfs.length > 0) {
          const times = new Float32Array(rotKfs.length);
          const rots = new Float32Array(rotKfs.length * 4);
          rotKfs.forEach((kf, i) => {
            times[i] = kf.time;
            // Combine bone.restLocal.rotation * deltaRotationQuat
            const [ax, ay, az, aw] = bone.restLocal.rotation;
            const [bx, by, bz, bw] = kf.rotationQuat;
            rots[i * 4] = aw * bx + ax * bw + ay * bz - az * by;
            rots[i * 4 + 1] = aw * by - ax * bz + ay * bw + az * bx;
            rots[i * 4 + 2] = aw * bz + ax * by - ay * bx + az * bw;
            rots[i * 4 + 3] = aw * bw - ax * bx - ay * by - az * bz;
          });
          const sIdx = samplers.length;
          samplers.push({
            input: addFloatAccessor(times, "SCALAR", true),
            output: addFloatAccessor(rots, "VEC4"),
            interpolation: "LINEAR",
          });
          channels.push({ sampler: sIdx, target: { node: nodeIdx, path: "rotation" } });
        }

        const transKfs = trk.keyframes.filter((k): k is BoneKeyframe3D & { translation: Vec3_3D } => k.translation !== undefined);
        if (transKfs.length > 0) {
          const times = new Float32Array(transKfs.length);
          const trans = new Float32Array(transKfs.length * 3);
          transKfs.forEach((kf, i) => {
            times[i] = kf.time;
            trans[i * 3] = bone.restLocal.translation[0] + kf.translation[0];
            trans[i * 3 + 1] = bone.restLocal.translation[1] + kf.translation[1];
            trans[i * 3 + 2] = bone.restLocal.translation[2] + kf.translation[2];
          });
          const sIdx = samplers.length;
          samplers.push({
            input: addFloatAccessor(times, "SCALAR", true),
            output: addFloatAccessor(trans, "VEC3"),
            interpolation: "LINEAR",
          });
          channels.push({ sampler: sIdx, target: { node: nodeIdx, path: "translation" } });
        }
      }

      if (channels.length > 0) {
        gltfAnimations.push({
          name: clip.name,
          samplers,
          channels,
        });
      }
    }
  }

  // Pad total BIN chunk to 4-byte boundary
  const finalBinPad = (4 - (binLength % 4)) % 4;
  if (finalBinPad > 0) {
    binChunks.push(new Uint8Array(finalBinPad));
    binLength += finalBinPad;
  }

  const gltfDoc: Record<string, unknown> = {
    asset: { version: "2.0", generator: "Oxel 3D Studio" },
    scene: 0,
    scenes: [{ name: project.name, nodes: rootNodes }],
    nodes,
    meshes: gltfMeshes,
    materials: gltfMaterials,
    ...(images.length > 0 ? { images, textures } : {}),
    ...(skins.length > 0 ? { skins } : {}),
    ...(gltfAnimations.length > 0 ? { animations: gltfAnimations } : {}),
    accessors,
    bufferViews,
    buffers: [{ byteLength: binLength }],
  };

  const jsonRaw = strToU8(JSON.stringify(gltfDoc));
  const jsonPad = (4 - (jsonRaw.byteLength % 4)) % 4;
  const jsonChunkLen = jsonRaw.byteLength + jsonPad;

  const totalLen = 12 + 8 + jsonChunkLen + (binLength > 0 ? 8 + binLength : 0);
  const glb = new Uint8Array(totalLen);
  const dv = new DataView(glb.buffer);

  // GLB Header
  dv.setUint32(0, 0x46546c67, true); // "glTF"
  dv.setUint32(4, 2, true); // version 2
  dv.setUint32(8, totalLen, true);

  // JSON Chunk
  dv.setUint32(12, jsonChunkLen, true);
  dv.setUint32(16, 0x4e4f534a, true); // "JSON"
  glb.set(jsonRaw, 20);
  for (let i = 0; i < jsonPad; i++) glb[20 + jsonRaw.byteLength + i] = 0x20; // spaces

  // BIN Chunk
  if (binLength > 0) {
    let ptr = 20 + jsonChunkLen;
    dv.setUint32(ptr, binLength, true);
    dv.setUint32(ptr + 4, 0x004e4942, true); // "BIN\0"
    ptr += 8;
    for (const c of binChunks) {
      glb.set(c, ptr);
      ptr += c.byteLength;
    }
  }

  return glb;
}

export function importAuto3D(bytes: Uint8Array, filename: string, mtlText?: string): Project3D {
  if (/\.obj$/i.test(filename)) {
    return importObjToProject3D(strFromU8(bytes), filename, mtlText);
  }
  return importGlbToProject3D(bytes, filename);
}
