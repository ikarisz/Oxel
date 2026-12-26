import type { Command, Point } from "@oxel/core";

export type BrushTipKind =
  | "pixel-perfect"
  | "round"
  | "square"
  | "calligraphy"
  | "texture"
  | "custom";

export type BrushMode =
  | "normal"
  | "dither"
  | "shade"
  | "replace"
  | "outline-aware";

export type BrushDitherPattern = "bayer2" | "bayer4" | "checker" | "sparse";

export type BrushShadeDirection = "lighten" | "darken";

export interface BrushSymmetry {
  x: boolean;
  y: boolean;
}

export interface CustomTipBitmap {
  /** 1..32 */
  width: number;
  /** 1..32 */
  height: number;
  /** Row-major 0 | 1 values, length === width * height. */
  pixels: number[];
}

export interface BrushDefinition {
  id: string;
  name: string;
  author: string;
  version: string;
  description?: string;
  tags: string[];
  builtin?: boolean;
  tipKind: BrushTipKind;
  customTip?: CustomTipBitmap;
  /** Diameter / footprint in pixels (1..32). */
  size: number;
  /** Step spacing along the stroke path in pixels (1..32). */
  spacing: number;
  /** Maximum deterministic scatter offset in pixels (0..16). */
  scatter: number;
  /** Probability of stochastic pixel drop/variation (0..1). */
  jitter: number;
  /** Stamp density / ordered-dither opacity (0.05..1). */
  opacity: number;
  mode: BrushMode;
  ditherPattern: BrushDitherPattern;
  /** 0..1 ratio controlling how dense dither stamps are. */
  ditherDensity: number;
  shadeDirection: BrushShadeDirection;
  /** Number of ramp steps per stroke (1..3). */
  shadeSteps: number;
  /** Optional explicit palette index / packed RGBA target for replace mode. */
  replaceTarget?: number;
  /** When true in outline-aware mode, protects dark contour/outline pixels. */
  outlineAwareProtectDark?: boolean;
  /** Angle in degrees for calligraphy tips (-90..90). */
  calligraphyAngle?: number;
  symmetry: BrushSymmetry;
  /** Strip L-shaped double corners on 1px strokes. */
  pixelPerfect: boolean;
}

export interface BrushStrokeOptions {
  /** Palette index (indexed mode) or packed 0xRRGGBBAA (rgba mode). */
  color: number;
  /** Optional secondary color (e.g. for two-tone dither if desired). */
  secondaryColor?: number;
  /** Stamp transparency (0) instead of color. */
  erase?: boolean;
  /** Deterministic PRNG seed for scatter/jitter. */
  seed?: number;
  /** Optional global symmetry override merged with brush.symmetry. */
  symmetry?: Partial<BrushSymmetry>;
  /** Optional 0/1 selection mask (sprite.width * sprite.height). */
  selectionMask?: Uint8Array | null;
  /** Optional override for replace target value. */
  replaceTarget?: number;
}

export interface BrushPixelEdit {
  x: number;
  y: number;
  value: number;
}

export interface BrushStrokeResult {
  edits: BrushPixelEdit[];
  command: Command | null;
  pixelCount: number;
  stampedPath: Point[];
}

export type OxcelKind = "brush" | "brush-pack" | "plugin" | "preset";

export interface OxcelParamOption {
  value: string;
  label: string;
}

export interface OxcelParamDef {
  key: string;
  label: string;
  type: "number" | "boolean" | "select" | "color" | "string";
  default: number | boolean | string;
  min?: number;
  max?: number;
  step?: number;
  options?: OxcelParamOption[];
  description?: string;
}

export interface OxcelPluginManifest {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  kind: "filter" | "generator" | "palette" | "brush-pack" | "panel";
  params: OxcelParamDef[];
  /** Sandboxed JS body receiving (ctx) and returning { commands, message? }. */
  source: string;
}

export interface OxcelPalettePreset {
  name: string;
  colors: string[];
  ramps?: { name: string; indices: number[] }[];
}

export interface OxcelPackage {
  magic: "OXCEL1";
  schemaVersion: 1;
  kind: OxcelKind;
  name: string;
  author: string;
  version: string;
  description?: string;
  createdAt: string;
  tags?: string[];
  brushes?: BrushDefinition[];
  plugins?: OxcelPluginManifest[];
  palette?: OxcelPalettePreset;
}
