import {
  autoScale,
  celKey,
  composite,
  crop,
  encodeMask,
  encodePixels,
  intersect,
  parseHex,
  readRegion,
  renderForAI,
  resolveCel,
  spriteRegion,
  type Command,
  type Frame,
  type Grid,
  type Layer,
  type Region,
  type Sprite,
} from "@oxel/core";
import { z } from "zod";
import type { ToolHost } from "./host";
import { image, ToolError, type ContentBlock } from "./registry";

// ---------- shared schemas ----------

export const LayerRef = z.string().describe("Layer id or exact layer name");
export const FrameRef = z.union([z.string(), z.number().int().min(0)]).describe("Frame id or 0-based frame index");
export const ColorValue = z
  .union([z.number().int().min(0).max(255), z.string()])
  .describe('Palette index (indexed mode) or "#rrggbb"/"#rrggbbaa" (rgba mode). 0 = transparent');
export const RegionSchema = z.object({ x: z.number().int(), y: z.number().int(), w: z.number().int().min(1), h: z.number().int().min(1) });
export const PointSchema = z.tuple([z.number(), z.number()]);
export const Preview = z.boolean().optional().describe("Return a preview image of the changed area (default true)");

// ---------- resolution ----------

export function sprite(host: ToolHost): Sprite {
  const s = host.doc.sprite;
  if (!s) throw new ToolError("No sprite yet. Call create_sprite first.");
  return s;
}

export function layer(s: Sprite, ref: string): Layer {
  const l = s.layers.find((x) => x.id === ref) ?? s.layers.find((x) => x.name === ref);
  if (!l) throw new ToolError(`Layer "${ref}" not found. Layers: ${s.layers.map((x) => `${x.name} (${x.id})`).join(", ") || "none"}`);
  return l;
}

export function drawableLayer(s: Sprite, ref: string): Layer {
  const l = layer(s, ref);
  if (l.kind === "group") throw new ToolError(`Layer "${l.name}" is a group; draw on a raster layer.`);
  if (l.locked) throw new ToolError(`Layer "${l.name}" is locked; call layer_update {patch:{locked:false}} first.`);
  return l;
}

export function frame(s: Sprite, ref: string | number | undefined): Frame {
  if (ref === undefined) return s.frames[0]!;
  const f = typeof ref === "number" ? s.frames[ref] : s.frames.find((x) => x.id === ref) ?? s.frames[Number(ref)];
  if (!f) throw new ToolError(`Frame ${ref} not found (frames 0..${s.frames.length - 1}).`);
  return f;
}

export const frameIndex = (s: Sprite, f: Frame) => s.frames.indexOf(f);

export function frameList(s: Sprite, ref: "all" | (string | number)[] | string | number | undefined): Frame[] {
  if (ref === undefined) return [s.frames[0]!];
  if (ref === "all") return [...s.frames];
  return (Array.isArray(ref) ? ref : [ref]).map((r) => frame(s, r));
}

export function color(s: Sprite, c: number | string): number {
  if (s.colorMode === "indexed") {
    if (typeof c !== "number") throw new ToolError(`Sprite is indexed: use a palette index (0..${s.palette.colors.length - 1}), not "${c}".`);
    if (c >= s.palette.colors.length) throw new ToolError(`Palette index ${c} out of range 0..${s.palette.colors.length - 1}.`);
    return c;
  }
  if (typeof c === "number") {
    if (c === 0) return 0;
    const pc = s.palette.colors[c];
    if (pc === undefined) throw new ToolError(`Sprite is rgba: use "#rrggbb" (or a swatch index 0..${s.palette.colors.length - 1}).`);
    return pc;
  }
  try {
    return parseHex(c);
  } catch {
    throw new ToolError(`Invalid color "${c}".`);
  }
}

export function clampRegion(s: Sprite, r: Region): Region {
  const c = intersect(r, spriteRegion(s));
  if (!c) throw new ToolError(`Region ${r.x},${r.y} ${r.w}x${r.h} is outside the ${s.width}x${s.height} sprite.`);
  return c;
}

// ---------- grids ----------

export function readGrid(s: Sprite, layerId: string, frameId: string, r: Region = spriteRegion(s)): Grid {
  return readRegion(s, resolveCel(s, celKey(layerId, frameId)), r);
}

/**
 * Patch only the pixels that differ between `before` and `after` (full-sprite grids).
 * Honors alphaLock (only already-painted pixels may change). Returns null when nothing changed.
 */
export function diffPatch(s: Sprite, l: Layer, frameId: string, before: Grid, after: Grid, region: Region = spriteRegion(s)): { cmd: Command; changed: number; bbox: Region } | null {
  const w = region.w;
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1, changed = 0;
  for (let i = 0; i < after.length; i++) {
    if (before[i] === after[i]) continue;
    if (l.alphaLock && !before[i]) continue;
    const x = i % w, y = Math.floor(i / w);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    changed++;
  }
  if (!changed) return null;
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  const data = before instanceof Uint8Array ? new Uint8Array(bw * bh) : new Uint32Array(bw * bh);
  const mask = new Uint8Array(bw * bh);
  for (let y = 0; y < bh; y++)
    for (let x = 0; x < bw; x++) {
      const i = (y0 + y) * w + x0 + x;
      if (before[i] === after[i] || (l.alphaLock && !before[i])) continue;
      data[y * bw + x] = after[i]!;
      mask[y * bw + x] = 1;
    }
  const bbox = { x: region.x + x0, y: region.y + y0, w: bw, h: bh };
  return { cmd: { t: "cel.patch", layerId: l.id, frameId, region: bbox, data: encodePixels(data), mask: encodeMask(mask) }, changed, bbox };
}

/** Apply full-grid edits for several (layer, frame) pairs as one undo group; returns summary + preview. */
export function commitGrids(host: ToolHost, label: string, edits: { layer: Layer; frameId: string; before: Grid; after: Grid; region?: Region }[], preview = true): ContentBlock[] {
  const s = sprite(host);
  const cmds: Command[] = [];
  let total = 0;
  let box: Region | null = null;
  const lines: string[] = [];
  for (const e of edits) {
    const d = diffPatch(s, e.layer, e.frameId, e.before, e.after, e.region);
    if (!d) continue;
    cmds.push(d.cmd);
    total += d.changed;
    box = box ? union(box, d.bbox) : d.bbox;
    lines.push(`${e.layer.name} f${frameIndex(s, frame(s, e.frameId))}: ${d.changed} px in ${d.bbox.x},${d.bbox.y} ${d.bbox.w}x${d.bbox.h}`);
  }
  if (!cmds.length) return [{ type: "text", text: `${label}: no pixels changed.` }];
  host.apply(cmds, label);
  if (box) host.cursor(box.x + Math.floor(box.w / 2), box.y + Math.floor(box.h / 2));
  const out: ContentBlock[] = [{ type: "text", text: `${label}: ${total} px changed.\n${lines.slice(0, 12).join("\n")}` }];
  if (preview && box) out.push(previewBlock(s, frame(s, edits[0]!.frameId).id, box));
  return out;
}

const union = (a: Region, b: Region): Region => {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};

/** Small zoomed preview around a region (padded by 2px), long side ≤ 256px. */
export function previewBlock(s: Sprite, frameId: string, r: Region): ContentBlock {
  const pad = 2;
  const x = Math.max(0, r.x - pad), y = Math.max(0, r.y - pad);
  const w = Math.min(s.width - x, r.w + pad * 2), h = Math.min(s.height - y, r.h + pad * 2);
  const img = crop(composite(s, frameId), x, y, w, h);
  const k = Math.min(16, autoScale(w, h, 256));
  return image(renderForAI(img, { scale: k, grid: k >= 6, coords: k >= 6, origin: [x, y] }));
}
