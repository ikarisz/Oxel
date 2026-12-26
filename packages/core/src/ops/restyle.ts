import { labToLch, rgbToOklab, type Lab } from "../color/oklab";
import { unpack } from "../model/color";
import type { Color } from "../model/types";
import { heightFromSilhouette } from "./lighting";
import type { Grid } from "./grid-ops";

/**
 * "Flatten + reshade": turn noisy pixelized/painted colors into clean material ramps with one
 * consistent light. Materials = groups of palette colors that are the same surface in different
 * light (yellow fur in shadow and in light). Kept colors (outlines, pupils, glints) stay as drawn.
 */
export interface Material {
  indices: number[];
  /** Pixel-weighted mean color: the material's base (mid-ramp) color. */
  base: Color;
  pixels: number;
}

const lab = (c: Color): Lab => {
  const [r, g, b] = unpack(c);
  return rgbToOklab(r, g, b);
};

/** Colors that should never be reshaded: dark lines and features (eyes, mouth), greys, near-white glints. */
export function autoKeep(palette: Color[], used: number[]): number[] {
  return used.filter((i) => {
    const c = palette[i];
    if (c === undefined) return false;
    const [L, a, b] = lab(c);
    const C = Math.hypot(a, b);
    return L < 0.42 || (C < 0.05 && L < 0.6) || (L > 0.95 && C < 0.03);
  });
}

/**
 * Group used colors into materials: agglomerative merge by hue/chroma distance (lightness counts
 * little, because the same material spans light and shadow). threshold ~0.06–0.12.
 */
export function groupMaterials(grid: Grid, palette: Color[], keep: Set<number>, threshold = 0.09): Material[] {
  const count = new Map<number, number>();
  for (const v of grid) if (v && !keep.has(v) && palette[v] !== undefined) count.set(v, (count.get(v) ?? 0) + 1);
  type G = { indices: number[]; n: number; L: number; a: number; b: number };
  let groups: G[] = [...count].map(([i, n]) => {
    const [L, a, b] = lab(palette[i]!);
    return { indices: [i], n, L, a, b };
  });
  const dist = (p: G, q: G) => {
    const [, Cp, hp] = labToLch([p.L, p.a, p.b]), [, Cq, hq] = labToLch([q.L, q.a, q.b]);
    const dh = Math.abs(Math.atan2(Math.sin(hp - hq), Math.cos(hp - hq)));
    const chroma = Math.min(Cp, Cq);
    // hue difference only matters when both colors are chromatic
    return Math.hypot(Math.abs(Cp - Cq) * 0.8, dh * Math.min(0.2, chroma) * 1.2, (p.L - q.L) * 0.5);
  };
  for (;;) {
    let best = Infinity, bi = -1, bj = -1;
    for (let i = 0; i < groups.length; i++)
      for (let j = i + 1; j < groups.length; j++) {
        const d = dist(groups[i]!, groups[j]!);
        if (d < best) [best, bi, bj] = [d, i, j];
      }
    if (bi < 0 || best > threshold) break;
    const p = groups[bi]!, q = groups[bj]!, n = p.n + q.n;
    groups[bi] = { indices: [...p.indices, ...q.indices], n, L: (p.L * p.n + q.L * q.n) / n, a: (p.a * p.n + q.a * q.n) / n, b: (p.b * p.n + q.b * q.n) / n };
    groups = groups.filter((_, k) => k !== bj);
  }
  return groups
    .sort((p, q) => q.n - p.n)
    .map((g) => {
      // base = the most used member color, nudged toward the mean (keeps the reference's main tone)
      const top = g.indices.reduce((x, y) => ((count.get(y) ?? 0) > (count.get(x) ?? 0) ? y : x));
      return { indices: g.indices, base: palette[top]!, pixels: g.n };
    });
}

export interface ReshadeOptions {
  /** Direction toward the light in screen space (y down): top-left = [-1,-1]. */
  light: [number, number];
  /** Pixel values that act as form boundaries and are never changed (outlines, inner lines). */
  keep: Set<number>;
  /** Kept colors that separate forms (dark lines). Other kept pixels (glints, small props) count as part of the surrounding form. Default: all of keep. */
  boundary?: Set<number>;
  /** Material per palette index → its ramp (palette indices, dark → light). */
  rampOf: Map<number, number[]>;
  /** 0..1 how much of the ramp's dark end is used for core shadow (default 1). */
  contrast?: number;
}

/**
 * Reshade every material pixel from a volume estimate: each region enclosed by kept lines is a
 * rounded form; its normal · light picks the ramp step. Then single-pixel speckles are smoothed.
 */
export function reshadeGrid(grid: Grid, w: number, h: number, o: ReshadeOptions): Grid {
  const out = grid.slice() as Grid;
  const solid = new Uint8Array(w * h);
  const boundary = o.boundary ?? o.keep;
  for (let p = 0; p < w * h; p++) solid[p] = grid[p] && !o.keep.has(grid[p]!) && o.rampOf.has(grid[p]!) ? 1 : 0;
  // volume: material pixels plus non-boundary kept pixels (a glint or an apple does not split a form)
  const vol = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) vol[p] = solid[p] || (grid[p] && o.keep.has(grid[p]!) && !boundary.has(grid[p]!)) ? 1 : 0;
  const height = heightFromSilhouette(vol, w, h);
  const R = Math.max(2, Math.min(w, h) / 5);
  const H = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h || !vol[y * w + x] ? 0 : (height[y * w + x]! / 255) * R);
  const l = Math.hypot(o.light[0], o.light[1], 1.1);
  const L = [o.light[0] / l, o.light[1] / l, 1.1 / l];
  const step = new Int8Array(w * h).fill(-1);
  const contrast = Math.max(0.05, Number.isFinite(o.contrast) ? o.contrast! : 1);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!solid[p]) continue;
      const ramp = o.rampOf.get(grid[p]!)!;
      const gx = (H(x + 1, y) - H(x - 1, y)) / 2, gy = (H(x, y + 1) - H(x, y - 1)) / 2;
      const n = Math.hypot(gx, gy, 1);
      const lam = (-gx * L[0]! - gy * L[1]! + L[2]!) / n; // -1..1
      const mid = Math.floor((ramp.length - 1) / 2);
      const top = ramp.length - 1 - mid;
      const d = lam - L[2]!; // 0 = facing the viewer
      let s = mid;
      if (d > 0.15) s = mid + 1;
      if (d > 0.37 && top > 1) s = mid + 2;
      if (d < -0.45 / contrast) s = mid - 1;
      if (d < -1.0 / contrast) s = mid - 2;
      s = Math.max(0, Math.min(ramp.length - 1, s));
      step[p] = s;
    }
  // de-speckle: a pixel whose 4 same-material neighbours all agree on another step takes that step
  for (let pass = 0; pass < 2; pass++)
    for (let y = 1; y < h - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        const p = y * w + x;
        if (step[p]! < 0) continue;
        const ns = [p - 1, p + 1, p - w, p + w].filter((q) => step[q]! >= 0 && o.rampOf.get(grid[q]!) === o.rampOf.get(grid[p]!)).map((q) => step[q]!);
        if (ns.length >= 3 && ns.every((v) => v === ns[0]) && ns[0] !== step[p]) step[p] = ns[0]!;
      }
  for (let p = 0; p < w * h; p++) if (step[p]! >= 0) out[p] = o.rampOf.get(grid[p]!)![step[p]!]!;
  return out;
}
