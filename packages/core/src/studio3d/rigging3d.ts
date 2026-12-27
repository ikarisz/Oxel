import { newId } from "../model/ids";
import {
  clamp3D,
  computeMeshesBounds3D,
  defaultTRS3D,
  mat4FromTRS3D,
  mat4Identity3D,
  mat4Invert3D,
  mat4Multiply3D,
  mat4TransformDir3D,
  mat4TransformPoint3D,
  pointToSegmentDist3D,
  quatConjugate3D,
  quatFromEulerDeg3D,
  quatFromUnitVectors3D,
  quatIdentity3D,
  quatMultiply3D,
  quatSlerp3D,
  RAD2DEG_3D,
  vec3Add,
  vec3Dist,
  vec3Dot,
  vec3Len,
  vec3Lerp,
  vec3Normalize,
  vec3Scale,
  vec3Sub,
} from "./math3d";
import { buildVertexAdjacency3D, createDefaultMaterial3D, createEmptyProject3D, createPrimitive3D, subdivideMesh3D } from "./modeling3d";
import type {
  AnimClip3D,
  Bone3D,
  BoneKeyframe3D,
  BoneTrack3D,
  MarkerRole3D,
  MeshObject3D,
  Project3D,
  Quat3D,
  RigArchetype3D,
  SemanticMarker3D,
  Skeleton3D,
  Vec3_3D,
} from "./types3d";

export type ProceduralAnimPreset3D =
  | "idle-breathe"
  | "walk"
  | "run"
  | "quadruped-gallop"
  | "attack-strike"
  | "wave-emote"
  | "tail-wing-flow";

// ---------- 1. Auto-Suggest Semantic Landmarks from Mesh Geometry ----------

export function autoSuggestMarkers3D(project: Project3D, archetype: RigArchetype3D = "biped"): SemanticMarker3D[] {
  const b = computeMeshesBounds3D(project.meshes);
  const [minX, minY, minZ] = b.min;
  const [maxX, maxY, maxZ] = b.max;
  const cx = b.center[0];
  const cz = b.center[2];
  const W = Math.max(0.1, maxX - minX);
  const H = Math.max(0.1, maxY - minY);
  const D = Math.max(0.1, maxZ - minZ);
  const yAt = (t: number) => minY + H * t;
  const zAt = (t: number) => minZ + D * t;

  const mk = (
    id: string,
    name: string,
    role: MarkerRole3D,
    position: Vec3_3D,
    functionNote: string,
    extra: Partial<SemanticMarker3D> = {},
  ): SemanticMarker3D => ({
    id,
    name,
    role,
    functionNote,
    position: [Number(position[0].toFixed(4)), Number(position[1].toFixed(4)), Number(position[2].toFixed(4))],
    ...extra,
  });

  if (archetype === "weapon-prop") {
    return [
      mk("m_grip", "grip_root", "root-pelvis", [cx, yAt(0.22), cz], "Primary weapon grip pivot held by character hand"),
      mk("m_guard", "crossguard", "spine-chain", [cx, yAt(0.38), cz], "Guard / core body junction", { parentMarkerId: "m_grip" }),
      mk("m_tip", "blade_tip", "limb-tip", [cx, yAt(0.96), cz], "Tip of blade/barrel with 3 flex segments for smear/follow-through", {
        parentMarkerId: "m_guard",
        chainSegments: 2,
      }),
    ];
  }

  if (archetype === "dragon-serpent") {
    return [
      mk("m_root", "pelvis", "root-pelvis", [cx, yAt(0.42), cz], "Core center of gravity & flight bob pivot"),
      mk("m_chest", "chest", "chest", [cx, yAt(0.55), zAt(0.62)], "Thorax driving wings & breathing expansion", {
        parentMarkerId: "m_root",
        chainSegments: 2,
      }),
      mk("m_neck", "neck", "neck", [cx, yAt(0.74), zAt(0.74)], "Flexible serpentine neck (3 bones)", {
        parentMarkerId: "m_chest",
        chainSegments: 3,
      }),
      mk("m_head", "head", "head", [cx, yAt(0.88), zAt(0.86)], "Dragon skull aim & look target", { parentMarkerId: "m_neck" }),
      mk("m_jaw", "jaw", "jaw-hinge", [cx, yAt(0.80), zAt(0.94)], "Lower jaw hinge opening downward for roar/bite", {
        parentMarkerId: "m_head",
        bendAxis: [1, 0, 0],
        falloffRadius: 0.55,
      }),
      mk("m_wing_L", "wing_tip.L", "wing-chain", [cx + W * 0.48, yAt(0.72), zAt(0.52)], "Articulated 3-segment wing membrane & flap chain", {
        parentMarkerId: "m_chest",
        mirrorX: true,
        chainSegments: 3,
        springiness: 0.35,
      }),
      mk("m_tail", "tail_tip", "tail-chain", [cx, yAt(0.18), zAt(0.04)], "Delicate 6-segment serpentine tail wave chain", {
        parentMarkerId: "m_root",
        chainSegments: 6,
        springiness: 0.6,
      }),
    ];
  }

  if (archetype === "quadruped") {
    const legX = Math.max(0.08, W * 0.28);
    return [
      mk("m_pelvis", "pelvis", "root-pelvis", [cx, yAt(0.56), zAt(0.28)], "Hindquarters root driving gallop bound"),
      mk("m_chest", "chest", "chest", [cx, yAt(0.60), zAt(0.68)], "Ribcage & front stride support (2 spine segments)", {
        parentMarkerId: "m_pelvis",
        chainSegments: 2,
      }),
      mk("m_neck", "neck", "neck", [cx, yAt(0.74), zAt(0.80)], "Quadruped neck pitch pivot", { parentMarkerId: "m_chest" }),
      mk("m_head", "head", "head", [cx, yAt(0.86), zAt(0.92)], "Head & snout look target", { parentMarkerId: "m_neck" }),
      mk("m_jaw", "jaw", "jaw-hinge", [cx, yAt(0.78), zAt(0.96)], "Jaw bite hinge", { parentMarkerId: "m_head", falloffRadius: 0.5 }),
      mk("m_fsh_L", "front_shoulder.L", "limb-shoulder", [cx + legX, yAt(0.52), zAt(0.68)], "Front scapula/shoulder swing", {
        parentMarkerId: "m_chest",
        mirrorX: true,
      }),
      mk("m_fknee_L", "front_knee.L", "limb-hinge", [cx + legX, yAt(0.28), zAt(0.66)], "Front knee hinge", {
        parentMarkerId: "m_fsh_L",
        mirrorX: true,
        bendAxis: [1, 0, 0],
      }),
      mk("m_fpaw_L", "front_paw.L", "limb-tip", [cx + legX, yAt(0.04), zAt(0.70)], "Front ground-contact paw", {
        parentMarkerId: "m_fknee_L",
        mirrorX: true,
      }),
      mk("m_hhip_L", "hind_hip.L", "limb-shoulder", [cx + legX, yAt(0.52), zAt(0.28)], "Hind hip drive", {
        parentMarkerId: "m_pelvis",
        mirrorX: true,
      }),
      mk("m_hhock_L", "hind_hock.L", "limb-hinge", [cx + legX, yAt(0.28), zAt(0.22)], "Hind hock hinge", {
        parentMarkerId: "m_hhip_L",
        mirrorX: true,
        bendAxis: [1, 0, 0],
      }),
      mk("m_hpaw_L", "hind_paw.L", "limb-tip", [cx + legX, yAt(0.04), zAt(0.26)], "Hind ground-contact paw", {
        parentMarkerId: "m_hhock_L",
        mirrorX: true,
      }),
      mk("m_tail", "tail_tip", "tail-chain", [cx, yAt(0.64), zAt(0.02)], "4-segment quadruped tail balance chain", {
        parentMarkerId: "m_pelvis",
        chainSegments: 4,
        springiness: 0.5,
      }),
    ];
  }

  if (archetype === "arachnid") {
    const lx = Math.max(0.1, W * 0.44);
    return [
      mk("m_root", "thorax", "root-pelvis", [cx, yAt(0.45), cz], "Central cephalothorax root"),
      mk("m_head", "mandibles", "head", [cx, yAt(0.48), zAt(0.84)], "Front sensory/pincer head", { parentMarkerId: "m_root" }),
      mk("m_leg1_L", "front_leg.L", "limb-hinge", [cx + lx, yAt(0.08), zAt(0.74)], "2-bone front walking leg", {
        parentMarkerId: "m_root",
        mirrorX: true,
        chainSegments: 2,
      }),
      mk("m_leg2_L", "mid_leg.L", "limb-hinge", [cx + lx * 1.05, yAt(0.08), cz], "2-bone middle walking leg", {
        parentMarkerId: "m_root",
        mirrorX: true,
        chainSegments: 2,
      }),
      mk("m_leg3_L", "rear_leg.L", "limb-hinge", [cx + lx, yAt(0.08), zAt(0.26)], "2-bone rear walking leg", {
        parentMarkerId: "m_root",
        mirrorX: true,
        chainSegments: 2,
      }),
      mk("m_tail", "stinger_tail", "tail-chain", [cx, yAt(0.88), zAt(0.16)], "4-segment curved scorpion/arachnid tail", {
        parentMarkerId: "m_root",
        chainSegments: 4,
      }),
    ];
  }

  // Default: Detailed Biped / Humanoid with spine segments, jaw, fingers, and knees!
  // Check for named sub-meshes (e.g. ArmL, LegL, Head, Torso in blocky/low-poly game models) for pinpoint joint placement!
  const findPartBounds = (re: RegExp) => {
    const matched = project.meshes.filter((m) => m.visible && re.test(m.name));
    return matched.length > 0 ? computeMeshesBounds3D(matched) : null;
  };
  const armBounds = findPartBounds(/arm[._-]?l|left[._-]?arm/i);
  const legBounds = findPartBounds(/leg[._-]?l|left[._-]?leg/i);
  const headBounds = findPartBounds(/head|skull|helmet/i);

  let shPos: Vec3_3D;
  let elPos: Vec3_3D;
  let wrPos: Vec3_3D;
  let fnPos: Vec3_3D;

  if (armBounds) {
    const ax = armBounds.center[0];
    const az = armBounds.center[2];
    const ah = Math.max(0.05, armBounds.size[1]);
    const aw = Math.max(0.05, armBounds.size[0]);
    if (ah >= aw) {
      // Vertical / A-pose hanging arm!
      shPos = [ax, armBounds.max[1] - ah * 0.12, az];
      elPos = [ax, armBounds.center[1], az - D * 0.02];
      wrPos = [ax, armBounds.min[1] + ah * 0.18, az];
      fnPos = [ax, armBounds.min[1] + ah * 0.02, az + D * 0.03];
    } else {
      // Horizontal T-pose arm!
      shPos = [armBounds.min[0] + aw * 0.1, armBounds.center[1], az];
      elPos = [armBounds.center[0], armBounds.center[1], az - D * 0.02];
      wrPos = [armBounds.max[0] - aw * 0.18, armBounds.center[1], az];
      fnPos = [armBounds.max[0], armBounds.center[1], az + D * 0.03];
    }
  } else {
    let armMaxX = cx + W * 0.42;
    let armWristY = yAt(0.48);
    for (const m of project.meshes) {
      if (!m.visible) continue;
      const mat = mat4FromTRS3D(m.transform.translation, m.transform.rotation, m.transform.scale);
      for (let i = 0; i + 2 < m.positions.length; i += 3) {
        const wp = mat4TransformPoint3D(mat, [m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!]);
        if (wp[1] > yAt(0.35) && wp[1] < yAt(0.82) && wp[0] > armMaxX) {
          armMaxX = wp[0];
          armWristY = wp[1];
        }
      }
    }
    const shX = cx + Math.max(0.06, (armMaxX - cx) * 0.42);
    const elX = cx + Math.max(0.09, (armMaxX - cx) * 0.68);
    const wrX = cx + Math.max(0.11, (armMaxX - cx) * 0.88);
    const shY = yAt(0.73);
    shPos = [shX, shY, cz];
    elPos = [elX, (shY + armWristY) * 0.5, cz - D * 0.04];
    wrPos = [wrX, armWristY, cz];
    fnPos = [armMaxX, armWristY - H * 0.04, cz + D * 0.04];
  }

  const hipX = legBounds ? legBounds.center[0] : cx + Math.max(0.05, W * 0.16);
  const hipY = legBounds ? legBounds.max[1] - legBounds.size[1] * 0.08 : yAt(0.44);
  const kneeY = legBounds ? legBounds.center[1] : yAt(0.25);
  const ankleY = legBounds ? legBounds.min[1] + legBounds.size[1] * 0.12 : yAt(0.06);
  const toeY = legBounds ? legBounds.min[1] + legBounds.size[1] * 0.03 : yAt(0.02);
  const neckY = headBounds ? headBounds.min[1] : yAt(0.78);
  const headY = headBounds ? headBounds.center[1] : yAt(0.90);

  return [
    mk("m_pelvis", "pelvis", "root-pelvis", [cx, hipY + H * 0.03, cz], "Center of mass, hip sway & ground-lock root"),
    mk("m_chest", "chest", "chest", [cx, (hipY + neckY) * 0.55, cz], "2-bone flexible spine & ribcage breathing", {
      parentMarkerId: "m_pelvis",
      chainSegments: 2,
    }),
    mk("m_neck", "neck", "neck", [cx, neckY, cz], "Neck twist & pitch pivot", { parentMarkerId: "m_chest" }),
    mk("m_head", "head", "head", [cx, headY, cz], "Head look & expression orientation", { parentMarkerId: "m_neck" }),
    mk("m_jaw", "jaw", "jaw-hinge", [cx, neckY + (headY - neckY) * 0.35, cz + D * 0.22], "Speech & bite jaw hinge", {
      parentMarkerId: "m_head",
      bendAxis: [1, 0, 0],
      falloffRadius: 0.45,
    }),
    mk("m_shoulder_L", "shoulder.L", "limb-shoulder", shPos, "Clavicle & upper-arm ball joint", {
      parentMarkerId: "m_chest",
      mirrorX: true,
    }),
    mk("m_elbow_L", "elbow.L", "limb-hinge", elPos, "Forearm elbow hinge bending forward", {
      parentMarkerId: "m_shoulder_L",
      mirrorX: true,
      bendAxis: [0, 1, 0],
    }),
    mk("m_wrist_L", "wrist.L", "limb-wrist-ankle", wrPos, "Wrist twist & hand socket", {
      parentMarkerId: "m_elbow_L",
      mirrorX: true,
      falloffRadius: 0.65,
    }),
    mk("m_fingers_L", "fingers.L", "finger-chain", fnPos, "Delicate 2-bone articulated fingers grip chain", {
      parentMarkerId: "m_wrist_L",
      mirrorX: true,
      chainSegments: 2,
      falloffRadius: 0.45,
    }),
    mk("m_hip_L", "hip.L", "limb-shoulder", [hipX, hipY, cz], "Upper thigh stride ball joint", {
      parentMarkerId: "m_pelvis",
      mirrorX: true,
    }),
    mk("m_knee_L", "knee.L", "limb-hinge", [hipX, kneeY, cz + D * 0.03], "Knee hinge bending backward (-X/+X)", {
      parentMarkerId: "m_hip_L",
      mirrorX: true,
      bendAxis: [1, 0, 0],
    }),
    mk("m_ankle_L", "ankle.L", "limb-wrist-ankle", [hipX, ankleY, cz], "Ankle roll & foot plant IK target", {
      parentMarkerId: "m_knee_L",
      mirrorX: true,
    }),
    mk("m_toe_L", "toe.L", "limb-tip", [hipX, toeY, cz + D * 0.16], "Forefoot toe push-off joint", {
      parentMarkerId: "m_ankle_L",
      mirrorX: true,
      falloffRadius: 0.55,
    }),
  ];
}

// ---------- 2. Delicate Skeleton Builder from Semantic Markers ----------

function mirrorNameRight(name: string): string {
  if (/\.L$/i.test(name)) return name.replace(/\.L$/i, ".R");
  if (/_L$/i.test(name)) return name.replace(/_L$/i, "_R");
  if (/Left/i.test(name)) return name.replace(/Left/i, "Right");
  return `${name}.R`;
}

function expandMirroredMarkers(markers: SemanticMarker3D[], centerX = 0): SemanticMarker3D[] {
  const expanded: SemanticMarker3D[] = markers.map((m) => ({ ...m }));
  const existingNames = new Set(expanded.map((m) => m.name.toLowerCase()));
  const mirrorIdMap = new Map<string, string>();

  for (const m of markers) {
    if (!m.mirrorX) continue;
    const rName = mirrorNameRight(m.name);
    if (existingNames.has(rName.toLowerCase())) continue;
    const rId = `${m.id}_R`;
    mirrorIdMap.set(m.id, rId);
  }

  for (const m of markers) {
    const rId = mirrorIdMap.get(m.id);
    if (!rId) continue;
    const rParent = m.parentMarkerId ? (mirrorIdMap.get(m.parentMarkerId) ?? m.parentMarkerId) : null;
    const mirroredX = centerX - (m.position[0] - centerX);
    expanded.push({
      ...m,
      id: rId,
      name: mirrorNameRight(m.name),
      position: [mirroredX, m.position[1], m.position[2]],
      parentMarkerId: rParent,
      mirrorX: false,
    });
  }
  return expanded;
}

function inferParentMarker(m: SemanticMarker3D, all: SemanticMarker3D[]): SemanticMarker3D | null {
  if (m.parentMarkerId) {
    const explicit = all.find((x) => x.id === m.parentMarkerId);
    if (explicit && explicit.id !== m.id) return explicit;
  }
  if (m.role === "root-pelvis") return null;

  const preferredRoles: Record<MarkerRole3D, MarkerRole3D[]> = {
    "root-pelvis": [],
    "spine-chain": ["root-pelvis"],
    chest: ["spine-chain", "root-pelvis"],
    neck: ["chest", "spine-chain", "root-pelvis"],
    head: ["neck", "chest", "root-pelvis"],
    "jaw-hinge": ["head"],
    "eye-look": ["head"],
    "ear-spring": ["head"],
    "limb-shoulder": ["chest", "root-pelvis"],
    "limb-hinge": ["limb-shoulder", "root-pelvis"],
    "limb-wrist-ankle": ["limb-hinge", "limb-shoulder"],
    "limb-tip": ["limb-wrist-ankle", "limb-hinge", "spine-chain", "root-pelvis"],
    "finger-chain": ["limb-wrist-ankle", "limb-hinge"],
    "tail-chain": ["root-pelvis", "spine-chain"],
    "wing-chain": ["chest", "spine-chain", "root-pelvis"],
    "attachment-socket": ["limb-wrist-ankle", "head", "chest", "root-pelvis"],
  };

  const prefs = preferredRoles[m.role] ?? ["root-pelvis"];
  const sameSide = (cand: SemanticMarker3D) => {
    if (/\.(L|R)$/i.test(m.name) && /\.(L|R)$/i.test(cand.name)) {
      return m.name.slice(-2).toLowerCase() === cand.name.slice(-2).toLowerCase();
    }
    return true;
  };

  for (const role of prefs) {
    const cands = all.filter((c) => c.id !== m.id && c.role === role && sameSide(c));
    if (cands.length > 0) {
      cands.sort((a, b) => vec3Dist(m.position, a.position) - vec3Dist(m.position, b.position));
      return cands[0]!;
    }
  }
  const roots = all.filter((c) => c.id !== m.id && c.role === "root-pelvis");
  return roots[0] ?? null;
}

export interface BuildRigResult3D {
  skeleton: Skeleton3D;
  skinnedMeshes: MeshObject3D[];
  summary: string;
}

export function buildRigFromMarkers3D(
  project: Project3D,
  opts: { smoothSkinPasses?: number; defaultBoneRadius?: number } = {},
): BuildRigResult3D {
  const bounds = computeMeshesBounds3D(project.meshes);
  const baseRadius = opts.defaultBoneRadius ?? Math.max(0.06, bounds.radius * 0.22);
  const rawMarkers = project.markers.length > 0 ? project.markers : autoSuggestMarkers3D(project, "biped");
  const expanded = expandMirroredMarkers(rawMarkers, bounds.center[0]);

  // Topological sort from root(s) outward so parent bones always exist before children
  const parentOf = new Map<string, SemanticMarker3D | null>();
  for (const m of expanded) parentOf.set(m.id, inferParentMarker(m, expanded));

  const ordered: SemanticMarker3D[] = [];
  const visited = new Set<string>();
  const visit = (m: SemanticMarker3D, stack: Set<string>) => {
    if (visited.has(m.id) || stack.has(m.id)) return;
    stack.add(m.id);
    const p = parentOf.get(m.id);
    if (p) visit(p, stack);
    stack.delete(m.id);
    visited.add(m.id);
    ordered.push(m);
  };
  for (const m of expanded) visit(m, new Set());

  const bones: Bone3D[] = [];
  const terminalBoneIdForMarker = new Map<string, string>();
  const worldMatByBoneId = new Map<string, Float32Array>();

  const addBone = (
    name: string,
    parentBoneId: string | null,
    head: Vec3_3D,
    tail: Vec3_3D,
    marker: SemanticMarker3D,
  ): Bone3D => {
    const id = newId("bon");
    const parentWorld = parentBoneId ? (worldMatByBoneId.get(parentBoneId) ?? mat4Identity3D()) : mat4Identity3D();
    const invParent = mat4Invert3D(parentWorld);
    const localHead = mat4TransformPoint3D(invParent, head);
    // Rest rotation = identity in world orientation (keeps Euler X/Y/Z intuitive for both AI and humans!)
    const restLocal = {
      translation: localHead,
      rotation: quatIdentity3D(),
      scale: [1, 1, 1] as Vec3_3D,
    };
    const localMat = mat4FromTRS3D(restLocal.translation, restLocal.rotation, restLocal.scale);
    const worldMat = mat4Multiply3D(parentWorld, localMat);
    worldMatByBoneId.set(id, worldMat);

    const bone: Bone3D = {
      id,
      name,
      parentId: parentBoneId,
      role: marker.role,
      functionNote: marker.functionNote,
      head,
      tail,
      restLocal,
      inverseBindMatrix: mat4Invert3D(worldMat),
      falloffRadius: baseRadius * (marker.falloffRadius ?? 1.0),
      ...(marker.bendAxis ? { bendAxis: marker.bendAxis } : {}),
      ...(marker.limitsDeg ? { limitsDeg: marker.limitsDeg } : {}),
      springiness: marker.springiness ?? 0,
      sourceMarkerId: marker.id,
    };
    bones.push(bone);
    return bone;
  };

  for (const m of ordered) {
    const parentMarker = parentOf.get(m.id);
    if (!parentMarker) {
      // Root bone: head at marker, tail pointing slightly toward first child or +Y
      const firstChild = ordered.find((c) => parentOf.get(c.id)?.id === m.id);
      const tail: Vec3_3D = firstChild
        ? vec3Lerp(m.position, firstChild.position, 0.35)
        : [m.position[0], m.position[1] + Math.max(0.08, bounds.size[1] * 0.1), m.position[2]];
      const rootBone = addBone(m.name, null, m.position, tail, m);
      terminalBoneIdForMarker.set(m.id, rootBone.id);
      continue;
    }

    let curParentBoneId = terminalBoneIdForMarker.get(parentMarker.id) ?? bones[0]?.id ?? null;
    const segs = clamp3D(Math.round(m.chainSegments ?? 1), 1, 12);
    const startPos = parentMarker.position;
    const endPos = m.position;

    if (segs === 1) {
      // Single bone spanning from parentMarker -> this marker, OR starting at this marker for leaf hinges like jaw/eyes
      const isOffsetHinge = m.role === "jaw-hinge" || m.role === "eye-look" || m.role === "attachment-socket";
      const head = isOffsetHinge ? endPos : startPos;
      const dir = vec3Sub(endPos, startPos);
      const tail: Vec3_3D = isOffsetHinge
        ? vec3Add(endPos, vec3Scale(vec3Len(dir) > 1e-4 ? vec3Normalize(dir) : [0, 0, 1], Math.max(0.05, bounds.radius * 0.12)))
        : endPos;
      const b = addBone(m.name, curParentBoneId, head, tail, m);
      terminalBoneIdForMarker.set(m.id, b.id);
    } else {
      // Subdivide span into N delicate articulated chain bones (e.g. spine_1..2, tail_1..6, fingers_1..2)!
      const baseStem = m.name.replace(/\.(L|R)$/i, "");
      const sideSuffix = /\.(L|R)$/i.exec(m.name)?.[0] ?? "";
      for (let s = 0; s < segs; s++) {
        const t0 = s / segs;
        const t1 = (s + 1) / segs;
        const head = vec3Lerp(startPos, endPos, t0);
        const tail = vec3Lerp(startPos, endPos, t1);
        const subName = `${baseStem}_${s + 1}${sideSuffix}`;
        const b = addBone(subName, curParentBoneId, head, tail, m);
        curParentBoneId = b.id;
      }
      terminalBoneIdForMarker.set(m.id, curParentBoneId!);
    }
  }

  const skeleton: Skeleton3D = {
    name: `${project.name} Rig`,
    bones,
  };

  const smoothPasses = opts.smoothSkinPasses ?? 3;
  const skinnedMeshes = project.meshes.map((mesh) =>
    mesh.visible ? computeSmoothSkinWeights3D(mesh, skeleton, smoothPasses) : mesh,
  );

  return {
    skeleton,
    skinnedMeshes,
    summary: `Built delicate rig "${skeleton.name}" with ${bones.length} bones from ${rawMarkers.length} semantic markers (${expanded.length} incl. mirrored) and smooth-skinned ${skinnedMeshes.length} mesh(es).`,
  };
}

// ---------- 3. Volumetric Capsule + Laplacian Smooth Skinning ----------

export function computeSmoothSkinWeights3D(
  mesh: MeshObject3D,
  skeleton: Skeleton3D,
  smoothPasses = 3,
): MeshObject3D {
  const vCount = mesh.positions.length / 3;
  const bCount = skeleton.bones.length;
  if (vCount === 0 || bCount === 0) return mesh;

  const meshWorld = mat4FromTRS3D(mesh.transform.translation, mesh.transform.rotation, mesh.transform.scale);
  let dense = new Float32Array(vCount * bCount);

  // Part-aware bone mask: prevents separate limb meshes (e.g. ArmL touching Torso in A-pose) from cross-bleeding!
  const allowedBones = new Uint8Array(bCount).fill(1);
  const mn = mesh.name.toLowerCase();
  const filterPart = (boneTest: (bn: string, role: MarkerRole3D) => boolean) => {
    const mask = new Uint8Array(bCount);
    let hits = 0;
    for (let b = 0; b < bCount; b++) {
      const bone = skeleton.bones[b]!;
      if (boneTest(bone.name.toLowerCase(), bone.role)) {
        mask[b] = 1;
        hits++;
      }
    }
    if (hits > 0) allowedBones.set(mask);
  };

  if (/(^|[^a-z])arm[._-]?l|left[._-]?arm|hand[._-]?l/i.test(mn)) {
    filterPart((bn) => /\.(l)$/i.test(bn) && /shoulder|elbow|wrist|finger|arm|hand/.test(bn));
  } else if (/(^|[^a-z])arm[._-]?r|right[._-]?arm|hand[._-]?r/i.test(mn)) {
    filterPart((bn) => /\.(r)$/i.test(bn) && /shoulder|elbow|wrist|finger|arm|hand/.test(bn));
  } else if (/(^|[^a-z])leg[._-]?l|left[._-]?leg|foot[._-]?l/i.test(mn)) {
    filterPart((bn) => /\.(l)$/i.test(bn) && /hip|knee|ankle|toe|leg|foot/.test(bn));
  } else if (/(^|[^a-z])leg[._-]?r|right[._-]?leg|foot[._-]?r/i.test(mn)) {
    filterPart((bn) => /\.(r)$/i.test(bn) && /hip|knee|ankle|toe|leg|foot/.test(bn));
  } else if (/^head|helmet|visor|skull/i.test(mn)) {
    filterPart((bn, role) => role === "head" || role === "neck" || role === "jaw-hinge" || role === "ear-spring" || role === "eye-look");
  } else if (/^torso|chest|body/i.test(mn) && !/serpent|dragon/i.test(mn)) {
    filterPart((_, role) => role === "root-pelvis" || role === "spine-chain" || role === "chest" || role === "neck");
  } else if (/wing.*left|wing[._-]?l/i.test(mn)) {
    filterPart((bn, role) => role === "wing-chain" && /\.l$/i.test(bn));
  } else if (/wing.*right|wing[._-]?r/i.test(mn)) {
    filterPart((bn, role) => role === "wing-chain" && /\.r$/i.test(bn));
  }

  for (let v = 0; v < vCount; v++) {
    const wp = mat4TransformPoint3D(meshWorld, [
      mesh.positions[v * 3]!,
      mesh.positions[v * 3 + 1]!,
      mesh.positions[v * 3 + 2]!,
    ]);
    let rowSum = 0;
    for (let b = 0; b < bCount; b++) {
      if (!allowedBones[b]) continue;
      const bone = skeleton.bones[b]!;
      const { dist } = pointToSegmentDist3D(wp, bone.head, bone.tail);
      const r = Math.max(0.02, bone.falloffRadius);
      // Smooth heat-like inverse kernel
      const normD = dist / r;
      const w = normD > 4.5 ? 0 : 1 / Math.pow(normD + 0.06, 3.6);
      dense[v * bCount + b] = w;
      rowSum += w;
    }
    if (rowSum <= 1e-12) {
      // Fallback to nearest allowed bone
      let bestB = 0;
      let bestD = Infinity;
      for (let b = 0; b < bCount; b++) {
        if (!allowedBones[b]) continue;
        const bone = skeleton.bones[b]!;
        const { dist } = pointToSegmentDist3D(wp, bone.head, bone.tail);
        if (dist < bestD) {
          bestD = dist;
          bestB = b;
        }
      }
      dense[v * bCount + bestB] = 1;
    } else {
      const inv = 1 / rowSum;
      for (let b = 0; b < bCount; b++) dense[v * bCount + b] = dense[v * bCount + b]! * inv;
    }
  }

  // Laplacian smoothing across mesh vertex adjacency for silky organic joint creases
  if (smoothPasses > 0 && vCount <= 25000) {
    const adj = buildVertexAdjacency3D(vCount, mesh.indices);
    const nextDense = new Float32Array(vCount * bCount);
    const blend = 0.42;
    for (let pass = 0; pass < smoothPasses; pass++) {
      for (let v = 0; v < vCount; v++) {
        const nbrs = adj[v]!;
        if (nbrs.length === 0) {
          for (let b = 0; b < bCount; b++) nextDense[v * bCount + b] = dense[v * bCount + b]!;
          continue;
        }
        const invN = 1 / nbrs.length;
        for (let b = 0; b < bCount; b++) {
          let avg = 0;
          for (const nb of nbrs) avg += dense[nb * bCount + b]!;
          avg *= invN;
          nextDense[v * bCount + b] = dense[v * bCount + b]! * (1 - blend) + avg * blend;
        }
      }
      dense = new Float32Array(nextDense);
    }
  }

  // Keep top-4 bone influences per vertex, normalized strictly to sum = 1.0
  const joints = new Uint16Array(vCount * 4);
  const weights = new Float32Array(vCount * 4);
  const pairs: Array<[number, number]> = [];

  for (let v = 0; v < vCount; v++) {
    pairs.length = 0;
    for (let b = 0; b < bCount; b++) {
      const w = dense[v * bCount + b]!;
      if (w > 1e-5) pairs.push([b, w]);
    }
    pairs.sort((a, b) => b[1] - a[1]);
    const top = pairs.slice(0, 4);
    let sum = 0;
    for (const [, w] of top) sum += w;
    if (sum <= 1e-9) {
      joints[v * 4] = 0;
      weights[v * 4] = 1;
    } else {
      for (let k = 0; k < 4; k++) {
        const item = top[k];
        joints[v * 4 + k] = item ? item[0] : 0;
        weights[v * 4 + k] = item ? item[1] / sum : 0;
      }
    }
  }

  return {
    ...mesh,
    joints,
    weights,
  };
}

// ---------- 4. Skeleton Pose Evaluation, Linear Blend Skinning & IK ----------

export interface EvaluatedSkeleton3D {
  worldMatrices: Float32Array[];
  skinMatrices: Float32Array[];
  boneEndpoints: Array<{ head: Vec3_3D; tail: Vec3_3D; bone: Bone3D }>;
}

function sampleBoneTrack(track: BoneTrack3D, time: number): { translation?: Vec3_3D; rotationQuat?: Quat3D; scale?: Vec3_3D } {
  const kfs = track.keyframes;
  if (kfs.length === 0) return {};
  if (kfs.length === 1 || time <= kfs[0]!.time) return kfs[0]!;
  const last = kfs[kfs.length - 1]!;
  if (time >= last.time) return last;

  let i = 0;
  while (i + 1 < kfs.length && kfs[i + 1]!.time < time) i++;
  const a = kfs[i]!;
  const b = kfs[i + 1]!;
  const t = clamp3D((time - a.time) / Math.max(1e-5, b.time - a.time), 0, 1);

  const out: { translation?: Vec3_3D; rotationQuat?: Quat3D; scale?: Vec3_3D } = {};
  if (a.translation || b.translation) {
    out.translation = vec3Lerp(a.translation ?? [0, 0, 0], b.translation ?? [0, 0, 0], t);
  }
  if (a.rotationQuat || b.rotationQuat) {
    out.rotationQuat = quatSlerp3D(a.rotationQuat ?? quatIdentity3D(), b.rotationQuat ?? quatIdentity3D(), t);
  }
  if (a.scale || b.scale) {
    out.scale = vec3Lerp(a.scale ?? [1, 1, 1], b.scale ?? [1, 1, 1], t);
  }
  return out;
}

export function evaluateSkeletonPose3D(
  project: Project3D,
  clip?: AnimClip3D | null,
  timeSec = 0,
): EvaluatedSkeleton3D | null {
  const skel = project.skeleton;
  if (!skel || skel.bones.length === 0) return null;

  const evalTime =
    clip && clip.durationSec > 0
      ? clip.loop
        ? ((timeSec % clip.durationSec) + clip.durationSec) % clip.durationSec
        : clamp3D(timeSec, 0, clip.durationSec)
      : 0;

  const trackByBoneId = new Map<string, BoneTrack3D>();
  if (clip) {
    for (const trk of clip.tracks) {
      trackByBoneId.set(trk.boneId, trk);
    }
  }

  const indexById = new Map<string, number>();
  skel.bones.forEach((b, idx) => indexById.set(b.id, idx));

  const worldMatrices: Float32Array[] = new Array(skel.bones.length);
  const skinMatrices: Float32Array[] = new Array(skel.bones.length);
  const boneEndpoints: Array<{ head: Vec3_3D; tail: Vec3_3D; bone: Bone3D }> = new Array(skel.bones.length);

  for (let i = 0; i < skel.bones.length; i++) {
    const bone = skel.bones[i]!;
    const trk = trackByBoneId.get(bone.id) ?? clip?.tracks.find((t) => t.boneName === bone.name);
    const sampled = trk ? sampleBoneTrack(trk, evalTime) : {};
    const eulerDelta = project.poseEulerDeg[bone.id];
    const transDelta = project.poseTranslation[bone.id];

    let rot = bone.restLocal.rotation;
    if (sampled.rotationQuat) rot = quatMultiply3D(rot, sampled.rotationQuat);
    if (eulerDelta) rot = quatMultiply3D(rot, quatFromEulerDeg3D(eulerDelta));

    let trans = bone.restLocal.translation;
    if (sampled.translation) trans = vec3Add(trans, sampled.translation);
    if (transDelta) trans = vec3Add(trans, transDelta);

    const scl = sampled.scale ?? bone.restLocal.scale;
    const localMat = mat4FromTRS3D(trans, rot, scl);
    const pIdx = bone.parentId ? indexById.get(bone.parentId) : undefined;
    const parentWorld = pIdx !== undefined ? (worldMatrices[pIdx] ?? mat4Identity3D()) : mat4Identity3D();
    const worldMat = mat4Multiply3D(parentWorld, localMat);
    const skinMat = mat4Multiply3D(worldMat, bone.inverseBindMatrix);

    worldMatrices[i] = worldMat;
    skinMatrices[i] = skinMat;
    boneEndpoints[i] = {
      head: mat4TransformPoint3D(skinMat, bone.head),
      tail: mat4TransformPoint3D(skinMat, bone.tail),
      bone,
    };
  }

  return { worldMatrices, skinMatrices, boneEndpoints };
}

export function deformMeshSkinned3D(
  mesh: MeshObject3D,
  evalSkel: EvaluatedSkeleton3D | null,
): { worldPositions: Float32Array; worldNormals: Float32Array } {
  const vCount = mesh.positions.length / 3;
  const worldPositions = new Float32Array(vCount * 3);
  const worldNormals = new Float32Array(vCount * 3);
  const meshWorld = mat4FromTRS3D(mesh.transform.translation, mesh.transform.rotation, mesh.transform.scale);

  const hasSkin =
    evalSkel !== null &&
    mesh.joints !== undefined &&
    mesh.weights !== undefined &&
    mesh.joints.length === vCount * 4 &&
    mesh.weights.length === vCount * 4;

  if (!hasSkin) {
    for (let i = 0; i < vCount; i++) {
      const wp = mat4TransformPoint3D(meshWorld, [
        mesh.positions[i * 3]!,
        mesh.positions[i * 3 + 1]!,
        mesh.positions[i * 3 + 2]!,
      ]);
      const wn = mat4TransformDir3D(meshWorld, [
        mesh.normals[i * 3] ?? 0,
        mesh.normals[i * 3 + 1] ?? 1,
        mesh.normals[i * 3 + 2] ?? 0,
      ]);
      worldPositions[i * 3] = wp[0];
      worldPositions[i * 3 + 1] = wp[1];
      worldPositions[i * 3 + 2] = wp[2];
      worldNormals[i * 3] = wn[0];
      worldNormals[i * 3 + 1] = wn[1];
      worldNormals[i * 3 + 2] = wn[2];
    }
    return { worldPositions, worldNormals };
  }

  const joints = mesh.joints!;
  const weights = mesh.weights!;
  const skinMats = evalSkel!.skinMatrices;

  for (let i = 0; i < vCount; i++) {
    const restWorldP = mat4TransformPoint3D(meshWorld, [
      mesh.positions[i * 3]!,
      mesh.positions[i * 3 + 1]!,
      mesh.positions[i * 3 + 2]!,
    ]);
    const restWorldN = mat4TransformDir3D(meshWorld, [
      mesh.normals[i * 3] ?? 0,
      mesh.normals[i * 3 + 1] ?? 1,
      mesh.normals[i * 3 + 2] ?? 0,
    ]);

    let px = 0, py = 0, pz = 0;
    let nx = 0, ny = 0, nz = 0;
    let wTotal = 0;
    for (let k = 0; k < 4; k++) {
      const w = weights[i * 4 + k]!;
      if (w <= 1e-6) continue;
      const j = joints[i * 4 + k]!;
      const sm = skinMats[j] ?? skinMats[0]!;
      const tp = mat4TransformPoint3D(sm, restWorldP);
      const tn = mat4TransformDir3D(sm, restWorldN);
      px += tp[0] * w; py += tp[1] * w; pz += tp[2] * w;
      nx += tn[0] * w; ny += tn[1] * w; nz += tn[2] * w;
      wTotal += w;
    }
    if (wTotal <= 1e-6) {
      worldPositions[i * 3] = restWorldP[0];
      worldPositions[i * 3 + 1] = restWorldP[1];
      worldPositions[i * 3 + 2] = restWorldP[2];
      worldNormals[i * 3] = restWorldN[0];
      worldNormals[i * 3 + 1] = restWorldN[1];
      worldNormals[i * 3 + 2] = restWorldN[2];
    } else {
      worldPositions[i * 3] = px;
      worldPositions[i * 3 + 1] = py;
      worldPositions[i * 3 + 2] = pz;
      const nl = Math.hypot(nx, ny, nz) || 1;
      worldNormals[i * 3] = nx / nl;
      worldNormals[i * 3 + 1] = ny / nl;
      worldNormals[i * 3 + 2] = nz / nl;
    }
  }
  return { worldPositions, worldNormals };
}

function quatToApproxEulerDeg(q: Quat3D): Vec3_3D {
  const [x, y, z, w] = q;
  const sinrCosp = 2 * (w * x + y * z);
  const cosrCosp = 1 - 2 * (x * x + y * y);
  const rx = Math.atan2(sinrCosp, cosrCosp);

  const sinp = 2 * (w * y - z * x);
  const ry = Math.abs(sinp) >= 1 ? Math.sign(sinp) * (Math.PI / 2) : Math.asin(sinp);

  const sinyCosp = 2 * (w * z + x * y);
  const cosyCosp = 1 - 2 * (y * y + z * z);
  const rz = Math.atan2(sinyCosp, cosyCosp);

  return [rx * RAD2DEG_3D, ry * RAD2DEG_3D, rz * RAD2DEG_3D];
}

/**
 * FABRIK Multi-Bone IK Solver: solves a chain ending at `endBoneName` (length `chainLength` bones)
 * to reach `targetWorld`, returning updated Euler degree overrides for `project.poseEulerDeg`.
 */
export function solveChainFABRIK3D(
  project: Project3D,
  endBoneNameOrId: string,
  targetWorld: Vec3_3D,
  chainLength = 2,
  iterations = 10,
): Record<string, Vec3_3D> {
  const skel = project.skeleton;
  if (!skel) return project.poseEulerDeg;
  const endBone = skel.bones.find((b) => b.id === endBoneNameOrId || b.name.toLowerCase() === endBoneNameOrId.toLowerCase());
  if (!endBone) return project.poseEulerDeg;

  // Collect chain from root-most ancestor in chain down to endBone
  const chain: Bone3D[] = [];
  let cur: Bone3D | undefined = endBone;
  while (cur && chain.length < Math.max(1, chainLength)) {
    chain.unshift(cur);
    cur = cur.parentId ? skel.bones.find((b) => b.id === cur!.parentId) : undefined;
  }
  if (chain.length === 0) return project.poseEulerDeg;

  // Joint positions p[0..N] where p[k] = chain[k].head and p[N] = endBone.tail
  const pts: Vec3_3D[] = chain.map((b) => [...b.head] as Vec3_3D);
  pts.push([...endBone.tail] as Vec3_3D);
  const restDirs: Vec3_3D[] = chain.map((b) => vec3Normalize(vec3Sub(b.tail, b.head)));
  const lengths = chain.map((b) => Math.max(1e-4, vec3Dist(b.head, b.tail)));
  const rootOrigin: Vec3_3D = [...pts[0]!] as Vec3_3D;

  for (let it = 0; it < iterations; it++) {
    // Backward reaching: pin tip to target
    pts[pts.length - 1] = [...targetWorld];
    for (let i = chain.length - 1; i >= 0; i--) {
      const dir = vec3Normalize(vec3Sub(pts[i]!, pts[i + 1]!));
      pts[i] = vec3Add(pts[i + 1]!, vec3Scale(dir, lengths[i]!));
    }
    // Forward reaching: pin root back to rootOrigin
    pts[0] = [...rootOrigin];
    for (let i = 0; i < chain.length; i++) {
      const dir = vec3Normalize(vec3Sub(pts[i + 1]!, pts[i]!));
      pts[i + 1] = vec3Add(pts[i]!, vec3Scale(dir, lengths[i]!));
    }
  }

  // Convert solved world directions into local delta rotations
  const nextEuler: Record<string, Vec3_3D> = { ...project.poseEulerDeg };
  let parentWorldQuat: Quat3D = quatIdentity3D();
  for (let i = 0; i < chain.length; i++) {
    const bone = chain[i]!;
    const desiredDirWorld = vec3Normalize(vec3Sub(pts[i + 1]!, pts[i]!));
    const worldRot = quatFromUnitVectors3D(restDirs[i]!, desiredDirWorld);
    const localRot = quatMultiply3D(quatConjugate3D(parentWorldQuat), worldRot);
    nextEuler[bone.id] = quatToApproxEulerDeg(localRot);
    parentWorldQuat = worldRot;
  }
  return nextEuler;
}

// ---------- 5. Role-Driven Procedural Animation Generator ----------

export function generateProceduralClip3D(
  skeleton: Skeleton3D,
  preset: ProceduralAnimPreset3D,
  durationSec = 1.2,
  fps = 24,
): AnimClip3D {
  const steps = Math.max(8, Math.round(durationSec * fps));
  const tracks: BoneTrack3D[] = [];

  for (const bone of skeleton.bones) {
    const nameL = bone.name.toLowerCase();
    const isLeft = /\.l$|_l$|left/i.test(bone.name);
    const isRight = /\.r$|_r$|right/i.test(bone.name);
    const sideSign = isLeft ? 1 : isRight ? -1 : 0;
    const sidePhase = isRight ? Math.PI : 0;
    const chainMatch = /_(\d+)(\.[lr])?$/i.exec(bone.name);
    const chainIdx = chainMatch ? Math.max(0, Number(chainMatch[1]) - 1) : 0;

    const keyframes: BoneKeyframe3D[] = [];
    let hasMotion = false;

    for (let s = 0; s <= steps; s++) {
      const time = (s / steps) * durationSec;
      const phase = (s / steps) * Math.PI * 2;
      let ex = 0, ey = 0, ez = 0;
      let tx = 0, ty = 0, tz = 0;

      if (preset === "idle-breathe") {
        if (bone.role === "root-pelvis") {
          ty = Math.sin(phase) * 0.015;
        } else if (bone.role === "chest" || bone.role === "spine-chain") {
          ex = Math.sin(phase) * 3.2;
        } else if (bone.role === "head") {
          ex = -Math.sin(phase) * 2.5;
          ey = Math.sin(phase) * 2.0;
        } else if (bone.role === "limb-shoulder" && /shoulder|arm/i.test(nameL)) {
          ez = sideSign * (Math.sin(phase) * 2.5);
        } else if (bone.role === "tail-chain" || bone.role === "ear-spring" || bone.role === "wing-chain") {
          ey = Math.sin(phase - chainIdx * 0.55) * (6 + chainIdx * 1.5);
        }
      } else if (preset === "walk" || preset === "run") {
        const amp = preset === "run" ? 1.55 : 1.0;
        const p = phase + sidePhase;
        if (bone.role === "root-pelvis") {
          ty = Math.abs(Math.cos(phase)) * 0.045 * amp - 0.02;
          ey = Math.sin(phase) * 5 * amp;
          ex = preset === "run" ? 10 : 3;
        } else if (bone.role === "chest" || bone.role === "spine-chain") {
          ey = -Math.sin(phase) * 6 * amp;
        } else if (bone.role === "head") {
          ey = Math.sin(phase) * 3;
          ex = preset === "run" ? -8 : -2;
        } else if (/hip|leg/i.test(nameL) && bone.role === "limb-shoulder") {
          ex = Math.sin(p) * 32 * amp;
        } else if (/knee/i.test(nameL) && bone.role === "limb-hinge") {
          ex = -Math.max(0, -Math.cos(p)) * 46 * amp;
        } else if (/ankle/i.test(nameL)) {
          ex = Math.sin(p + 0.5) * 14 * amp;
        } else if (/shoulder|arm/i.test(nameL) && bone.role === "limb-shoulder") {
          ex = -Math.sin(p) * 26 * amp;
        } else if (/elbow/i.test(nameL) && bone.role === "limb-hinge") {
          ex = 18 + Math.max(0, -Math.sin(p)) * 24 * amp;
        } else if (bone.role === "tail-chain") {
          ey = Math.sin(phase - chainIdx * 0.5) * 10;
          ex = Math.cos(phase * 2 - chainIdx * 0.4) * 5;
        }
      } else if (preset === "quadruped-gallop") {
        const isFront = /front|fsh|fknee|fpaw|arm/i.test(nameL);
        const legLead = (isRight ? 0.45 : 0) + (isFront ? 0 : Math.PI);
        const p = phase + legLead;
        if (bone.role === "root-pelvis") {
          ty = Math.sin(phase) * 0.06;
          ex = Math.cos(phase) * 10;
        } else if (bone.role === "chest" || bone.role === "spine-chain") {
          ex = -Math.cos(phase) * 12;
        } else if (bone.role === "neck" || bone.role === "head") {
          ex = Math.cos(phase + 0.6) * 8;
        } else if (bone.role === "limb-shoulder") {
          ex = Math.sin(p) * 36;
        } else if (bone.role === "limb-hinge") {
          ex = -Math.max(0, Math.cos(p)) * 42;
        } else if (bone.role === "tail-chain") {
          ex = 12 + Math.sin(phase - chainIdx * 0.5) * 14;
        }
      } else if (preset === "attack-strike") {
        // Anticipation (0..0.35), fast strike (0.35..0.55), recovery (0.55..1.0)
        const u = s / steps;
        const strike =
          u < 0.35
            ? -Math.sin((u / 0.35) * (Math.PI * 0.5)) * 0.7
            : u < 0.58
              ? -0.7 + ((u - 0.35) / 0.23) * 1.7
              : 1.0 * (1 - (u - 0.58) / 0.42);
        if (bone.role === "chest" || bone.role === "spine-chain") {
          ey = strike * 24;
          ex = strike * 10;
        } else if (bone.role === "jaw-hinge") {
          ex = Math.max(0, strike) * 34;
        } else if (isLeft && /shoulder|arm/i.test(nameL)) {
          ex = -strike * 75;
          ey = strike * 22;
        } else if (isLeft && /elbow/i.test(nameL)) {
          ex = 25 - strike * 20;
        }
      } else if (preset === "wave-emote") {
        const outSignX = bone.head[0] >= 0 ? 1 : -1;
        if (isLeft && /shoulder|arm/i.test(nameL)) {
          ez = -outSignX * 118;
          ex = -12;
        } else if (isLeft && /elbow/i.test(nameL)) {
          ez = -outSignX * 18 + Math.sin(phase * 2) * 24;
        } else if (isLeft && (bone.role === "limb-wrist-ankle" || bone.role === "finger-chain")) {
          ez = Math.sin(phase * 2 - chainIdx * 0.4) * 16;
        } else if (bone.role === "head") {
          ez = Math.sin(phase) * 5;
        } else if (bone.role === "root-pelvis") {
          ty = Math.sin(phase) * 0.012;
        }
      } else if (preset === "tail-wing-flow") {
        if (bone.role === "tail-chain" || bone.role === "spine-chain") {
          ey = Math.sin(phase - chainIdx * 0.65) * (14 + chainIdx * 2.5);
          ex = Math.cos(phase - chainIdx * 0.5) * 6;
        } else if (bone.role === "wing-chain") {
          ez = sideSign * Math.sin(phase - chainIdx * 0.55) * (28 + chainIdx * 6);
        } else if (bone.role === "jaw-hinge") {
          ex = Math.max(0, Math.sin(phase)) * 22;
        } else if (bone.role === "root-pelvis") {
          ty = -Math.sin(phase) * 0.04;
        }
      }

      if (Math.abs(ex) > 1e-3 || Math.abs(ey) > 1e-3 || Math.abs(ez) > 1e-3 || Math.abs(tx) > 1e-4 || Math.abs(ty) > 1e-4 || Math.abs(tz) > 1e-4) {
        hasMotion = true;
      }
      keyframes.push({
        time,
        ...(Math.abs(tx) > 1e-5 || Math.abs(ty) > 1e-5 || Math.abs(tz) > 1e-5 ? { translation: [tx, ty, tz] } : {}),
        rotationQuat: quatFromEulerDeg3D([ex, ey, ez]),
      });
    }

    if (hasMotion) {
      tracks.push({
        boneId: bone.id,
        boneName: bone.name,
        keyframes,
      });
    }
  }

  return {
    id: newId("clp"),
    name: preset,
    durationSec,
    fps,
    loop: preset !== "attack-strike",
    tracks,
  };
}

// ---------- 6. Built-in Character / Creature / Weapon Starter Templates ----------

export type StarterTemplate3D = "humanoid-hero" | "dragon-wyrm" | "cyber-blade" | "sculpt-sphere";

export function createStarterProject3D(template: StarterTemplate3D): Project3D {
  if (template === "sculpt-sphere") {
    const proj = createEmptyProject3D("Sculpt Clay Sphere");
    const mat = proj.materials[0]!;
    mat.name = "Sculpt Clay";
    mat.shader = "matcap-clay";
    mat.baseColor = [0.82, 0.56, 0.44, 1];
    const sphere = createPrimitive3D("icosphere", {
      name: "Clay Head",
      materialId: mat.id,
      radius: 0.65,
      subdivisions: 3,
      position: [0, 0.75, 0],
    });
    proj.meshes.push(sphere);
    proj.camera.target = [0, 0.75, 0];
    proj.camera.distance = 2.4;
    return proj;
  }

  if (template === "cyber-blade") {
    const proj = createEmptyProject3D("Cyber Blade");
    const steel = proj.materials[0]!;
    steel.name = "Brushed Titanium";
    steel.shader = "pbr";
    steel.baseColor = [0.76, 0.8, 0.88, 1];
    steel.metallic = 0.85;
    steel.roughness = 0.25;
    steel.proceduralPattern = "brushed-metal";

    const neon = createDefaultMaterial3D("Ember Edge", [0.98, 0.42, 0.18, 1]);
    neon.shader = "toon";
    neon.emissive = [0.95, 0.35, 0.1];
    neon.emissiveIntensity = 0.9;
    proj.materials.push(neon);

    const grip = createPrimitive3D("cylinder", { name: "Grip", materialId: neon.id, radius: 0.055, height: 0.36, position: [0, 0.2, 0] });
    const guard = createPrimitive3D("box", { name: "Guard", materialId: steel.id, size: [0.38, 0.07, 0.12], position: [0, 0.4, 0] });
    const blade = createPrimitive3D("tube", {
      name: "Blade",
      materialId: steel.id,
      radialSegments: 6,
      path: [
        { pos: [0, 0.43, 0], radius: 0.095 },
        { pos: [0, 0.85, 0.01], radius: 0.085 },
        { pos: [0, 1.25, 0.03], radius: 0.065 },
        { pos: [0, 1.52, 0.06], radius: 0.008 },
      ],
    });
    blade.transform.scale = [0.38, 1, 1];
    proj.meshes.push(grip, guard, blade);
    proj.markers = autoSuggestMarkers3D(proj, "weapon-prop");
    const built = buildRigFromMarkers3D(proj);
    proj.skeleton = built.skeleton;
    proj.meshes = built.skinnedMeshes;
    proj.camera.target = [0, 0.8, 0];
    proj.camera.distance = 2.6;
    return proj;
  }

  if (template === "dragon-wyrm") {
    const proj = createEmptyProject3D("Ember Wyrm");
    const scaleMat = proj.materials[0]!;
    scaleMat.name = "Dragon Scales";
    scaleMat.shader = "toon";
    scaleMat.baseColor = [0.86, 0.32, 0.2, 1];
    scaleMat.secondaryPatternColor = [0.42, 0.12, 0.1, 1];
    scaleMat.proceduralPattern = "scales";
    scaleMat.toonSteps = 4;
    scaleMat.outlineWidth = 1.5;

    const hornMat = createDefaultMaterial3D("Ivory Horn", [0.92, 0.88, 0.76, 1]);
    proj.materials.push(hornMat);

    const body = createPrimitive3D("tube", {
      name: "Serpent Body & Tail",
      materialId: scaleMat.id,
      radialSegments: 14,
      path: [
        { pos: [0, 0.2, -0.85], radius: 0.03 },
        { pos: [0, 0.32, -0.5], radius: 0.11 },
        { pos: [0, 0.52, -0.1], radius: 0.22 },
        { pos: [0, 0.65, 0.28], radius: 0.26 },
        { pos: [0, 0.88, 0.52], radius: 0.16 },
        { pos: [0, 1.08, 0.72], radius: 0.14 },
      ],
    });
    const head = subdivideMesh3D(
      createPrimitive3D("box", { name: "Dragon Head", materialId: scaleMat.id, size: [0.28, 0.2, 0.36], subdivisions: 2, position: [0, 1.12, 0.82] }),
      1,
    );
    const jaw = createPrimitive3D("box", { name: "Lower Jaw", materialId: hornMat.id, size: [0.22, 0.08, 0.28], subdivisions: 2, position: [0, 0.99, 0.84] });
    const wingL = createPrimitive3D("box", { name: "Wing Left", materialId: scaleMat.id, size: [0.85, 0.04, 0.42], subdivisions: 3, position: [0.55, 0.82, 0.24] });
    const wingR = createPrimitive3D("box", { name: "Wing Right", materialId: scaleMat.id, size: [0.85, 0.04, 0.42], subdivisions: 3, position: [-0.55, 0.82, 0.24] });

    proj.meshes.push(body, head, jaw, wingL, wingR);
    proj.markers = autoSuggestMarkers3D(proj, "dragon-serpent");
    const built = buildRigFromMarkers3D(proj);
    proj.skeleton = built.skeleton;
    proj.meshes = built.skinnedMeshes;
    proj.animations = [
      generateProceduralClip3D(built.skeleton, "tail-wing-flow", 1.4, 24),
      generateProceduralClip3D(built.skeleton, "attack-strike", 1.0, 24),
      generateProceduralClip3D(built.skeleton, "idle-breathe", 1.6, 24),
    ];
    proj.camera.target = [0, 0.68, 0.1];
    proj.camera.distance = 3.1;
    return proj;
  }

  // Default: Stylized Humanoid Hero
  const proj = createEmptyProject3D("Vanguard Hero");
  const suit = proj.materials[0]!;
  suit.name = "Armor PBR";
  suit.shader = "pbr";
  suit.baseColor = [0.28, 0.36, 0.52, 1];
  suit.metallic = 0.35;
  suit.roughness = 0.42;

  const trim = createDefaultMaterial3D("Ember Trim", [0.95, 0.42, 0.2, 1]);
  trim.emissive = [0.35, 0.12, 0.04];
  const skin = createDefaultMaterial3D("Head Visor", [0.9, 0.85, 0.78, 1]);
  proj.materials.push(trim, skin);

  const torso = createPrimitive3D("capsule", { name: "Torso", materialId: suit.id, radius: 0.2, height: 0.62, position: [0, 0.86, 0] });
  const head = createPrimitive3D("icosphere", { name: "Head", materialId: skin.id, radius: 0.17, subdivisions: 2, position: [0, 1.34, 0] });
  const visor = createPrimitive3D("box", { name: "Visor", materialId: trim.id, size: [0.24, 0.08, 0.12], position: [0, 1.35, 0.12] });
  const armL = createPrimitive3D("capsule", { name: "Arm.L", materialId: suit.id, radius: 0.075, height: 0.56, position: [0.32, 0.86, 0] });
  const armR = createPrimitive3D("capsule", { name: "Arm.R", materialId: suit.id, radius: 0.075, height: 0.56, position: [-0.32, 0.86, 0] });
  const handL = createPrimitive3D("sphere", { name: "Hand.L", materialId: trim.id, radius: 0.08, position: [0.34, 0.54, 0.02] });
  const handR = createPrimitive3D("sphere", { name: "Hand.R", materialId: trim.id, radius: 0.08, position: [-0.34, 0.54, 0.02] });
  const legL = createPrimitive3D("capsule", { name: "Leg.L", materialId: suit.id, radius: 0.09, height: 0.6, position: [0.12, 0.32, 0] });
  const legR = createPrimitive3D("capsule", { name: "Leg.R", materialId: suit.id, radius: 0.09, height: 0.6, position: [-0.12, 0.32, 0] });

  proj.meshes.push(torso, head, visor, armL, armR, handL, handR, legL, legR);
  proj.markers = autoSuggestMarkers3D(proj, "biped");
  const built = buildRigFromMarkers3D(proj);
  proj.skeleton = built.skeleton;
  proj.meshes = built.skinnedMeshes;
  proj.animations = [
    generateProceduralClip3D(built.skeleton, "idle-breathe", 1.6, 24),
    generateProceduralClip3D(built.skeleton, "walk", 1.1, 24),
    generateProceduralClip3D(built.skeleton, "run", 0.8, 24),
    generateProceduralClip3D(built.skeleton, "wave-emote", 1.4, 24),
    generateProceduralClip3D(built.skeleton, "attack-strike", 0.9, 24),
  ];
  proj.camera.target = [0, 0.78, 0];
  proj.camera.distance = 2.7;
  return proj;
}
