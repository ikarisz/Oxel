import type { Image } from "../render/composite";
import type { Region } from "../model/types";

/**
 * Analysis helpers used by the AI's `analyze` tool (docs/AI-TOOLS.md §3.1).
 * They work on value grids (palette indices or packed colors, 0 = empty) or rendered images.
 */

export interface ColorCount {
  value: number;
  count: number;
}

export function colorStats(values: ArrayLike<number>): ColorCount[] {
  const counts = new Map<number, number>();
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (v !== 0) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);
}

/**
 * Orphan pixels: non-empty pixels whose 8 neighbors all hold a different value.
 * Usually noise left by downscaling or careless shading.
 */
export function findOrphans(values: ArrayLike<number>, w: number, h: number, limit = 50): [number, number][] {
  const out: [number, number][] = [];
  for (let y = 0; y < h && out.length < limit; y++)
    for (let x = 0; x < w && out.length < limit; x++) {
      const v = values[y * w + x]!;
      if (v === 0) continue;
      let alone = true;
      for (let dy = -1; dy <= 1 && alone; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx, ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < w && ny < h && values[ny * w + nx] === v) { alone = false; break; }
        }
      if (alone) out.push([x, y]);
    }
  return out;
}

export interface Silhouette {
  bbox: Region | null;
  area: number;
  /** Fraction of the bbox that is filled (low = spindly / noisy shape). */
  fill: number;
  /** Number of separate 8-connected islands. */
  islands: number;
}

export function silhouette(img: Image, alphaThreshold = 1): Silhouette {
  const { width: w, height: h, data } = img;
  const solid = new Uint8Array(w * h);
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1, area = 0;
  for (let i = 0; i < w * h; i++) {
    if (data[i * 4 + 3]! < alphaThreshold) continue;
    solid[i] = 1;
    area++;
    const x = i % w, y = Math.floor(i / w);
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  if (!area) return { bbox: null, area: 0, fill: 0, islands: 0 };
  const seen = new Uint8Array(w * h);
  let islands = 0;
  for (let i = 0; i < w * h; i++) {
    if (!solid[i] || seen[i]) continue;
    islands++;
    const stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const j = stack.pop()!;
      const x = j % w, y = Math.floor(j / w);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const k = ny * w + nx;
          if (solid[k] && !seen[k]) { seen[k] = 1; stack.push(k); }
        }
    }
  }
  const bbox = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  return { bbox, area, fill: area / (bbox.w * bbox.h), islands };
}

export interface ImageDiff {
  changed: number;
  bbox: Region | null;
}

export function diffImages(a: Image, b: Image): ImageDiff {
  if (a.width !== b.width || a.height !== b.height) throw new Error("images differ in size");
  let changed = 0, x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let i = 0; i < a.width * a.height; i++) {
    const o = i * 4;
    if (a.data[o] === b.data[o] && a.data[o + 1] === b.data[o + 1] && a.data[o + 2] === b.data[o + 2] && a.data[o + 3] === b.data[o + 3]) continue;
    changed++;
    const x = i % a.width, y = Math.floor(i / a.width);
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return { changed, bbox: changed ? { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } : null };
}
