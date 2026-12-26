import { computeSceneBounds, DEG2RAD, quatFromEuler, quatIdentity } from "./math";
import type {
  AnimChannel3D,
  AnimationClip3D,
  BuiltinPresetId,
  BuiltinPresetInfo,
  Material3D,
  Mesh3D,
  Node3D,
  Quat,
  Scene3D,
  Vec3,
  Vec4,
} from "./types";

export const BUILTIN_PRESETS: readonly BuiltinPresetInfo[] = [
  {
    id: "knight",
    label: "Armored Knight",
    subtitle: "Articulated hero · idle & walk",
    defaultCamera: "three-quarter",
  },
  {
    id: "mech",
    label: "Vanguard Mech",
    subtitle: "Heavy bipedal walker · idle & walk",
    defaultCamera: "iso",
  },
  {
    id: "house",
    label: "Timber Cottage",
    subtitle: "Medieval prop · chimney smoke",
    defaultCamera: "iso",
  },
];

// ---------- Primitive mesh builders ----------

interface MeshPart {
  positions: number[];
  normals: number[];
  indices: number[];
}

function createPart(): MeshPart {
  return { positions: [], normals: [], indices: [] };
}

function pushQuad(
  part: MeshPart,
  a: Vec3,
  b: Vec3,
  c: Vec3,
  d: Vec3,
  n: Vec3,
) {
  const base = part.positions.length / 3;
  part.positions.push(
    a[0], a[1], a[2],
    b[0], b[1], b[2],
    c[0], c[1], c[2],
    d[0], d[1], d[2],
  );
  for (let i = 0; i < 4; i++) part.normals.push(n[0], n[1], n[2]);
  part.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

function pushTri(part: MeshPart, a: Vec3, b: Vec3, c: Vec3) {
  const e1x = b[0] - a[0];
  const e1y = b[1] - a[1];
  const e1z = b[2] - a[2];
  const e2x = c[0] - a[0];
  const e2y = c[1] - a[1];
  const e2z = c[2] - a[2];
  let nx = e1y * e2z - e1z * e2y;
  let ny = e1z * e2x - e1x * e2z;
  let nz = e1x * e2y - e1y * e2x;
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len;
  ny /= len;
  nz /= len;
  const base = part.positions.length / 3;
  part.positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  part.normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
  part.indices.push(base, base + 1, base + 2);
}

export function makeBox(
  name: string,
  w: number,
  h: number,
  d: number,
  materialIndex: number,
  offset: Vec3 = [0, 0, 0],
): Mesh3D {
  const p = createPart();
  const [ox, oy, oz] = offset;
  const x0 = ox - w * 0.5;
  const x1 = ox + w * 0.5;
  const y0 = oy - h * 0.5;
  const y1 = oy + h * 0.5;
  const z0 = oz - d * 0.5;
  const z1 = oz + d * 0.5;

  // Front (+Z)
  pushQuad(p, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]);
  // Back (-Z)
  pushQuad(p, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1]);
  // Right (+X)
  pushQuad(p, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0]);
  // Left (-X)
  pushQuad(p, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0]);
  // Top (+Y)
  pushQuad(p, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0]);
  // Bottom (-Y)
  pushQuad(p, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0]);

  return {
    name,
    positions: new Float32Array(p.positions),
    normals: new Float32Array(p.normals),
    indices: new Uint32Array(p.indices),
    materialIndex,
  };
}

export function makeCylinder(
  name: string,
  rTop: number,
  rBot: number,
  h: number,
  segs: number,
  materialIndex: number,
  offset: Vec3 = [0, 0, 0],
): Mesh3D {
  const p = createPart();
  const [ox, oy, oz] = offset;
  const y0 = oy - h * 0.5;
  const y1 = oy + h * 0.5;

  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);

    const b0: Vec3 = [ox + c0 * rBot, y0, oz + s0 * rBot];
    const b1: Vec3 = [ox + c1 * rBot, y0, oz + s1 * rBot];
    const t0: Vec3 = [ox + c0 * rTop, y1, oz + s0 * rTop];
    const t1: Vec3 = [ox + c1 * rTop, y1, oz + s1 * rTop];

    const cm = Math.cos((a0 + a1) * 0.5);
    const sm = Math.sin((a0 + a1) * 0.5);
    const slope = (rBot - rTop) / Math.max(1e-4, h);
    const nLen = Math.hypot(cm, slope, sm) || 1;
    const n: Vec3 = [cm / nLen, slope / nLen, sm / nLen];

    if (rTop > 1e-4 && rBot > 1e-4) {
      pushQuad(p, b1, b0, t0, t1, n);
    } else if (rTop <= 1e-4) {
      pushTri(p, b1, b0, [ox, y1, oz]);
    } else {
      pushTri(p, [ox, y0, oz], t0, t1);
    }

    if (rTop > 1e-4) pushTri(p, [ox, y1, oz], t1, t0);
    if (rBot > 1e-4) pushTri(p, [ox, y0, oz], b0, b1);
  }

  return {
    name,
    positions: new Float32Array(p.positions),
    normals: new Float32Array(p.normals),
    indices: new Uint32Array(p.indices),
    materialIndex,
  };
}

export function makeSphere(
  name: string,
  radius: number,
  rings: number,
  segs: number,
  materialIndex: number,
  offset: Vec3 = [0, 0, 0],
): Mesh3D {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const [ox, oy, oz] = offset;

  for (let y = 0; y <= rings; y++) {
    const v = y / rings;
    const phi = v * Math.PI;
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    for (let x = 0; x <= segs; x++) {
      const u = x / segs;
      const theta = u * Math.PI * 2;
      const nx = Math.cos(theta) * sinP;
      const ny = cosP;
      const nz = Math.sin(theta) * sinP;
      positions.push(ox + nx * radius, oy + ny * radius, oz + nz * radius);
      normals.push(nx, ny, nz);
    }
  }

  const row = segs + 1;
  for (let y = 0; y < rings; y++) {
    for (let x = 0; x < segs; x++) {
      const a = y * row + x;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      if (y !== 0) indices.push(a, b, c);
      if (y !== rings - 1) indices.push(b, d, c);
    }
  }

  return {
    name,
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint32Array(indices),
    materialIndex,
  };
}

/** Triangular prism gable roof along Z axis. */
export function makeGableRoof(
  name: string,
  width: number,
  height: number,
  depth: number,
  materialIndex: number,
  offset: Vec3 = [0, 0, 0],
): Mesh3D {
  const p = createPart();
  const [ox, oy, oz] = offset;
  const x0 = ox - width * 0.5;
  const x1 = ox + width * 0.5;
  const y0 = oy;
  const y1 = oy + height;
  const z0 = oz - depth * 0.5;
  const z1 = oz + depth * 0.5;

  // Front & back gable triangles
  pushTri(p, [x0, y0, z1], [x1, y0, z1], [ox, y1, z1]);
  pushTri(p, [x1, y0, z0], [x0, y0, z0], [ox, y1, z0]);

  // Left slope
  const len = Math.hypot(height, width * 0.5) || 1;
  const nl: Vec3 = [-height / len, (width * 0.5) / len, 0];
  const nr: Vec3 = [height / len, (width * 0.5) / len, 0];
  pushQuad(p, [x0, y0, z0], [x0, y0, z1], [ox, y1, z1], [ox, y1, z0], nl);
  // Right slope
  pushQuad(p, [x1, y0, z1], [x1, y0, z0], [ox, y1, z0], [ox, y1, z1], nr);
  // Bottom
  pushQuad(p, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0]);

  return {
    name,
    positions: new Float32Array(p.positions),
    normals: new Float32Array(p.normals),
    indices: new Uint32Array(p.indices),
    materialIndex,
  };
}

// ---------- Scene assembly helpers ----------

function mat(name: string, hex: string, emissive: Vec3 = [0, 0, 0], doubleSided = false): Material3D {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const baseColor: Vec4 = [r, g, b, 1];
  return { name, baseColor, metallic: 0.1, roughness: 0.65, emissive, doubleSided };
}

class SceneBuilder {
  readonly materials: Material3D[] = [];
  readonly meshes: Mesh3D[] = [];
  readonly nodes: Node3D[] = [];
  readonly rootNodes: number[] = [];
  readonly animations: AnimationClip3D[] = [];

  addMat(m: Material3D): number {
    this.materials.push(m);
    return this.materials.length - 1;
  }

  addMesh(m: Mesh3D): number {
    this.meshes.push(m);
    return this.meshes.length - 1;
  }

  addNode(
    name: string,
    opts: {
      parent?: number;
      translation?: Vec3;
      rotationDeg?: Vec3;
      scale?: Vec3;
      meshes?: number[];
    } = {},
  ): number {
    const idx = this.nodes.length;
    const rot = opts.rotationDeg
      ? quatFromEuler(
          opts.rotationDeg[0] * DEG2RAD,
          opts.rotationDeg[1] * DEG2RAD,
          opts.rotationDeg[2] * DEG2RAD,
        )
      : quatIdentity();
    this.nodes.push({
      id: `node_${idx}_${name}`,
      name,
      meshIndices: opts.meshes ?? [],
      children: [],
      translation: opts.translation ?? [0, 0, 0],
      rotation: rot,
      scale: opts.scale ?? [1, 1, 1],
    });
    if (opts.parent !== undefined) {
      this.nodes[opts.parent]!.children.push(idx);
    } else {
      this.rootNodes.push(idx);
    }
    return idx;
  }

  build(name: string, source: string): Scene3D {
    return {
      name,
      source,
      meshes: this.meshes,
      materials: this.materials,
      nodes: this.nodes,
      rootNodes: this.rootNodes,
      animations: this.animations,
      bounds: computeSceneBounds(this.nodes, this.rootNodes, this.meshes),
    };
  }
}

function rotChan(nodeIndex: number, times: number[], degs: Vec3[]): AnimChannel3D {
  const vals = new Float32Array(degs.length * 4);
  for (let i = 0; i < degs.length; i++) {
    const d = degs[i]!;
    const q: Quat = quatFromEuler(d[0] * DEG2RAD, d[1] * DEG2RAD, d[2] * DEG2RAD);
    vals[i * 4] = q[0];
    vals[i * 4 + 1] = q[1];
    vals[i * 4 + 2] = q[2];
    vals[i * 4 + 3] = q[3];
  }
  return { nodeIndex, path: "rotation", times: new Float32Array(times), values: vals, interpolation: "LINEAR" };
}

function posChan(nodeIndex: number, times: number[], pts: Vec3[]): AnimChannel3D {
  const vals = new Float32Array(pts.length * 3);
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    vals[i * 3] = p[0];
    vals[i * 3 + 1] = p[1];
    vals[i * 3 + 2] = p[2];
  }
  return { nodeIndex, path: "translation", times: new Float32Array(times), values: vals, interpolation: "LINEAR" };
}

function scaleChan(nodeIndex: number, times: number[], scales: Vec3[]): AnimChannel3D {
  const vals = new Float32Array(scales.length * 3);
  for (let i = 0; i < scales.length; i++) {
    const s = scales[i]!;
    vals[i * 3] = s[0];
    vals[i * 3 + 1] = s[1];
    vals[i * 3 + 2] = s[2];
  }
  return { nodeIndex, path: "scale", times: new Float32Array(times), values: vals, interpolation: "LINEAR" };
}

// ---------- 1. Armored Knight ----------

export function createKnightScene(): Scene3D {
  const b = new SceneBuilder();
  const steel = b.addMat(mat("steel", "#9ea9bc"));
  const steelDark = b.addMat(mat("steel-dark", "#535d70"));
  const visor = b.addMat(mat("visor", "#1d222e"));
  const crimson = b.addMat(mat("crimson", "#c93838", [0, 0, 0], true));
  const royal = b.addMat(mat("royal-blue", "#335c9c"));
  const gold = b.addMat(mat("gold", "#e6b84c"));
  const leather = b.addMat(mat("leather", "#5c3b28"));
  const blade = b.addMat(mat("blade", "#dce6f2"));

  // Root (pelvis) at y = 0.85
  const root = b.addNode("pelvis", {
    translation: [0, 0.85, 0],
    meshes: [
      b.addMesh(makeBox("hip_plate", 0.52, 0.2, 0.34, steelDark)),
      b.addMesh(makeBox("belt", 0.56, 0.1, 0.38, leather, [0, 0.08, 0])),
      b.addMesh(makeBox("buckle", 0.14, 0.11, 0.4, gold, [0, 0.08, 0.01])),
    ],
  });

  // Torso
  const torso = b.addNode("torso", {
    parent: root,
    translation: [0, 0.14, 0],
    meshes: [
      b.addMesh(makeBox("chest", 0.58, 0.54, 0.38, steel, [0, 0.28, 0])),
      b.addMesh(makeBox("tabard", 0.34, 0.48, 0.41, royal, [0, 0.24, 0.01])),
      b.addMesh(makeBox("tabard_cross_v", 0.08, 0.32, 0.43, gold, [0, 0.27, 0.01])),
      b.addMesh(makeBox("tabard_cross_h", 0.22, 0.08, 0.43, gold, [0, 0.32, 0.01])),
      b.addMesh(makeBox("pauldron_l", 0.26, 0.22, 0.36, steel, [-0.39, 0.46, 0])),
      b.addMesh(makeBox("pauldron_r", 0.26, 0.22, 0.36, steel, [0.39, 0.46, 0])),
      b.addMesh(makeBox("pauldron_trim_l", 0.28, 0.05, 0.38, gold, [-0.39, 0.38, 0])),
      b.addMesh(makeBox("pauldron_trim_r", 0.28, 0.05, 0.38, gold, [0.39, 0.38, 0])),
    ],
  });

  // Head + helmet + plume
  const head = b.addNode("head", {
    parent: torso,
    translation: [0, 0.62, 0],
    meshes: [
      b.addMesh(makeBox("helm", 0.44, 0.44, 0.44, steel, [0, 0.22, 0])),
      b.addMesh(makeBox("helm_crest", 0.1, 0.12, 0.48, gold, [0, 0.45, 0])),
      b.addMesh(makeBox("visor_slit", 0.34, 0.09, 0.06, visor, [0, 0.23, 0.21])),
      b.addMesh(makeBox("brow_guard", 0.46, 0.07, 0.1, steelDark, [0, 0.31, 0.2])),
      b.addMesh(makeBox("chin_guard", 0.38, 0.12, 0.08, steelDark, [0, 0.09, 0.2])),
    ],
  });

  const plume = b.addNode("plume", {
    parent: head,
    translation: [0, 0.48, -0.05],
    meshes: [
      b.addMesh(makeBox("plume_top", 0.1, 0.22, 0.36, crimson, [0, 0.08, -0.08])),
      b.addMesh(makeBox("plume_tail", 0.1, 0.28, 0.14, crimson, [0, -0.08, -0.24])),
    ],
  });

  // Cape
  const cape = b.addNode("cape", {
    parent: torso,
    translation: [0, 0.5, -0.2],
    rotationDeg: [10, 0, 0],
    meshes: [
      b.addMesh(makeBox("cape_cloth", 0.56, 0.88, 0.06, crimson, [0, -0.44, -0.02])),
      b.addMesh(makeBox("cape_hem", 0.58, 0.07, 0.07, gold, [0, -0.84, -0.02])),
    ],
  });

  // Left arm + Kite Shield
  const armL = b.addNode("arm_left", {
    parent: torso,
    translation: [-0.42, 0.42, 0.04],
    rotationDeg: [-14, 8, 8],
    meshes: [
      b.addMesh(makeBox("upper_arm_l", 0.18, 0.44, 0.18, steelDark, [0, -0.2, 0])),
      b.addMesh(makeBox("gauntlet_l", 0.2, 0.2, 0.2, steel, [0, -0.44, 0.04])),
      // Shield mounted on left forearm
      b.addMesh(makeBox("shield_body", 0.08, 0.68, 0.5, royal, [-0.14, -0.34, 0.16])),
      b.addMesh(makeBox("shield_rim", 0.06, 0.74, 0.56, steel, [-0.12, -0.34, 0.16])),
      b.addMesh(makeBox("shield_cross_v", 0.1, 0.46, 0.09, gold, [-0.15, -0.34, 0.16])),
      b.addMesh(makeBox("shield_cross_h", 0.1, 0.09, 0.34, gold, [-0.15, -0.26, 0.16])),
    ],
  });

  // Right arm + Broadsword
  const armR = b.addNode("arm_right", {
    parent: torso,
    translation: [0.42, 0.42, 0.04],
    rotationDeg: [-22, -6, -8],
    meshes: [
      b.addMesh(makeBox("upper_arm_r", 0.18, 0.44, 0.18, steelDark, [0, -0.2, 0])),
      b.addMesh(makeBox("gauntlet_r", 0.2, 0.2, 0.2, steel, [0, -0.44, 0.04])),
      // Sword extending forward & up
      b.addMesh(makeBox("hilt", 0.07, 0.07, 0.24, leather, [0.02, -0.46, 0.12])),
      b.addMesh(makeBox("pommel", 0.1, 0.1, 0.08, gold, [0.02, -0.46, -0.02])),
      b.addMesh(makeBox("crossguard", 0.34, 0.08, 0.08, gold, [0.02, -0.46, 0.26])),
      b.addMesh(makeBox("blade_main", 0.06, 0.12, 0.92, blade, [0.02, -0.46, 0.74])),
      b.addMesh(makeBox("blade_tip", 0.05, 0.07, 0.22, blade, [0.02, -0.46, 1.28])),
    ],
  });

  // Legs
  const legL = b.addNode("leg_left", {
    parent: root,
    translation: [-0.16, -0.08, 0],
    meshes: [
      b.addMesh(makeBox("thigh_l", 0.21, 0.38, 0.22, steelDark, [0, -0.2, 0])),
      b.addMesh(makeBox("greave_l", 0.2, 0.36, 0.22, steel, [0, -0.54, 0])),
      b.addMesh(makeBox("boot_l", 0.22, 0.14, 0.32, leather, [0, -0.74, 0.05])),
    ],
  });

  const legR = b.addNode("leg_right", {
    parent: root,
    translation: [0.16, -0.08, 0],
    meshes: [
      b.addMesh(makeBox("thigh_r", 0.21, 0.38, 0.22, steelDark, [0, -0.2, 0])),
      b.addMesh(makeBox("greave_r", 0.2, 0.36, 0.22, steel, [0, -0.54, 0])),
      b.addMesh(makeBox("boot_r", 0.22, 0.14, 0.32, leather, [0, -0.74, 0.05])),
    ],
  });

  // Clip 1: Idle
  const tIdle = [0, 0.3, 0.6, 0.9, 1.2];
  b.animations.push({
    name: "idle",
    duration: 1.2,
    channels: [
      posChan(root, tIdle, [[0, 0.85, 0], [0, 0.88, 0], [0, 0.85, 0], [0, 0.83, 0], [0, 0.85, 0]]),
      rotChan(torso, tIdle, [[0, 0, 0], [-2, 2, 0], [0, 0, 0], [2, -2, 0], [0, 0, 0]]),
      rotChan(armR, tIdle, [[-22, -6, -8], [-27, -4, -10], [-22, -6, -8], [-18, -8, -6], [-22, -6, -8]]),
      rotChan(armL, tIdle, [[-14, 8, 8], [-10, 10, 10], [-14, 8, 8], [-17, 6, 6], [-14, 8, 8]]),
      rotChan(cape, tIdle, [[10, 0, 0], [16, 0, 0], [10, 0, 0], [7, 0, 0], [10, 0, 0]]),
      rotChan(plume, tIdle, [[0, 0, 0], [8, 0, 0], [0, 0, 0], [-5, 0, 0], [0, 0, 0]]),
    ],
  });

  // Clip 2: Walk
  const tWalk = [0, 0.2, 0.4, 0.6, 0.8];
  b.animations.push({
    name: "walk",
    duration: 0.8,
    channels: [
      posChan(root, tWalk, [[0, 0.84, 0], [0, 0.91, 0], [0, 0.84, 0], [0, 0.91, 0], [0, 0.84, 0]]),
      rotChan(torso, tWalk, [[4, -8, 0], [2, 0, 2], [4, 8, 0], [2, 0, -2], [4, -8, 0]]),
      rotChan(head, tWalk, [[-3, 6, 0], [0, 0, 0], [-3, -6, 0], [0, 0, 0], [-3, 6, 0]]),
      rotChan(legL, tWalk, [[32, 0, 0], [0, 0, 0], [-32, 0, 0], [0, 0, 0], [32, 0, 0]]),
      rotChan(legR, tWalk, [[-32, 0, 0], [0, 0, 0], [32, 0, 0], [0, 0, 0], [-32, 0, 0]]),
      rotChan(armL, tWalk, [[-28, 10, 8], [-14, 8, 8], [8, 6, 8], [-14, 8, 8], [-28, 10, 8]]),
      rotChan(armR, tWalk, [[6, -6, -8], [-22, -6, -8], [-44, -6, -10], [-22, -6, -8], [6, -6, -8]]),
      rotChan(cape, tWalk, [[26, 0, 0], [18, 0, 0], [28, 0, 0], [18, 0, 0], [26, 0, 0]]),
      rotChan(plume, tWalk, [[12, 0, 0], [4, 0, 0], [12, 0, 0], [4, 0, 0], [12, 0, 0]]),
    ],
  });

  return b.build("Armored Knight", "preset:knight");
}

// ---------- 2. Vanguard Sci-Fi Mech ----------

export function createMechScene(): Scene3D {
  const b = new SceneBuilder();
  const olive = b.addMat(mat("mech-armor", "#687862"));
  const gunmetal = b.addMat(mat("gunmetal", "#383d46"));
  const darkJoint = b.addMat(mat("joint", "#23262d"));
  const hazard = b.addMat(mat("hazard", "#d98d2b"));
  const ember = b.addMat(mat("visor-ember", "#f2662e", [0.45, 0.16, 0.05]));
  const barrel = b.addMat(mat("barrel", "#8d96a6"));

  const pelvis = b.addNode("mech_pelvis", {
    translation: [0, 0.96, 0],
    meshes: [
      b.addMesh(makeBox("hip_block", 0.72, 0.24, 0.56, gunmetal)),
      b.addMesh(makeCylinder("waist_ring", 0.28, 0.32, 0.18, 8, darkJoint, [0, 0.18, 0])),
    ],
  });

  const chassis = b.addNode("mech_chassis", {
    parent: pelvis,
    translation: [0, 0.32, 0],
    meshes: [
      b.addMesh(makeBox("hull", 0.98, 0.72, 0.84, olive, [0, 0.36, 0.04])),
      b.addMesh(makeBox("top_hatch", 0.74, 0.14, 0.64, gunmetal, [0, 0.78, 0])),
      b.addMesh(makeBox("visor_frame", 0.56, 0.24, 0.14, darkJoint, [0, 0.44, 0.44])),
      b.addMesh(makeBox("visor_glow", 0.46, 0.14, 0.16, ember, [0, 0.44, 0.45])),
      b.addMesh(makeBox("hazard_stripe", 0.99, 0.1, 0.86, hazard, [0, 0.1, 0.04])),
      // Twin shoulder missile pods
      b.addMesh(makeBox("pod_l", 0.32, 0.34, 0.44, gunmetal, [-0.56, 0.82, -0.06])),
      b.addMesh(makeBox("pod_r", 0.32, 0.34, 0.44, gunmetal, [0.56, 0.82, -0.06])),
      b.addMesh(makeBox("pod_face_l", 0.24, 0.24, 0.06, hazard, [-0.56, 0.82, 0.17])),
      b.addMesh(makeBox("pod_face_r", 0.24, 0.24, 0.06, hazard, [0.56, 0.82, 0.17])),
      // Antenna
      b.addMesh(makeCylinder("antenna", 0.02, 0.03, 0.42, 6, barrel, [0.32, 1.02, -0.2])),
    ],
  });

  const armL = b.addNode("cannon_left", {
    parent: chassis,
    translation: [-0.66, 0.36, 0.04],
    meshes: [
      b.addMesh(makeBox("shoulder_l", 0.26, 0.28, 0.32, darkJoint)),
      b.addMesh(makeBox("gun_body_l", 0.26, 0.26, 0.56, gunmetal, [-0.04, -0.22, 0.24])),
      b.addMesh(makeBox("barrel_l1", 0.09, 0.09, 0.58, barrel, [-0.1, -0.17, 0.74])),
      b.addMesh(makeBox("barrel_l2", 0.09, 0.09, 0.58, barrel, [0.02, -0.27, 0.74])),
    ],
  });

  const armR = b.addNode("cannon_right", {
    parent: chassis,
    translation: [0.66, 0.36, 0.04],
    meshes: [
      b.addMesh(makeBox("shoulder_r", 0.26, 0.28, 0.32, darkJoint)),
      b.addMesh(makeBox("gun_body_r", 0.26, 0.26, 0.56, gunmetal, [0.04, -0.22, 0.24])),
      b.addMesh(makeBox("cannon_rail_r", 0.12, 0.14, 0.66, olive, [0.04, -0.2, 0.68])),
      b.addMesh(makeBox("muzzle_r", 0.16, 0.16, 0.12, ember, [0.04, -0.2, 1.02])),
    ],
  });

  const legL = b.addNode("leg_left", {
    parent: pelvis,
    translation: [-0.42, -0.06, 0],
    meshes: [
      b.addMesh(makeBox("hip_joint_l", 0.22, 0.22, 0.26, darkJoint)),
      b.addMesh(makeBox("thigh_l", 0.26, 0.42, 0.32, olive, [0, -0.24, 0.08])),
      b.addMesh(makeBox("shin_l", 0.24, 0.44, 0.28, gunmetal, [0, -0.62, -0.04])),
      b.addMesh(makeBox("foot_l", 0.34, 0.16, 0.54, darkJoint, [0, -0.86, 0.08])),
    ],
  });

  const legR = b.addNode("leg_right", {
    parent: pelvis,
    translation: [0.42, -0.06, 0],
    meshes: [
      b.addMesh(makeBox("hip_joint_r", 0.22, 0.22, 0.26, darkJoint)),
      b.addMesh(makeBox("thigh_r", 0.26, 0.42, 0.32, olive, [0, -0.24, 0.08])),
      b.addMesh(makeBox("shin_r", 0.24, 0.44, 0.28, gunmetal, [0, -0.62, -0.04])),
      b.addMesh(makeBox("foot_r", 0.34, 0.16, 0.54, darkJoint, [0, -0.86, 0.08])),
    ],
  });

  const tIdle = [0, 0.4, 0.8, 1.2, 1.6];
  b.animations.push({
    name: "idle",
    duration: 1.6,
    channels: [
      posChan(pelvis, tIdle, [[0, 0.96, 0], [0, 0.99, 0], [0, 0.96, 0], [0, 0.94, 0], [0, 0.96, 0]]),
      rotChan(chassis, tIdle, [[0, 0, 0], [0, 10, 0], [0, 0, 0], [0, -10, 0], [0, 0, 0]]),
      rotChan(armL, tIdle, [[0, 0, 0], [-6, 0, 0], [0, 0, 0], [4, 0, 0], [0, 0, 0]]),
      rotChan(armR, tIdle, [[0, 0, 0], [4, 0, 0], [0, 0, 0], [-6, 0, 0], [0, 0, 0]]),
    ],
  });

  const tWalk = [0, 0.25, 0.5, 0.75, 1.0];
  b.animations.push({
    name: "walk",
    duration: 1.0,
    channels: [
      posChan(pelvis, tWalk, [[0, 0.93, 0], [0, 1.02, 0], [0, 0.93, 0], [0, 1.02, 0], [0, 0.93, 0]]),
      rotChan(chassis, tWalk, [[3, -6, 3], [0, 0, 0], [3, 6, -3], [0, 0, 0], [3, -6, 3]]),
      rotChan(legL, tWalk, [[26, 0, 0], [0, 0, 0], [-26, 0, 0], [0, 0, 0], [26, 0, 0]]),
      rotChan(legR, tWalk, [[-26, 0, 0], [0, 0, 0], [26, 0, 0], [0, 0, 0], [-26, 0, 0]]),
      rotChan(armL, tWalk, [[-12, 0, 0], [0, 0, 0], [10, 0, 0], [0, 0, 0], [-12, 0, 0]]),
      rotChan(armR, tWalk, [[10, 0, 0], [0, 0, 0], [-12, 0, 0], [0, 0, 0], [10, 0, 0]]),
    ],
  });

  return b.build("Vanguard Mech", "preset:mech");
}

// ---------- 3. Medieval Timber House ----------

export function createHouseScene(): Scene3D {
  const b = new SceneBuilder();
  const stone = b.addMat(mat("stone", "#787d87"));
  const plaster = b.addMat(mat("plaster", "#dfd4be"));
  const timber = b.addMat(mat("timber", "#523523"));
  const roof = b.addMat(mat("roof-slate", "#43536b"));
  const roofTrim = b.addMat(mat("roof-trim", "#6c4830"));
  const glowWin = b.addMat(mat("window-glow", "#f7c45e", [0.35, 0.22, 0.04]));
  const chimneyMat = b.addMat(mat("chimney", "#8c5244"));
  const grass = b.addMat(mat("grass", "#567d46"));
  const smokeMat = b.addMat(mat("smoke", "#cfd6e0"));

  const root = b.addNode("cottage_root", {
    meshes: [
      // Base plot & stone foundation
      b.addMesh(makeBox("ground", 2.3, 0.14, 2.1, grass, [0, 0.07, 0])),
      b.addMesh(makeBox("foundation", 1.78, 0.3, 1.54, stone, [0, 0.28, 0])),
      // Main plaster body
      b.addMesh(makeBox("walls", 1.66, 0.94, 1.42, plaster, [0, 0.9, 0])),
      // Half-timber corner posts & crossbeams
      b.addMesh(makeBox("post_fl", 0.12, 0.98, 0.12, timber, [-0.81, 0.9, 0.69])),
      b.addMesh(makeBox("post_fr", 0.12, 0.98, 0.12, timber, [0.81, 0.9, 0.69])),
      b.addMesh(makeBox("post_bl", 0.12, 0.98, 0.12, timber, [-0.81, 0.9, -0.69])),
      b.addMesh(makeBox("post_br", 0.12, 0.98, 0.12, timber, [0.81, 0.9, -0.69])),
      b.addMesh(makeBox("beam_top_f", 1.74, 0.11, 0.12, timber, [0, 1.34, 0.69])),
      b.addMesh(makeBox("beam_mid_f", 1.74, 0.09, 0.1, timber, [0, 0.92, 0.69])),
      b.addMesh(makeBox("beam_top_s", 0.12, 0.11, 1.48, timber, [0.81, 1.34, 0])),
      b.addMesh(makeBox("beam_top_s2", 0.12, 0.11, 1.48, timber, [-0.81, 1.34, 0])),
      // Front door + step
      b.addMesh(makeBox("door", 0.36, 0.62, 0.08, timber, [-0.26, 0.74, 0.72])),
      b.addMesh(makeBox("step", 0.48, 0.12, 0.24, stone, [-0.26, 0.2, 0.84])),
      // Glowing warm windows
      b.addMesh(makeBox("win_front", 0.34, 0.3, 0.08, glowWin, [0.34, 0.92, 0.72])),
      b.addMesh(makeBox("win_side", 0.08, 0.32, 0.38, glowWin, [0.84, 0.92, 0.06])),
      // Steep gable roof + ridge beam
      b.addMesh(makeGableRoof("roof_main", 2.04, 0.96, 1.76, roof, [0, 1.36, 0])),
      b.addMesh(makeBox("ridge", 0.14, 0.12, 1.84, roofTrim, [0, 2.33, 0])),
      // Brick chimney
      b.addMesh(makeBox("chimney", 0.3, 0.84, 0.3, chimneyMat, [-0.52, 2.06, -0.26])),
      b.addMesh(makeBox("chimney_cap", 0.38, 0.08, 0.38, stone, [-0.52, 2.5, -0.26])),
      // Crate prop beside front wall
      b.addMesh(makeBox("crate", 0.3, 0.3, 0.3, roofTrim, [0.64, 0.29, 0.88])),
    ],
  });

  // Animated chimney smoke puffs
  const puff1 = b.addNode("smoke_1", {
    parent: root,
    translation: [-0.52, 2.66, -0.26],
    meshes: [b.addMesh(makeSphere("puff_mesh_1", 0.14, 6, 8, smokeMat))],
  });
  const puff2 = b.addNode("smoke_2", {
    parent: root,
    translation: [-0.46, 2.94, -0.22],
    meshes: [b.addMesh(makeSphere("puff_mesh_2", 0.11, 6, 8, smokeMat))],
  });

  const t = [0, 0.45, 0.9, 1.35, 1.8];
  b.animations.push({
    name: "idle",
    duration: 1.8,
    channels: [
      posChan(puff1, t, [
        [-0.52, 2.62, -0.26],
        [-0.48, 2.78, -0.24],
        [-0.44, 2.92, -0.2],
        [-0.48, 2.74, -0.24],
        [-0.52, 2.62, -0.26],
      ]),
      scaleChan(puff1, t, [
        [0.8, 0.8, 0.8],
        [1.05, 1.05, 1.05],
        [0.9, 0.9, 0.9],
        [1.0, 1.0, 1.0],
        [0.8, 0.8, 0.8],
      ]),
      posChan(puff2, t, [
        [-0.44, 2.96, -0.2],
        [-0.38, 3.12, -0.16],
        [-0.34, 3.24, -0.14],
        [-0.4, 3.06, -0.18],
        [-0.44, 2.96, -0.2],
      ]),
      scaleChan(puff2, t, [
        [1.0, 1.0, 1.0],
        [0.85, 0.85, 0.85],
        [0.65, 0.65, 0.65],
        [0.9, 0.9, 0.9],
        [1.0, 1.0, 1.0],
      ]),
    ],
  });

  return b.build("Timber Cottage", "preset:house");
}

export function loadBuiltinPreset(id: BuiltinPresetId): Scene3D {
  switch (id) {
    case "knight":
      return createKnightScene();
    case "mech":
      return createMechScene();
    case "house":
      return createHouseScene();
  }
}

export function isBuiltinPresetId(v: string): v is BuiltinPresetId {
  return v === "knight" || v === "mech" || v === "house";
}
