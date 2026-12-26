import type { Region, Sprite } from "../model/types";
import { heightFromSilhouette, normalMap } from "../ops/lighting";
import { composite, type CompositeOptions, type Image } from "./composite";
import { autoScale, drawOverlayDigits, renderForAI, scaleNearest } from "./overlay";

export interface SheetFrame {
  index: number;
  frameId: string;
  rect: Region;
  durationMs: number;
  /** True when packed with `trim: true`. */
  trimmed?: boolean;
  /** Bounds of trimmed pixels within the full (scaled) sprite frame. */
  spriteSourceSize?: Region;
  /** Full (scaled) sprite frame dimensions. */
  sourceSize?: { w: number; h: number };
}

export interface Sheet {
  image: Image;
  frames: SheetFrame[];
  columns: number;
  /** Scale factor used when packing (default 1). */
  scale?: number;
}

export interface PackSheetOptions {
  frames?: number[];
  columns?: number;
  scale?: number;
  padding?: number;
  trim?: boolean;
  composite?: CompositeOptions;
}

/** Pack frames into a grid sheet (optionally scaled, trimmed, and padded). */
export function packSheet(sprite: Sprite, opts: PackSheetOptions = {}): Sheet {
  const idx = opts.frames ?? sprite.frames.map((_, i) => i);
  const k = opts.scale ?? 1;
  const pad = opts.padding ?? 0;
  if (!Number.isInteger(k) || k < 1) throw new Error("scale must be a positive integer");
  if (!Number.isInteger(pad) || pad < 0) throw new Error("padding must be a non-negative integer");
  if (idx.length === 0) {
    return { image: { width: 0, height: 0, data: new Uint8ClampedArray(0) }, frames: [], columns: 0, scale: k };
  }
  const fw = sprite.width * k, fh = sprite.height * k;
  const cols = Math.max(1, opts.columns ?? Math.min(idx.length, Math.ceil(Math.sqrt(idx.length * (fh / fw))) || 1));

  if (opts.trim) {
    const rendered = idx.map((fi) => {
      const frame = sprite.frames[fi];
      if (!frame) throw new Error(`frame index ${fi} out of range`);
      let img = composite(sprite, frame.id, { includeNonExportable: false, ...opts.composite });
      if (k > 1) img = scaleNearest(img, k);
      const box = opaqueBounds(img);
      return { fi, frame, img, box };
    });
    const rows = Math.ceil(rendered.length / cols);
    const rowWidths: number[] = [];
    const rowHeights: number[] = [];
    for (let r = 0; r < rows; r++) {
      let rw = 0, rh = 0;
      const start = r * cols, end = Math.min(rendered.length, start + cols);
      for (let i = start; i < end; i++) {
        const b = rendered[i]!.box;
        if (i > start) rw += pad;
        rw += b.w;
        if (b.h > rh) rh = b.h;
      }
      rowWidths.push(rw);
      rowHeights.push(rh);
    }
    const W = Math.max(1, ...rowWidths);
    const H = Math.max(1, rowHeights.reduce((a, b) => a + b, 0) + (rows - 1) * pad);
    const data = new Uint8ClampedArray(W * H * 4);
    const frames: SheetFrame[] = [];
    let oy = 0;
    for (let r = 0; r < rows; r++) {
      let ox = 0;
      const start = r * cols, end = Math.min(rendered.length, start + cols);
      for (let i = start; i < end; i++) {
        const { fi, frame, img, box } = rendered[i]!;
        for (let y = 0; y < box.h; y++) {
          const srcOff = ((box.y + y) * fw + box.x) * 4;
          const dstOff = ((oy + y) * W + ox) * 4;
          data.set(img.data.subarray(srcOff, srcOff + box.w * 4), dstOff);
        }
        frames.push({
          index: fi,
          frameId: frame.id,
          rect: { x: ox, y: oy, w: box.w, h: box.h },
          durationMs: frame.durationMs,
          trimmed: true,
          spriteSourceSize: { ...box },
          sourceSize: { w: fw, h: fh },
        });
        ox += box.w + pad;
      }
      oy += rowHeights[r]! + pad;
    }
    return { image: { width: W, height: H, data }, frames, columns: cols, scale: k };
  }

  const rows = Math.ceil(idx.length / cols);
  const W = cols * fw + (cols - 1) * pad, H = rows * fh + (rows - 1) * pad;
  const data = new Uint8ClampedArray(Math.max(1, W * H) * 4);
  const frames: SheetFrame[] = [];
  idx.forEach((fi, n) => {
    const frame = sprite.frames[fi];
    if (!frame) throw new Error(`frame index ${fi} out of range`);
    let img = composite(sprite, frame.id, { includeNonExportable: false, ...opts.composite });
    if (k > 1) img = scaleNearest(img, k);
    const ox = (n % cols) * (fw + pad), oy = Math.floor(n / cols) * (fh + pad);
    for (let y = 0; y < fh; y++) data.set(img.data.subarray(y * fw * 4, (y + 1) * fw * 4), ((oy + y) * W + ox) * 4);
    frames.push({ index: fi, frameId: frame.id, rect: { x: ox, y: oy, w: fw, h: fh }, durationMs: frame.durationMs });
  });
  return { image: { width: W, height: H, data }, frames, columns: cols, scale: k };
}

export interface NormalSheetOptions {
  frames?: number[];
  columns?: number;
  scale?: number;
  padding?: number;
  /** Normal-map bevel strength when auto-generating from silhouette. Default 2. */
  strength?: number;
  /** Specific normal layer id to prefer; null forces auto-generation from silhouette. */
  normalLayerId?: string | null;
  composite?: CompositeOptions;
}

/**
 * Pack a tangent-space normal-map sprite sheet (`sheet_n.png`) aligned pixel-for-pixel with `packSheet`.
 * Uses an existing normal layer if present (unless `normalLayerId: null`), otherwise generates
 * normals from each frame's composited silhouette via `heightFromSilhouette` + `normalMap`.
 */
export function packNormalSheet(sprite: Sprite, opts: NormalSheetOptions = {}): Sheet {
  const idx = opts.frames ?? sprite.frames.map((_, i) => i);
  const k = opts.scale ?? 1;
  const pad = opts.padding ?? 0;
  if (!Number.isInteger(k) || k < 1) throw new Error("scale must be a positive integer");
  if (!Number.isInteger(pad) || pad < 0) throw new Error("padding must be a non-negative integer");
  if (idx.length === 0) {
    return { image: { width: 0, height: 0, data: new Uint8ClampedArray(0) }, frames: [], columns: 0, scale: k };
  }
  const fw = sprite.width * k, fh = sprite.height * k;
  const cols = Math.max(1, opts.columns ?? Math.min(idx.length, Math.ceil(Math.sqrt(idx.length * (fh / fw))) || 1));
  const rows = Math.ceil(idx.length / cols);
  const W = cols * fw + (cols - 1) * pad, H = rows * fh + (rows - 1) * pad;
  const data = new Uint8ClampedArray(Math.max(1, W * H) * 4);
  const frames: SheetFrame[] = [];
  const strength = opts.strength ?? 2;

  const autoNormalLayer = opts.normalLayerId === null
    ? null
    : opts.normalLayerId
      ? sprite.layers.find((l) => l.id === opts.normalLayerId) ?? null
      : sprite.layers.find((l) => l.role === "normal" && l.visible) ?? null;

  idx.forEach((fi, n) => {
    const frame = sprite.frames[fi];
    if (!frame) throw new Error(`frame index ${fi} out of range`);
    let normImg: Image | null = null;
    if (autoNormalLayer) {
      const candidate = composite(sprite, frame.id, { layers: [autoNormalLayer.id], ignoreHidden: true, includeNonExportable: true });
      let hasPixels = false;
      for (let i = 3; i < candidate.data.length; i += 4) if (candidate.data[i]! > 0) { hasPixels = true; break; }
      if (hasPixels) normImg = candidate;
    }
    if (!normImg) {
      const base = composite(sprite, frame.id, { includeNonExportable: false, ...opts.composite });
      const solid = new Uint8Array(sprite.width * sprite.height);
      for (let i = 0; i < solid.length; i++) solid[i] = base.data[i * 4 + 3]! > 0 ? 1 : 0;
      const height = heightFromSilhouette(solid, sprite.width, sprite.height);
      const packed = normalMap(height, solid, sprite.width, sprite.height, strength);
      const buf = new Uint8ClampedArray(sprite.width * sprite.height * 4);
      for (let i = 0; i < packed.length; i++) {
        const c = packed[i]!;
        if (!c) continue;
        buf[i * 4] = (c >>> 24) & 255;
        buf[i * 4 + 1] = (c >>> 16) & 255;
        buf[i * 4 + 2] = (c >>> 8) & 255;
        buf[i * 4 + 3] = c & 255;
      }
      normImg = { width: sprite.width, height: sprite.height, data: buf };
    }
    if (k > 1) normImg = scaleNearest(normImg, k);
    const ox = (n % cols) * (fw + pad), oy = Math.floor(n / cols) * (fh + pad);
    for (let y = 0; y < fh; y++) data.set(normImg.data.subarray(y * fw * 4, (y + 1) * fw * 4), ((oy + y) * W + ox) * 4);
    frames.push({ index: fi, frameId: frame.id, rect: { x: ox, y: oy, w: fw, h: fh }, durationMs: frame.durationMs });
  });

  return { image: { width: W, height: H, data }, frames, columns: cols, scale: k };
}

/** Alias for `packNormalSheet`. */
export const normalSheet = packNormalSheet;

function opaqueBounds(img: Image): Region {
  let minX = img.width, minY = img.height, maxX = -1, maxY = -1;
  for (let y = 0; y < img.height; y++)
    for (let x = 0; x < img.width; x++) {
      if (img.data[(y * img.width + x) * 4 + 3]! > 0) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  if (maxX < minX) return { x: 0, y: 0, w: 1, h: 1 };
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/**
 * Contact sheet for the AI: frames side by side with frame numbers, optional baseline/center guides
 * and onion skin — Claude cannot watch an animated GIF, so this replaces it.
 */
export function contactSheet(sprite: Sprite, frames: number[], o: { scale?: number; onion?: boolean; guides?: ("baseline" | "center" | "bbox")[]; layers?: string[] } = {}): Image {
  if (frames.length === 0) {
    return { width: 1, height: 1, data: new Uint8ClampedArray([40, 40, 40, 255]) };
  }
  const k = o.scale ?? Math.max(1, Math.min(autoScale(sprite.width * frames.length, sprite.height, 1400), 10));
  if (!Number.isInteger(k) || k < 1) throw new Error("scale must be a positive integer");
  const gap = 4;
  const label = 14;
  const cells = frames.map((fi) => {
    const f = sprite.frames[fi];
    if (!f) throw new Error(`frame index ${fi} out of range`);
    const copts: CompositeOptions = { includeNonExportable: false };
    if (o.onion) copts.onion = { prev: 1, next: 0, opacity: 0.25 };
    if (o.layers) copts.layers = o.layers;
    return renderForAI(composite(sprite, f.id, copts), { scale: k, grid: k >= 6, coords: false });
  });
  const cw = sprite.width * k, ch = sprite.height * k;
  const W = frames.length * (cw + gap) - gap, H = ch + label;
  const data = new Uint8ClampedArray(W * H * 4).fill(40);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  cells.forEach((img, n) => {
    const ox = n * (cw + gap);
    for (let y = 0; y < ch; y++) data.set(img.data.subarray(y * cw * 4, (y + 1) * cw * 4), ((y + label) * W + ox) * 4);
    drawOverlayDigits(data, W, String(frames[n]), ox + 2, 2, [235, 235, 235], ox + cw);
    const guide = (x: number, y: number, rgb: [number, number, number]) => {
      if (x < 0 || y < 0 || x >= W || y >= H) return;
      const i = (y * W + x) * 4;
      data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2];
    };
    const gopts: CompositeOptions = { includeNonExportable: false };
    if (o.layers) gopts.layers = o.layers;
    const img1 = composite(sprite, sprite.frames[frames[n]!]!.id, gopts);
    let minY = Infinity, maxY = -1, minX = Infinity, maxX = -1;
    for (let i = 0; i < sprite.width * sprite.height; i++)
      if (img1.data[i * 4 + 3]) {
        const x = i % sprite.width, y = Math.floor(i / sprite.width);
        minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
    if (o.guides?.includes("baseline") && maxY >= 0) for (let x = 0; x < cw; x++) guide(ox + x, label + (maxY + 1) * k - 1, [255, 60, 60]);
    if (o.guides?.includes("center")) for (let y = 0; y < ch; y++) guide(ox + Math.floor(cw / 2), label + y, [60, 200, 255]);
    if (o.guides?.includes("bbox") && maxY >= 0)
      for (let x = minX * k; x <= (maxX + 1) * k - 1; x++) { guide(ox + x, label + minY * k, [255, 220, 0]); guide(ox + x, label + (maxY + 1) * k - 1, [255, 220, 0]); }
  });
  return { width: W, height: H, data };
}
