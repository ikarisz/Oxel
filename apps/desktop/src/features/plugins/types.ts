import type {
  Color,
  ColorMode,
  Command,
  Frame,
  Image,
  Layer,
  LayerPatch,
  LayerRole,
  Palette,
  PlotItem,
  Point,
  Ramp,
  Region,
} from "@oxel/core";
import type { BrushDefinition, OxcelParamDef, OxcelPluginManifest } from "../brushes/types";

export type PluginKind = "filter" | "generator" | "palette" | "brush-pack" | "panel";

export type PluginParamDef = OxcelParamDef;

export interface PluginSpriteSnapshot {
  readonly width: number;
  readonly height: number;
  readonly colorMode: ColorMode;
  readonly palette: {
    readonly colors: readonly Color[];
    readonly ramps: readonly Readonly<Ramp>[];
  };
  readonly layers: readonly Readonly<Layer>[];
  readonly frames: readonly Readonly<Frame>[];
  readonly activeLayerId: string;
  readonly activeFrameId: string;
  readonly activeFrameIndex: number;
  readonly activeColor: number;
  /** Returns a fresh cloned copy of a layer's pixels for the given frame (defaults to active). */
  readLayer(layerId?: string, frameId?: string): Uint8Array | Uint32Array;
  /** Returns a composited RGBA Image snapshot of the frame (defaults to active). */
  compositeFrame(frameId?: string): Image;
}

export interface PluginCommandBuilder {
  patchCel(
    layerId: string,
    frameId: string,
    region: Region,
    values: Uint8Array | Uint32Array,
    mask?: ArrayLike<number>,
  ): Command;
  plotPixels(layerId: string, frameId: string, items: PlotItem[]): Command | null;
  clearCel(layerId: string, frameId: string): Command;
  addLayer(name: string, role?: LayerRole, over?: Partial<Layer>, index?: number): { layer: Layer; cmd: Command };
  updateLayer(id: string, patch: LayerPatch): Command;
  setPalette(colors: Color[]): Command;
  setRamps(ramps: Ramp[]): Command;
  addFrame(durationMs: number, index?: number, copyFrom?: string): { frame: Frame; cmd: Command };
}

export interface PluginSafeUtils {
  rgba(r: number, g: number, b: number, a?: number): Color;
  unpack(c: Color): [number, number, number, number];
  parseHex(hex: string): Color;
  toHex(c: Color): string;
  rgbToOklab(r: number, g: number, b: number): [number, number, number];
  oklabToRgb(lab: [number, number, number]): [number, number, number];
  labToLch(lab: [number, number, number]): [number, number, number];
  lchToRgbInGamut(lch: [number, number, number]): [number, number, number];
  nearestPaletteIndex(colors: readonly Color[], r: number, g: number, b: number): number;
  shiftOnRamp(value: number, steps: number, ramps: readonly Ramp[]): number;
  outlineMask(solid: Uint8Array, w: number, h: number, mode: "outside" | "inside", corners: boolean): Uint8Array;
  ditherThreshold(pattern: "bayer2" | "bayer4" | "checker" | "sparse", x: number, y: number): number;
  line(x0: number, y0: number, x1: number, y1: number): Point[];
  rect(r: Region, filled: boolean): Point[];
  ellipse(r: Region, filled: boolean): Point[];
}

export interface PluginContext {
  readonly sprite: PluginSpriteSnapshot;
  readonly params: Readonly<Record<string, unknown>>;
  readonly cmd: PluginCommandBuilder;
  readonly utils: PluginSafeUtils;
}

export interface PluginRunResult {
  commands: Command[];
  message?: string;
  previewImage?: Image;
  brushes?: BrushDefinition[];
}

export interface OxelPlugin {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  kind: PluginKind;
  builtin?: boolean;
  enabled: boolean;
  params: PluginParamDef[];
  /** Sandboxed JS body for user-authored plugins. */
  source?: string;
  run(ctx: PluginContext): PluginRunResult;
}

export interface PluginRunOptions {
  params?: Record<string, unknown>;
  layerId?: string | null;
  frameId?: string | null;
  frameIndex?: number;
  activeColor?: number | string;
}

export interface PluginExecutionOutcome {
  ok: boolean;
  commands: Command[];
  message: string;
  previewImage?: Image;
  brushes?: BrushDefinition[];
  error?: string;
}

export type UserPluginManifest = OxcelPluginManifest;
