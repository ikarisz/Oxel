/**
 * Pure layer-merging helpers shared by desktop UI and MCP/agent tools.
 * Produces pixel grids or standard `Command[]` batches (never mutates documents directly).
 */
import { encodePixels } from "../codec/patch";
import { PaletteMatcher } from "../color/palette-tools";
import type { Command } from "../commands/types";
import { rgba } from "../model/color";
import { allocPixels, readRegion, resolveCel, spriteRegion } from "../model/pixels";
import { celKey, type Layer, type Sprite } from "../model/types";
import { composite } from "../render/composite";
import type { Grid } from "./grid-ops";

export interface MergeLayersOptions {
  /** Destination layer id receiving the merged pixels. Defaults to the bottom-most merged raster layer. */
  targetLayerId?: string;
  /** Optional new name for the target layer. */
  targetName?: string;
  /** Remove merged source layers other than target (default true). */
  removeSources?: boolean;
  /** Restrict merge to specific frame ids (default: all frames in sprite). */
  frames?: string[];
  /** Include hidden layers from `layerIds` (default true). */
  ignoreHidden?: boolean;
}

/** Resolve requested layer ids into bottom-to-top raster layers (expanding any selected groups). */
function resolveMergeLayers(sprite: Sprite, layerIds: string[]): Layer[] {
  const idSet = new Set(layerIds);
  // Expand any selected groups to include their descendants.
  let grew = true;
  while (grew) {
    grew = false;
    for (const l of sprite.layers) {
      if (l.parentId && idSet.has(l.parentId) && !idSet.has(l.id)) {
        idSet.add(l.id);
        grew = true;
      }
    }
  }
  for (const id of layerIds) {
    if (!sprite.layers.some((l) => l.id === id)) throw new Error(`layer ${id} not found`);
  }
  return sprite.layers.filter((l) => idSet.has(l.id) && l.kind !== "group");
}

/**
 * Compute the merged pixel grid of `layerIds` on a single frame without mutating the sprite.
 * - For indexed sprites with normal/opaque/non-clipped layers, merges exact palette indices directly.
 * - For RGBA sprites or blended/transparent/clipped indexed layers, composites accurately and
 *   maps back to packed RGBA (or nearest palette index for indexed mode).
 */
export function mergeLayersGrid(
  sprite: Sprite,
  layerIds: string[],
  frameId: string,
  opts: { ignoreHidden?: boolean } = {},
): Grid {
  const ignoreHidden = opts.ignoreHidden !== false;
  const layers = resolveMergeLayers(sprite, layerIds).filter((l) => ignoreHidden || l.visible);
  const { width: w, height: h } = sprite;
  const reg = spriteRegion(sprite);

  if (
    sprite.colorMode === "indexed" &&
    layers.every((l) => l.blend === "normal" && l.opacity === 1 && !l.clipToBelow)
  ) {
    const out = new Uint8Array(w * h);
    for (const l of layers) {
      const cel = resolveCel(sprite, celKey(l.id, frameId));
      if (!cel) continue;
      const px = readRegion(sprite, cel, reg);
      for (let i = 0; i < px.length; i++) if (px[i]) out[i] = px[i]!;
    }
    return out;
  }

  const img = composite(sprite, frameId, {
    layers: layers.map((l) => l.id),
    ignoreHidden,
    includeNonExportable: true,
  });
  const out = allocPixels(sprite.colorMode, w * h);
  if (sprite.colorMode === "rgba") {
    for (let i = 0; i < w * h; i++) {
      const o = i * 4;
      const a = img.data[o + 3]!;
      if (a > 0) out[i] = rgba(img.data[o]!, img.data[o + 1]!, img.data[o + 2]!, a);
    }
  } else {
    const matcher = new PaletteMatcher(sprite.palette.colors);
    for (let i = 0; i < w * h; i++) {
      const o = i * 4;
      if (img.data[o + 3]! >= 128) out[i] = matcher.nearest(img.data[o]!, img.data[o + 1]!, img.data[o + 2]!);
    }
  }
  return out;
}

/**
 * Compile a merge of `layerIds` into a list of core `Command`s (wrap in a single `batch` command
 * so the entire merge is one atomic undo step).
 */
export function mergeLayersCommands(sprite: Sprite, layerIds: string[], opts: MergeLayersOptions = {}): Command[] {
  const rasterLayers = resolveMergeLayers(sprite, layerIds);
  if (rasterLayers.length < 1) throw new Error("no raster layers to merge");
  const target = opts.targetLayerId
    ? sprite.layers.find((l) => l.id === opts.targetLayerId)
    : rasterLayers[0];
  if (!target || target.kind === "group") throw new Error(`invalid target layer ${opts.targetLayerId ?? ""}`);
  if (target.locked) throw new Error(`target layer ${target.id} is locked`);

  const frameIds = opts.frames ?? sprite.frames.map((f) => f.id);
  const cmds: Command[] = [];
  const reg = spriteRegion(sprite);

  // If target had alphaLock or non-normal opacity/blend/clip, normalize after merge when merging blended layers.
  const hadAlphaLock = target.alphaLock;
  if (hadAlphaLock) cmds.push({ t: "layer.update", id: target.id, patch: { alphaLock: false } });

  for (const frameId of frameIds) {
    const merged = mergeLayersGrid(sprite, layerIds, frameId, { ignoreHidden: opts.ignoreHidden });
    const existingCel = sprite.cels.get(celKey(target.id, frameId));
    if (existingCel?.linkedTo) {
      cmds.push({ t: "cel.link", layerId: target.id, frameId, to: null });
    }
    let minX = sprite.width, minY = sprite.height, maxX = -1, maxY = -1;
    for (let y = 0; y < sprite.height; y++)
      for (let x = 0; x < sprite.width; x++)
        if (merged[y * sprite.width + x]) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
    if (maxX < minX) {
      cmds.push({ t: "cel.clear", layerId: target.id, frameId });
    } else {
      const before = readRegion(sprite, resolveCel(sprite, celKey(target.id, frameId)), reg);
      const hasPixelsOutside = before.some((v, idx) => {
        if (!v) return false;
        const x = idx % sprite.width, y = (idx / sprite.width) | 0;
        return x < minX || x > maxX || y < minY || y > maxY;
      });
      if (hasPixelsOutside) {
        cmds.push({ t: "cel.patch", layerId: target.id, frameId, region: reg, data: encodePixels(merged) });
      } else {
        const rw = maxX - minX + 1, rh = maxY - minY + 1;
        const sub = allocPixels(sprite.colorMode, rw * rh);
        for (let y = 0; y < rh; y++) {
          const srcOff = (minY + y) * sprite.width + minX;
          sub.set(merged.subarray(srcOff, srcOff + rw), y * rw);
        }
        cmds.push({ t: "cel.patch", layerId: target.id, frameId, region: { x: minX, y: minY, w: rw, h: rh }, data: encodePixels(sub) });
      }
    }
  }

  if (hadAlphaLock) cmds.push({ t: "layer.update", id: target.id, patch: { alphaLock: true } });
  if (opts.targetName && opts.targetName !== target.name) {
    cmds.push({ t: "layer.update", id: target.id, patch: { name: opts.targetName } });
  }

  if (opts.removeSources !== false) {
    const removeIds = new Set(rasterLayers.map((l) => l.id).filter((id) => id !== target.id));
    // Unlink any external cels linked to layers being removed.
    for (const cel of sprite.cels.values()) {
      if (!removeIds.has(cel.layerId) && cel.linkedTo) {
        const targetLyr = cel.linkedTo.slice(0, cel.linkedTo.lastIndexOf(":"));
        if (removeIds.has(targetLyr)) {
          cmds.push({ t: "cel.link", layerId: cel.layerId, frameId: cel.frameId, to: null });
        }
      }
    }
    // Remove raster source layers top-to-bottom.
    for (let i = sprite.layers.length - 1; i >= 0; i--) {
      const l = sprite.layers[i]!;
      if (removeIds.has(l.id)) cmds.push({ t: "layer.remove", id: l.id });
    }
  }

  return cmds;
}
