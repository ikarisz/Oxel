/**
 * Document model (docs/PLAN.md §4).
 *
 * Colors are packed 0xRRGGBBAA unsigned 32-bit ints.
 * In indexed mode a pixel value is a palette index; index 0 is always transparent.
 * In rgba mode a pixel value is a packed color; 0 is fully transparent.
 */

export type ColorMode = "indexed" | "rgba";
export type Color = number;

export interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Ramp {
  id: string;
  name: string;
  /** Palette indices ordered dark → light. */
  indices: number[];
  note?: string;
}

export interface Palette {
  /** colors[0] is transparent. */
  colors: Color[];
  ramps: Ramp[];
}

export type LayerRole =
  | "reference"
  | "sketch"
  | "lineart"
  | "base"
  | "shade"
  | "highlight"
  | "outline"
  | "fx"
  | "normal"
  | "emissive"
  | "other";

export type BlendMode = "normal" | "multiply" | "screen" | "add" | "overlay";

export interface Layer {
  id: string;
  name: string;
  role: LayerRole;
  kind: "raster" | "group" | "reference";
  parentId?: string;
  visible: boolean;
  locked: boolean;
  alphaLock: boolean;
  /** 0..1 */
  opacity: number;
  blend: BlendMode;
  clipToBelow: boolean;
  exportable: boolean;
}

export interface Frame {
  id: string;
  durationMs: number;
}

export interface Tag {
  id: string;
  name: string;
  from: number;
  to: number;
  direction: "forward" | "reverse" | "pingpong";
  color?: string;
}

export type CelKey = `${string}:${string}`;

export type TileArray = Uint8Array | Uint32Array;

export interface Cel {
  layerId: string;
  frameId: string;
  /** key = ty * tilesX + tx. Missing tile = fully empty. */
  tiles: Map<number, TileArray>;
  /** Linked cel shares pixels with another cel (reads and writes go to the target). */
  linkedTo?: CelKey;
}

export interface RigPart {
  id: string;
  name: string;
  layerId: string;
  pivot: [number, number];
  parentId?: string;
}

export interface PartPose {
  dx: number;
  dy: number;
  rot: number;
  flipX?: boolean;
  /** Part not drawn on this frame (props picked up / put away); children hide too. */
  hidden?: boolean;
}

export interface Rig {
  parts: RigPart[];
  /** frameId → partId → pose */
  poses: Record<string, Record<string, PartPose>>;
}

export interface Slice {
  id: string;
  name: string;
  kind: "pivot" | "hitbox" | "nine";
  rect: Region;
  frameId?: string;
}

export interface Sprite {
  width: number;
  height: number;
  colorMode: ColorMode;
  palette: Palette;
  /** Index 0 = bottom-most. Group children are listed in the same array with parentId set. */
  layers: Layer[];
  frames: Frame[];
  cels: Map<CelKey, Cel>;
  tags: Tag[];
  rig?: Rig;
  slices: Slice[];
}

export interface Document {
  id: string;
  /** Seq of the last applied op (maintained by the room, not by applyCommand). */
  version: number;
  sprite: Sprite | null;
}

export const LIMITS = {
  maxSize: 1024,
  maxLayers: 64,
  maxFrames: 256,
  maxColors: 256,
  maxTags: 64,
  tileSize: 64,
} as const;

export const celKey = (layerId: string, frameId: string): CelKey => `${layerId}:${frameId}`;
