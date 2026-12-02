import type { Region, Sprite } from "../model/types";
import { composite, type CompositeOptions, type Image } from "./composite";
import { autoScale, renderForAI, scaleNearest } from "./overlay";

export interface SheetFrame {
  index: number;
  frameId: string;
  rect: Region;
  durationMs: number;
}

export interface Sheet {
  image: Image;
  frames: SheetFrame[];
  columns: number;
}

/** Pack frames into a grid sheet (optionally scaled, with padding). */
export function packSheet(sprite: Sprite, opts: { frames?: number[]; columns?: number; scale?: number; padding?: number; composite?: CompositeOptions } = {}): Sheet {
  const idx = opts.frames ?? sprite.frames.map((_, i) => i);
  const k = opts.scale ?? 1, pad = opts.padding ?? 0;
  const fw = sprite.width * k, fh = sprite.height * k;
  const cols = Math.max(1, opts.columns ?? Math.min(idx.length, Math.ceil(Math.sqrt(idx.length * (fh / fw)) * (fw >= fh ? 1 : 1)) || 1));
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
  return { image: { width: W, height: H, data }, frames, columns: cols };
}

/**
 * Contact sheet for the AI: frames side by side with frame numbers, optional baseline/center guides
 * and onion skin — Claude cannot watch an animated GIF, so this replaces it.
 */
export function contactSheet(sprite: Sprite, frames: number[], o: { scale?: number; onion?: boolean; guides?: ("baseline" | "center" | "bbox")[]; layers?: string[] } = {}): Image {
  const k = o.scale ?? Math.max(1, Math.min(autoScale(sprite.width * frames.length, sprite.height, 1400), 10));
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
    drawDigits(data, W, String(frames[n]), ox + 2, 2);
    const guide = (x: number, y: number, rgb: [number, number, number]) => {
      if (x < 0 || y < 0 || x >= W || y >= H) return;
      const i = (y * W + x) * 4;
      data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2];
    };
    const img1 = composite(sprite, sprite.frames[frames[n]!]!.id, { includeNonExportable: false });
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

const DIGITS: Record<string, string> = {
  "0": "111101101101111", "1": "010110010010111", "2": "111001111100111", "3": "111001111001111", "4": "101101111001001",
  "5": "111100111001111", "6": "111100111101111", "7": "111001010010010", "8": "111101111101111", "9": "111101111001111",
};
function drawDigits(data: Uint8ClampedArray, W: number, s: string, x0: number, y0: number) {
  [...s].forEach((ch, ci) => {
    const g = DIGITS[ch];
    if (!g) return;
    for (let i = 0; i < 15; i++) {
      if (g[i] !== "1") continue;
      for (let sy = 0; sy < 2; sy++)
        for (let sx = 0; sx < 2; sx++) {
          const x = x0 + ci * 8 + (i % 3) * 2 + sx, y = y0 + Math.floor(i / 3) * 2 + sy;
          const o = (y * W + x) * 4;
          data[o] = data[o + 1] = data[o + 2] = 235;
        }
    }
  });
}
