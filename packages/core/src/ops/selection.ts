/**
 * Pure selection mask helpers (rect, ellipse, polygon/lasso, magic-wand) and pixel extraction/move.
 * Masks are `Uint8Array` of length `w * h` where 1 = selected and 0 = unselected.
 */
import { unpack } from "../model/color";
import type { Color, Region } from "../model/types";
import { ellipse, floodMask, polygon, rect, type Point } from "../raster/primitives";
import type { Grid } from "./grid-ops";

export type SelectionOp = "replace" | "add" | "subtract" | "intersect";

const likeGrid = (g: Grid, n = g.length): Grid => (g instanceof Uint8Array ? new Uint8Array(n) : new Uint32Array(n));

/** Combine a new selection mask with an existing one using replace/add/subtract/intersect. */
export function combineSelection(base: Uint8Array | null, incoming: Uint8Array, op: SelectionOp = "replace"): Uint8Array {
  const n = incoming.length;
  const out = new Uint8Array(n);
  if (!base || op === "replace") {
    for (let i = 0; i < n; i++) out[i] = incoming[i] ? 1 : 0;
    return out;
  }
  if (base.length !== n) throw new Error(`selection mask size mismatch: ${base.length} != ${n}`);
  for (let i = 0; i < n; i++) {
    const a = base[i] ? 1 : 0;
    const b = incoming[i] ? 1 : 0;
    switch (op) {
      case "add": out[i] = a | b; break;
      case "subtract": out[i] = a && !b ? 1 : 0; break;
      case "intersect": out[i] = a & b; break;
    }
  }
  return out;
}

/** Invert a selection mask (0 <-> 1). */
export function invertSelection(mask: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) out[i] = mask[i] ? 0 : 1;
  return out;
}

/** Tight bounding box of selected pixels, or null when empty. */
export function selectionBounds(mask: ArrayLike<number>, w: number, h: number): Region | null {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (mask[y * w + x]) {
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
      }
  return x1 < x0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Rectangular selection mask clipped to w×h. */
export function rectSelection(w: number, h: number, region: Region): Uint8Array {
  const mask = new Uint8Array(w * h);
  if (region.w <= 0 || region.h <= 0) return mask;
  for (const [x, y] of rect(region, true)) {
    if (x >= 0 && y >= 0 && x < w && y < h) mask[y * w + x] = 1;
  }
  return mask;
}

/** Elliptical selection mask clipped to w×h. */
export function ellipseSelection(w: number, h: number, region: Region): Uint8Array {
  const mask = new Uint8Array(w * h);
  if (region.w <= 0 || region.h <= 0) return mask;
  for (const [x, y] of ellipse(region, true)) {
    if (x >= 0 && y >= 0 && x < w && y < h) mask[y * w + x] = 1;
  }
  return mask;
}

/** Polygon / lasso selection mask clipped to w×h. */
export function polygonSelection(w: number, h: number, points: Point[]): Uint8Array {
  const mask = new Uint8Array(w * h);
  if (points.length === 0) return mask;
  for (const [x, y] of polygon(points)) {
    if (x >= 0 && y >= 0 && x < w && y < h) mask[y * w + x] = 1;
  }
  return mask;
}

export interface MagicWandOptions {
  /** Select only 4-connected pixels (default true). False selects matching pixels globally. */
  contiguous?: boolean;
  /** Per-channel RGBA tolerance 0..255 (default 0 = exact value match). */
  tolerance?: number;
  /** Palette for indexed grids when tolerance > 0. */
  palette?: Color[];
}

/**
 * Magic-wand flood selection starting at `(x, y)` on a value grid (indexed or RGBA).
 * Supports contiguous/global selection and optional color tolerance (0..255).
 */
export function magicWandSelection(
  values: ArrayLike<number>,
  w: number,
  h: number,
  x: number,
  y: number,
  opts: MagicWandOptions = {},
): Uint8Array {
  const ix = Math.floor(x), iy = Math.floor(y);
  const contiguous = opts.contiguous ?? true;
  const tol = Math.max(0, opts.tolerance ?? 0);
  if (ix < 0 || iy < 0 || ix >= w || iy >= h) return new Uint8Array(w * h);
  if (tol === 0) return floodMask(values, w, h, ix, iy, contiguous);

  const isRgba = values instanceof Uint32Array;
  const palette = opts.palette;
  const toRgba = (v: number): [number, number, number, number] => {
    if (isRgba) return unpack(v);
    if (palette && v >= 0 && v < palette.length) return unpack(palette[v]!);
    return [v, v, v, v === 0 ? 0 : 255];
  };
  const seed = toRgba(values[iy * w + ix]!);
  const matches = (v: number): boolean => {
    const c = toRgba(v);
    return (
      Math.abs(c[0] - seed[0]) <= tol &&
      Math.abs(c[1] - seed[1]) <= tol &&
      Math.abs(c[2] - seed[2]) <= tol &&
      Math.abs(c[3] - seed[3]) <= tol
    );
  };

  const mask = new Uint8Array(w * h);
  if (!contiguous) {
    for (let i = 0; i < w * h; i++) if (matches(values[i]!)) mask[i] = 1;
    return mask;
  }
  const stack: number[] = [iy * w + ix];
  while (stack.length) {
    const i = stack.pop()!;
    if (mask[i] || !matches(values[i]!)) continue;
    const row = Math.floor(i / w);
    let l = i, r = i;
    while (l % w > 0 && !mask[l - 1] && matches(values[l - 1]!)) l--;
    while (r % w < w - 1 && !mask[r + 1] && matches(values[r + 1]!)) r++;
    for (let j = l; j <= r; j++) {
      mask[j] = 1;
      if (row > 0 && !mask[j - w] && matches(values[j - w]!)) stack.push(j - w);
      if (row < h - 1 && !mask[j + w] && matches(values[j + w]!)) stack.push(j + w);
    }
  }
  return mask;
}

/** Extract selected pixels into a tightly bounded sub-grid and sub-mask (or null if selection is empty). */
export function extractSelectedPixels(
  grid: Grid,
  w: number,
  h: number,
  mask: ArrayLike<number>,
): { region: Region; pixels: Grid; mask: Uint8Array } | null {
  const region = selectionBounds(mask, w, h);
  if (!region) return null;
  const pixels = likeGrid(grid, region.w * region.h);
  const subMask = new Uint8Array(region.w * region.h);
  for (let y = 0; y < region.h; y++)
    for (let x = 0; x < region.w; x++) {
      const si = (region.y + y) * w + (region.x + x);
      const di = y * region.w + x;
      if (mask[si]) {
        pixels[di] = grid[si]!;
        subMask[di] = 1;
      }
    }
  return { region, pixels, mask: subMask };
}

/**
 * Pure move of selected pixels by `(dx, dy)` within a `w×h` grid.
 * Clears source pixels when `clearSource !== false` and returns the new grid and shifted mask.
 */
export function moveSelection(
  grid: Grid,
  w: number,
  h: number,
  mask: ArrayLike<number>,
  dx: number,
  dy: number,
  opts: { clearSource?: boolean } = {},
): { grid: Grid; mask: Uint8Array } {
  const clearSource = opts.clearSource !== false;
  const out = grid.slice() as Grid;
  const nextMask = new Uint8Array(w * h);
  const idx = Math.round(dx), idy = Math.round(dy);
  if (clearSource) {
    for (let i = 0; i < w * h; i++) if (mask[i]) out[i] = 0;
  }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const si = y * w + x;
      if (!mask[si]) continue;
      const nx = x + idx, ny = y + idy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const di = ny * w + nx;
      nextMask[di] = 1;
      const v = grid[si]!;
      if (v !== 0) out[di] = v;
    }
  return { grid: out, mask: nextMask };
}
