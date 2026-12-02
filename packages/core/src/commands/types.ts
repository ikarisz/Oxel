import type { SerializedSprite } from "../codec/serialize";
import type { CelKey, Color, ColorMode, Frame, Layer, Ramp, Region, Rig, Slice, Tag } from "../model/types";

/**
 * Every document mutation is a Command (docs/PLAN.md §5). Commands are plain JSON.
 * High-level tools compile down to these; keep this list small and stable.
 */
export type Command =
  | { t: "sprite.create"; width: number; height: number; colorMode: ColorMode; palette: Color[]; frameId: string }
  | { t: "sprite.resize"; width: number; height: number; anchor: "tl" | "c" }
  | { t: "doc.restore"; sprite: SerializedSprite | null }
  | { t: "palette.set"; colors: Color[] }
  | { t: "palette.ramps"; ramps: Ramp[] }
  | { t: "layer.add"; layer: Layer; index: number }
  | { t: "layer.update"; id: string; patch: LayerPatch }
  | { t: "layer.move"; id: string; index: number; parentId?: string }
  | { t: "layer.remove"; id: string }
  | { t: "frame.add"; frame: Frame; index: number; copyFrom?: string }
  | { t: "frame.update"; id: string; patch: Partial<Omit<Frame, "id">> }
  | { t: "frame.move"; id: string; index: number }
  | { t: "frame.remove"; id: string }
  | { t: "tag.set"; tag: Tag }
  | { t: "tag.remove"; id: string }
  /** data = encodePixels(w*h values); mask = encodeMask(w*h bits), 1 = write. */
  | { t: "cel.patch"; layerId: string; frameId: string; region: Region; data: string; mask?: string }
  | { t: "cel.clear"; layerId: string; frameId: string }
  | { t: "cel.link"; layerId: string; frameId: string; to: CelKey | null }
  | { t: "rig.set"; rig: Rig | null }
  | { t: "slice.set"; slice: Slice }
  | { t: "slice.remove"; id: string }
  | { t: "batch"; label: string; cmds: Command[] };

export type LayerPatch = Partial<Omit<Layer, "id" | "parentId">>;

export type CommandType = Command["t"];

export class CommandError extends Error {
  constructor(
    readonly cmd: CommandType,
    message: string,
  ) {
    super(`${cmd}: ${message}`);
    this.name = "CommandError";
  }
}
