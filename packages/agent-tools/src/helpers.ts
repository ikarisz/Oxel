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
export const FramesRef = z
  .union([z.literal("all"), z.array(FrameRef).min(1), FrameRef])
  .optional()
  .describe('Frames to process (default [0]); single frame, list of frames, or "all"');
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
  if (l.kind === "reference") throw new ToolError(`Layer "${l.name}" is a reference layer; draw on a raster layer.`);
  if (l.locked) throw new ToolError(`Layer "${l.name}" is locked; call layer_update {patch:{locked:false}} first.`);
  return l;
}

export function frame(s: Sprite, ref: string | number | undefined): Frame {
  if (ref === undefined) return s.frames[0]!;
  let f: Frame | undefined;
  if (typeof ref === "number") {
    f = s.frames[ref];
  } else {
    const trimmed = ref.trim();
    if (!trimmed) throw new ToolError(`Frame "${ref}" not found (frames 0..${s.frames.length - 1}).`);
    f = s.frames.find((x) => x.id === trimmed) ?? (/^\d+$/.test(trimmed) ? s.frames[Number(trimmed)] : undefined);
  }
  if (!f) throw new ToolError(`Frame ${ref} not found (frames 0..${s.frames.length - 1}).`);
  return f;
}

export const frameIndex = (s: Sprite, f: Frame) => s.frames.indexOf(f);

export function frameList(s: Sprite, ref: "all" | (string | number)[] | string | number | undefined): Frame[] {
  if (ref === undefined) return [s.frames[0]!];
  if (ref === "all") return [...s.frames];
  if (Array.isArray(ref)) {
    if (!ref.length) throw new ToolError("frames list cannot be empty.");
    return ref.map((r) => frame(s, r));
  }
  return [frame(s, ref)];
}

/**
 * Unified frame resolution accepting either singular `frame` or plural `frames`.
 * Prevents Zod key-stripping from silently overwriting frame 0 on singular/plural mismatches.
 */
export function resolveFrames(
  s: Sprite,
  i: { frame?: string | number; frames?: "all" | (string | number)[] | string | number },
): Frame[] {
  if (i.frame !== undefined && i.frames !== undefined) {
    throw new ToolError('Pass either "frame" or "frames", not both.');
  }
  if (i.frames !== undefined) return frameList(s, i.frames);
  if (i.frame !== undefined) return [frame(s, i.frame)];
  return [s.frames[0]!];
}

export function resolveSingleFrame(
  s: Sprite,
  i: { frame?: string | number; frames?: "all" | (string | number)[] | string | number },
): Frame {
  const fs = resolveFrames(s, i);
  if (fs.length !== 1) throw new ToolError(`This tool operates on a single frame (got ${fs.length}); pass "frame" or a 1-element "frames".`);
  return fs[0]!;
}

/** Strict hex parser supporting #rgb, #rrggbb, #rrggbbaa. Throws ToolError on invalid input. */
export function parseHexColor(hex: string): number {
  const raw = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    const expanded = `${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`;
    return parseHex(`#${expanded}`);
  }
  if (/^[0-9a-fA-F]{6}$/.test(raw) || /^[0-9a-fA-F]{8}$/.test(raw)) {
    return parseHex(`#${raw}`);
  }
  throw new ToolError(`Invalid hex color "${hex}". Use "#rrggbb", "#rgb", or "#rrggbbaa".`);
}

export function color(s: Sprite, c: number | string): number {
  if (s.colorMode === "indexed") {
    if (typeof c !== "number") throw new ToolError(`Sprite is indexed: use a palette index (0..${s.palette.colors.length - 1}), not "${c}".`);
    if (c < 0 || c >= s.palette.colors.length) throw new ToolError(`Palette index ${c} out of range 0..${s.palette.colors.length - 1}.`);
    return c;
  }
  if (typeof c === "number") {
    if (c === 0) return 0;
    const pc = s.palette.colors[c];
    if (pc === undefined) throw new ToolError(`Sprite is rgba: use "#rrggbb" (or a swatch index 0..${s.palette.colors.length - 1}).`);
    return pc;
  }
  return parseHexColor(c);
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

export function emptyGrid(s: Sprite, len = s.width * s.height): Grid {
  return s.colorMode === "indexed" ? new Uint8Array(len) : new Uint32Array(len);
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

export interface GridEdit {
  layer: Layer;
  frameId: string;
  before: Grid;
  after: Grid;
  region?: Region;
}

export interface CommitExtra {
  preCmds?: Command[];
  postCmds?: Command[];
}

/**
 * Apply full-grid edits (and optional pre/post commands) as ONE atomic undo group; returns summary + preview.
 */
export function commitGrids(
  host: ToolHost,
  label: string,
  edits: GridEdit[],
  preview = true,
  extra?: CommitExtra,
): ContentBlock[] {
  const s = sprite(host);
  const patchCmds: Command[] = [];
  let total = 0;
  let box: Region | null = null;
  let previewFrameId: string | null = null;
  let previewBox: Region | null = null;
  const previewLayers = new Set<string>();
  const changedMeta: { layerName: string; frameId: string; changed: number; bbox: Region }[] = [];

  for (const e of edits) {
    const d = diffPatch(s, e.layer, e.frameId, e.before, e.after, e.region);
    if (!d) continue;
    patchCmds.push(d.cmd);
    total += d.changed;
    box = box ? union(box, d.bbox) : d.bbox;
    if (previewFrameId === null) {
      previewFrameId = e.frameId;
      previewBox = d.bbox;
      previewLayers.add(e.layer.id);
    } else if (previewFrameId === e.frameId) {
      previewBox = previewBox ? union(previewBox, d.bbox) : d.bbox;
      previewLayers.add(e.layer.id);
    }
    changedMeta.push({ layerName: e.layer.name, frameId: e.frameId, changed: d.changed, bbox: d.bbox });
  }

  const allCmds: Command[] = [...(extra?.preCmds ?? []), ...patchCmds, ...(extra?.postCmds ?? [])];
  if (!allCmds.length) return [{ type: "text", text: `${label}: no pixels changed.` }];

  host.apply(allCmds, label);
  const sAfter = sprite(host);
  if (box) host.cursor(box.x + Math.floor(box.w / 2), box.y + Math.floor(box.h / 2));

  if (!patchCmds.length) return [{ type: "text", text: `${label}: no pixels changed.` }];

  const lines = changedMeta.map((m) => {
    const f = sAfter.frames.find((x) => x.id === m.frameId);
    const fi = f ? frameIndex(sAfter, f) : 0;
    return `${m.layerName} f${fi}: ${m.changed} px in ${m.bbox.x},${m.bbox.y} ${m.bbox.w}x${m.bbox.h}`;
  });

  const out: ContentBlock[] = [{ type: "text", text: `${label}: ${total} px changed.\n${lines.slice(0, 12).join("\n")}` }];
  if (preview && previewFrameId && previewBox) {
    out.push(previewBlock(sAfter, previewFrameId, previewBox, [...previewLayers]));
  }
  return out;
}

const union = (a: Region, b: Region): Region => {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};

/** Small zoomed preview around a region (padded by 2px), long side ≤ 256px. */
export function previewBlock(s: Sprite, frameId: string, r: Region, editedLayerIds?: string[]): ContentBlock {
  const pad = 2;
  const x = Math.max(0, r.x - pad), y = Math.max(0, r.y - pad);
  const w = Math.min(s.width - x, r.w + pad * 2), h = Math.min(s.height - y, r.h + pad * 2);
  const allHidden =
    editedLayerIds !== undefined &&
    editedLayerIds.length > 0 &&
    editedLayerIds.every((id) => {
      const l = s.layers.find((x) => x.id === id);
      return l ? !l.visible : false;
    });
  const comp = allHidden ? composite(s, frameId, { layers: editedLayerIds, ignoreHidden: true }) : composite(s, frameId);
  const img = crop(comp, x, y, w, h);
  const k = Math.min(16, autoScale(w, h, 256));
  return image(renderForAI(img, { scale: k, grid: k >= 6, coords: k >= 6, origin: [x, y] }));
}
