import type { Image } from "../render/composite";

export type Vec2_3D = [number, number];
export type Vec3_3D = [number, number, number];
export type Vec4_3D = [number, number, number, number];
export type Quat3D = [number, number, number, number]; // [x, y, z, w]

export interface TRS3D {
  translation: Vec3_3D;
  rotation: Quat3D;
  scale: Vec3_3D;
}

export type PrimitiveKind3D =
  | "box"
  | "sphere"
  | "icosphere"
  | "cylinder"
  | "capsule"
  | "cone"
  | "torus"
  | "plane"
  | "lathe"
  | "tube";

export type ShaderMode3D =
  | "pbr"
  | "toon"
  | "matcap-clay"
  | "ps1-retro"
  | "fresnel-holo"
  | "unlit"
  | "normal-debug"
  | "weight-heatmap";

export type ProceduralTexturePattern3D =
  | "none"
  | "checker"
  | "grid-uv"
  | "noise-stone"
  | "wood-grain"
  | "brushed-metal"
  | "scales"
  | "neon-circuit";

export interface MaterialShader3D {
  id: string;
  name: string;
  shader: ShaderMode3D;
  baseColor: Vec4_3D;
  metallic: number;
  roughness: number;
  emissive: Vec3_3D;
  emissiveIntensity: number;
  rimColor: Vec3_3D;
  rimPower: number;
  toonSteps: number;
  outlineWidth: number;
  outlineColor: Vec3_3D;
  uvTiling: Vec2_3D;
  uvOffset: Vec2_3D;
  triplanar: boolean;
  wireframeOverlay: boolean;
  doubleSided: boolean;
  proceduralPattern: ProceduralTexturePattern3D;
  secondaryPatternColor: Vec4_3D;
  albedoTexture?: Image;
}

export interface MeshObject3D {
  id: string;
  name: string;
  /** Packed [x, y, z, ...] */
  positions: Float32Array;
  /** Packed [nx, ny, nz, ...] */
  normals: Float32Array;
  /** Packed [u, v, ...] */
  uvs: Float32Array;
  /** Optional vertex colors [r, g, b, a, ...] in 0..1 */
  colors?: Float32Array;
  /** Triangle vertex indices (3 * triCount) */
  indices: Uint32Array;
  /** Optional 4 bone indices per vertex (4 * vertexCount) */
  joints?: Uint16Array;
  /** Optional 4 normalized bone weights per vertex (4 * vertexCount) */
  weights?: Float32Array;
  materialId: string;
  transform: TRS3D;
  visible: boolean;
  locked: boolean;
  flatShading: boolean;
}

export type MarkerRole3D =
  | "root-pelvis"
  | "spine-chain"
  | "chest"
  | "neck"
  | "head"
  | "jaw-hinge"
  | "eye-look"
  | "ear-spring"
  | "limb-shoulder"
  | "limb-hinge"
  | "limb-wrist-ankle"
  | "limb-tip"
  | "finger-chain"
  | "tail-chain"
  | "wing-chain"
  | "attachment-socket";

export interface JointLimits3D {
  minDeg: Vec3_3D;
  maxDeg: Vec3_3D;
}

/**
 * Semantic Landmark Marker placed by human or AI on a 3D model.
 * Describes WHERE an anatomical/mechanical joint lives and WHAT FUNCTION it performs.
 */
export interface SemanticMarker3D {
  id: string;
  name: string;
  role: MarkerRole3D;
  /** Natural-language / structured note explaining joint function for AI & auto-rigger. */
  functionNote: string;
  position: Vec3_3D;
  /** Optional parent marker ID to form explicit chains; otherwise inferred from role & proximity. */
  parentMarkerId?: string | null;
  /** When true on a `.L` / left-side marker (X > 0.01), auto-mirrors a `.R` counterpart on rig build. */
  mirrorX?: boolean;
  /** Subdivide the bone span from parent->this marker into N delicate articulated bones (e.g. 6 for tail/spine, 3 for finger). */
  chainSegments?: number;
  /** Skinning envelope radius multiplier (default 1.0; smaller = tighter crease like fingers/jaw). */
  falloffRadius?: number;
  /** Primary hinge axis in local space (e.g. [1,0,0] for knee/elbow/jaw pitch). */
  bendAxis?: Vec3_3D;
  limitsDeg?: JointLimits3D;
  /** Secondary spring physics (0..1) for ears, hair, cape, tail follow-through. */
  springiness?: number;
}

export interface Bone3D {
  id: string;
  name: string;
  parentId: string | null;
  role: MarkerRole3D;
  functionNote: string;
  /** World-space rest head position */
  head: Vec3_3D;
  /** World-space rest tail position */
  tail: Vec3_3D;
  /** Local rest transform relative to parent bone */
  restLocal: TRS3D;
  /** Column-major 4x4 inverse bind matrix */
  inverseBindMatrix: Float32Array;
  falloffRadius: number;
  bendAxis?: Vec3_3D;
  limitsDeg?: JointLimits3D;
  springiness: number;
  sourceMarkerId?: string;
}

export interface Skeleton3D {
  name: string;
  bones: Bone3D[];
}

export interface BoneKeyframe3D {
  time: number;
  translation?: Vec3_3D;
  rotationQuat?: Quat3D;
  scale?: Vec3_3D;
}

export interface BoneTrack3D {
  boneId: string;
  boneName: string;
  keyframes: BoneKeyframe3D[];
}

export interface AnimClip3D {
  id: string;
  name: string;
  durationSec: number;
  fps: number;
  loop: boolean;
  tracks: BoneTrack3D[];
}

export type RigArchetype3D = "biped" | "quadruped" | "dragon-serpent" | "arachnid" | "weapon-prop";

export type SculptBrushKind3D =
  | "draw"
  | "inflate"
  | "flatten"
  | "smooth"
  | "grab"
  | "pinch"
  | "crease";

export interface SculptStroke3D {
  brush: SculptBrushKind3D;
  center: Vec3_3D;
  normal: Vec3_3D;
  grabDelta?: Vec3_3D;
  radius: number;
  strength: number;
  falloff: "smooth" | "sharp" | "constant";
  symmetryX: boolean;
}

export interface Camera3D {
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  distance: number;
  target: Vec3_3D;
  fovDeg: number;
  projection: "perspective" | "orthographic";
  orthoScale: number;
}

export interface Environment3D {
  keyLightAzimuthDeg: number;
  keyLightElevationDeg: number;
  keyLightIntensity: number;
  keyLightColor: Vec3_3D;
  skyAmbientColor: Vec3_3D;
  groundAmbientColor: Vec3_3D;
  ambientIntensity: number;
  backgroundColor: Vec4_3D;
  showFloorGrid: boolean;
  showMarkers: boolean;
  showBones: boolean;
  activeBoneIndex: number;
}

export interface Bounds3D {
  min: Vec3_3D;
  max: Vec3_3D;
  center: Vec3_3D;
  size: Vec3_3D;
  radius: number;
}

export interface Project3D {
  id: string;
  name: string;
  meshes: MeshObject3D[];
  materials: MaterialShader3D[];
  markers: SemanticMarker3D[];
  skeleton: Skeleton3D | null;
  animations: AnimClip3D[];
  /** Live interactive pose delta per boneId (Euler degrees + optional translation offset). */
  poseEulerDeg: Record<string, Vec3_3D>;
  poseTranslation: Record<string, Vec3_3D>;
  camera: Camera3D;
  environment: Environment3D;
}

export interface RaycastHit3D {
  meshId: string;
  meshIndex: number;
  faceIndex: number;
  vertexIndex: number;
  distance: number;
  point: Vec3_3D;
  normal: Vec3_3D;
  uv: Vec2_3D;
}
