import type { Color, Image } from "@oxel/core";

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
export type Vec4 = [number, number, number, number];
export type Quat = [number, number, number, number]; // [x, y, z, w]
export type Mat4 = Float32Array; // 16 floats, column-major

export interface Material3D {
  name: string;
  /** Linear/sRGB 0..1 RGBA base color. */
  baseColor: Vec4;
  metallic: number;
  roughness: number;
  /** Emissive RGB 0..1 added after lighting (e.g., visors, windows). */
  emissive: Vec3;
  texture?: Image;
  doubleSided?: boolean;
}

export interface Mesh3D {
  name: string;
  /** Tightly packed [x, y, z, ...] */
  positions: Float32Array;
  /** Tightly packed [nx, ny, nz, ...] */
  normals: Float32Array;
  /** Optional tightly packed [u, v, ...] */
  uvs?: Float32Array;
  /** Optional tightly packed [r, g, b, a, ...] in 0..1 */
  colors?: Float32Array;
  /** Triangle vertex indices (length = 3 * triangleCount). */
  indices: Uint32Array;
  materialIndex: number;
}

export interface Node3D {
  id: string;
  name: string;
  meshIndices: number[];
  children: number[];
  translation: Vec3;
  rotation: Quat;
  scale: Vec3;
  /** Optional raw local transform matrix (overrides TRS when present and not animated). */
  matrix?: Mat4;
}

export type AnimPath3D = "translation" | "rotation" | "scale";
export type AnimInterpolation3D = "LINEAR" | "STEP" | "CUBICSPLINE";

export interface AnimChannel3D {
  nodeIndex: number;
  path: AnimPath3D;
  times: Float32Array;
  /** Stride = 3 for translation/scale, 4 for rotation; ×3 when CUBICSPLINE (inTangent, value, outTangent). */
  values: Float32Array;
  interpolation: AnimInterpolation3D;
}

export interface AnimationClip3D {
  name: string;
  duration: number;
  channels: AnimChannel3D[];
}

export interface SceneBounds3D {
  min: Vec3;
  max: Vec3;
  center: Vec3;
  radius: number;
}

export interface Scene3D {
  name: string;
  source: string;
  meshes: Mesh3D[];
  materials: Material3D[];
  nodes: Node3D[];
  rootNodes: number[];
  animations: AnimationClip3D[];
  bounds: SceneBounds3D;
}

export type BuiltinPresetId = "knight" | "mech" | "house";

export interface BuiltinPresetInfo {
  id: BuiltinPresetId;
  label: string;
  subtitle: string;
  defaultCamera: CameraPreset;
}

export type CameraPreset = "front" | "side" | "iso" | "three-quarter" | "turntable";
export type ProjectionMode = "orthographic" | "perspective";

export interface CameraConfig {
  /** Orbit yaw in degrees (0..360). */
  yaw: number;
  /** Orbit pitch in degrees (-85..85). */
  pitch: number;
  /** Camera roll in degrees (-180..180). */
  roll: number;
  projection: ProjectionMode;
  /** Fit zoom multiplier (0.25..4.0, default 1.0). */
  zoom: number;
  /** Screen-space pan offset in normalized viewport units (-1..1). */
  panX: number;
  panY: number;
  /** Vertical field of view in degrees (for perspective). */
  fov: number;
}

export interface LightConfig {
  /** Horizontal light direction angle in degrees (0..360, 0 = front-right, -45/315 = top-left classic). */
  azimuth: number;
  /** Vertical light elevation angle in degrees (-60..85). */
  elevation: number;
  /** Ambient fill strength (0..1). */
  ambient: number;
  /** Rim lighting strength along silhouette edges (0..1). */
  rimStrength: number;
  /** Rim color RGB 0..1. */
  rimColor: Vec3;
  /** Number of discrete toon lighting bands (2..5). */
  toonBands: number;
  /** Shadow hue tint RGB 0..1 (subtle cool shadow shift). */
  shadowTint: Vec3;
  /** Highlight hue tint RGB 0..1 (subtle warm light shift). */
  highlightTint: Vec3;
}

export type OutlineMode = "none" | "dark" | "selout";
export type PaletteMode = "extract" | "document";
export type DitherMode = "none" | "bayer2" | "bayer4" | "checker";
export type PreviewMode = "pixel" | "split" | "shaded" | "normal" | "wireframe";
export type BakeAnimationMode = "clip" | "turntable";

export interface StyleConfig {
  /** Target pixel art width (16..256). */
  width: number;
  /** Target pixel art height (16..256). */
  height: number;
  paletteMode: PaletteMode;
  /** Max extracted colors (4..64) when paletteMode = "extract". */
  maxColors: number;
  dither: DitherMode;
  /** Dither intensity (0..1). */
  ditherStrength: number;
  outline: OutlineMode;
  /** Hex color for dark outline (e.g. "#14101c"). */
  outlineColor: string;
  /** Remove stray 1px orphan noise while keeping high-contrast details. */
  cleanup: boolean;
  /** Also bake a tangent-space normal map layer. */
  bakeNormalLayer: boolean;
  /** 1 = razor-crisp direct pixel center sampling, 2 = 2x2 majority-vote coverage. */
  supersample: 1 | 2;
}

export interface BakeConfig {
  mode: "static" | "animation";
  animMode: BakeAnimationMode;
  clipName?: string;
  frameCount: number;
  fps: number;
  turntableSteps: 4 | 8 | 12 | 16;
  layerName: string;
  tagName?: string;
  resizeCanvas: boolean;
  replacePalette: boolean;
}

export interface RasterBuffer {
  width: number;
  height: number;
  /** Shaded straight-alpha RGBA (pre-quantization). */
  rgba: Uint8ClampedArray;
  /** Camera-space OpenGL normal map packed 0xRRGGBBAA (0 where empty). */
  normals: Uint32Array;
  /** Normalized depth buffer (Infinity where empty). */
  depth: Float32Array;
  /** 1 = covered pixel, 0 = empty. */
  solid: Uint8Array;
}

export interface RenderResult {
  width: number;
  height: number;
  /** Final quantized pixel-art RGBA image. */
  pixelImage: Image;
  /** Pre-quantization cel-shaded RGBA image. */
  shadedImage: Image;
  /** Tangent/camera-space normal map RGBA image. */
  normalImage: Image;
  /** Packed 0xRRGGBBAA normals (for @oxel/core lighting/normal layers). */
  normals: Uint32Array;
  /** Palette index grid (0 = transparent). */
  indexed: Uint8Array;
  /** Final palette (index 0 = 0 transparent). */
  palette: Color[];
  /** Solid coverage mask (1 = opaque, 0 = transparent). */
  solid: Uint8Array;
  /** Number of non-transparent pixels rendered. */
  coveredPixels: number;
}
