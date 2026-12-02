import { encodeMask, encodePixels } from "../codec/patch";
import type { Command } from "../commands/types";
import { allocPixels, intersect, spriteRegion } from "../model/pixels";
import type { Region, Sprite } from "../model/types";
import type { Point } from "./primitives";

export interface PlotItem {
  points: Point[];
  value: number;
}

/**
 * Turn plotted pixels into one masked cel.patch command (or null when nothing lands on the sprite).
 * Later items overwrite earlier ones. Points outside the sprite are dropped.
 */
export function plotToPatch(sprite: Sprite, layerId: string, frameId: string, items: PlotItem[]): Command | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const it of items)
    for (const [x, y] of it.points) {
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
  if (x0 === Infinity) return null;
  const region = intersect({ x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }, spriteRegion(sprite));
  if (!region) return null;
  const data = allocPixels(sprite.colorMode, region.w * region.h);
  const mask = new Uint8Array(region.w * region.h);
  let landed = 0;
  for (const it of items)
    for (const [x, y] of it.points) {
      const lx = x - region.x, ly = y - region.y;
      if (lx < 0 || ly < 0 || lx >= region.w || ly >= region.h) continue;
      data[ly * region.w + lx] = it.value;
      mask[ly * region.w + lx] = 1;
      landed++;
    }
  if (!landed) return null;
  return { t: "cel.patch", layerId, frameId, region, data: encodePixels(data), mask: encodeMask(mask) };
}

/** Full-region patch (no mask) from a value array. */
export function regionPatch(layerId: string, frameId: string, region: Region, values: Uint8Array | Uint32Array, mask?: ArrayLike<number>): Command {
  const cmd: Command = { t: "cel.patch", layerId, frameId, region, data: encodePixels(values) };
  if (mask) cmd.mask = encodeMask(mask);
  return cmd;
}
