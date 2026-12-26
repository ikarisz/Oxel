import { clone } from "../runtime";
import { celKey, type Cel, type CelKey, type Frame, type Layer, type Palette, type Region, type Rig, type Slice, type Sprite, type Tag, type ColorMode } from "../model/types";
import { celBounds, readRegion, writeRegion } from "../model/pixels";
import { decodePixels, encodePixels } from "./patch";

/** JSON-safe sprite. Cel pixels are stored as an encoded patch of their bounding box. */
export interface SerializedSprite {
  width: number;
  height: number;
  colorMode: ColorMode;
  palette: Palette;
  layers: Layer[];
  frames: Frame[];
  tags: Tag[];
  rig?: Rig;
  slices: Slice[];
  cels: { layerId: string; frameId: string; region?: Region; data?: string; linkedTo?: CelKey }[];
}

export function serializeSprite(s: Sprite): SerializedSprite {
  const cels: SerializedSprite["cels"] = [];
  const linkTargets = new Set<CelKey>();
  for (const cel of s.cels.values()) if (cel.linkedTo) linkTargets.add(cel.linkedTo);
  const keys = [...s.cels.keys()].sort();
  for (const key of keys) {
    const cel = s.cels.get(key)!;
    if (cel.linkedTo) {
      cels.push({ layerId: cel.layerId, frameId: cel.frameId, linkedTo: cel.linkedTo });
      continue;
    }
    const region = celBounds(s, cel);
    if (!region) {
      if (linkTargets.has(key)) cels.push({ layerId: cel.layerId, frameId: cel.frameId });
      continue;
    }
    cels.push({ layerId: cel.layerId, frameId: cel.frameId, region, data: encodePixels(readRegion(s, cel, region)) });
  }
  const out: SerializedSprite = {
    width: s.width,
    height: s.height,
    colorMode: s.colorMode,
    palette: clone(s.palette),
    layers: clone(s.layers),
    frames: clone(s.frames),
    tags: clone(s.tags),
    slices: clone(s.slices),
    cels,
  };
  if (s.rig) out.rig = clone(s.rig);
  return out;
}

export function deserializeSprite(d: SerializedSprite): Sprite {
  const s: Sprite = {
    width: d.width,
    height: d.height,
    colorMode: d.colorMode,
    palette: clone(d.palette),
    layers: clone(d.layers),
    frames: clone(d.frames),
    tags: clone(d.tags),
    slices: clone(d.slices),
    cels: new Map(),
  };
  if (d.rig) s.rig = clone(d.rig);
  for (const c of d.cels) {
    const cel: Cel = { layerId: c.layerId, frameId: c.frameId, tiles: new Map() };
    if (c.linkedTo) cel.linkedTo = c.linkedTo;
    s.cels.set(celKey(c.layerId, c.frameId), cel);
    if (c.region && c.data) {
      writeRegion(s, cel, c.region, decodePixels(c.data, s.colorMode, c.region.w * c.region.h));
    }
  }
  return s;
}

/** Stable string form used for equality checks in tests and snapshots. */
export const spriteFingerprint = (s: Sprite | null): string =>
  s ? JSON.stringify(serializeSprite(s)) : "null";
