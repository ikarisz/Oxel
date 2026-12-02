/**
 * Operations on value grids (palette indices or packed colors; 0 = empty), size w×h, row-major.
 * They return new arrays and never touch the document — tools turn results into cel.patch commands.
 */
import { labDist2, rgbToOklab } from "../color/oklab";
import { unpack } from "../model/color";
import type { Color, Ramp } from "../model/types";

export type Grid = Uint8Array | Uint32Array;
export type Dir = [number, number];

const like = (g: Grid, n = g.length): Grid => (g instanceof Uint8Array ? new Uint8Array(n) : new Uint32Array(n));

export const LIGHT_DIRS: Record<string, Dir> = {
  tl: [-1, -1], t: [0, -1], tr: [1, -1], l: [-1, 0], r: [1, 0], bl: [-1, 1], b: [0, 1], br: [1, 1],
};

const N4: Dir[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const N8: Dir[] = [...N4, [1, 1], [1, -1], [-1, 1], [-1, -1]];

export function solidMask(g: ArrayLike<number>): Uint8Array {
  const m = new Uint8Array(g.length);
  for (let i = 0; i < g.length; i++) m[i] = g[i] ? 1 : 0;
  return m;
}

/**
 * Outline around (outside) or along the inner edge of (inside) a solid mask.
 * corners=false gives a 4-connected-looking outline without diagonal corner pixels.
 */
export function outlineMask(solid: Uint8Array, w: number, h: number, mode: "outside" | "inside", corners: boolean): Uint8Array {
  const out = new Uint8Array(w * h);
  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? solid[y * w + x]! : 0);
  const dirs = corners ? N8 : N4;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const s = at(x, y);
      if (mode === "outside" && !s && dirs.some(([dx, dy]) => at(x + dx, y + dy))) out[y * w + x] = 1;
      if (mode === "inside" && s && dirs.some(([dx, dy]) => !at(x + dx, y + dy))) out[y * w + x] = 1;
    }
  return out;
}

/** Map each value to a ramp + position so shading can move along ramps. */
export function rampIndex(ramps: Ramp[]): Map<number, { ramp: Ramp; pos: number }> {
  const m = new Map<number, { ramp: Ramp; pos: number }>();
  for (const ramp of ramps) ramp.indices.forEach((v, pos) => { if (!m.has(v)) m.set(v, { ramp, pos }); });
  return m;
}

export function shiftOnRamp(v: number, steps: number, idx: Map<number, { ramp: Ramp; pos: number }>): number {
  const hit = idx.get(v);
  if (!hit) return v;
  const p = Math.max(0, Math.min(hit.ramp.indices.length - 1, hit.pos + steps));
  return hit.ramp.indices[p]!;
}

export interface ShadeOptions {
  /** Direction toward the light, e.g. [-1,-1] = top-left. */
  light: Dir;
  /** Shadow depth levels (1..3). */
  levels: number;
  style: "cel" | "dither" | "soft";
  /** Thickness in pixels of each band. */
  band?: number;
  highlight?: boolean;
  rim?: boolean;
  ao?: boolean;
  /** Optional height grid (0..255, same size) — higher = closer to viewer. */
  height?: ArrayLike<number>;
}

/**
 * Ramp-based shading. Returns a grid with ONLY the changed (shadow/highlight) pixels set,
 * ready to paint on a shade layer above the base.
 * A pixel is in shadow when stepping away from the light leaves the shape quickly,
 * lit when stepping toward the light leaves it quickly.
 */
export function shadeGrid(base: Grid, w: number, h: number, ramps: Ramp[], o: ShadeOptions): Grid {
  const out = like(base);
  const idx = rampIndex(ramps);
  const band = Math.max(1, o.band ?? Math.max(1, Math.round(Math.min(w, h) / 12)));
  const [lx, ly] = normalize(o.light);
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && base[y * w + x] !== 0;
  const distTo = (x: number, y: number, dx: number, dy: number, max: number) => {
    for (let d = 1; d <= max; d++) if (!inside(Math.round(x + dx * d), Math.round(y + dy * d))) return d;
    return max + 1;
  };
  const maxD = band * (o.levels + 1);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = base[y * w + x]!;
      if (!v) continue;
      let shift = 0;
      const away = distTo(x, y, -lx, -ly, maxD);
      const toward = distTo(x, y, lx, ly, maxD);
      let level = Math.ceil((maxD + 1 - away) / band) - 1;
      if (o.height) level += Math.round((128 - o.height[y * w + x]!) / 96);
      level = Math.max(0, Math.min(o.levels, level));
      if (level > 0) {
        if (o.style === "dither" && (maxD + 1 - away) % band === 1 && (x + y) % 2) level--;
        shift = -level;
      } else if (o.highlight !== false && toward <= 1) shift = 1;
      if (o.rim && shift < 0 && away <= 1 && toward > band) shift = 0;
      if (o.ao && y < h - 1 && !inside(x, y + 1) && shift === 0) shift = -1;
      if (o.style === "soft" && shift === -1 && (x + y) % 2 === 0 && level === 1) shift = 0;
      if (shift === 0) continue;
      const nv = shiftOnRamp(v, shift, idx);
      if (nv !== v) out[y * w + x] = nv;
    }
  return out;
}

const normalize = ([x, y]: Dir): Dir => {
  const l = Math.hypot(x, y) || 1;
  return [x / l, y / l];
};

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const BAYER2 = [0, 2, 3, 1];
export type DitherPattern = "checker" | "bayer2" | "bayer4" | "lines-h" | "lines-v";

/** Threshold for (x,y) in [0,1) for an ordered-dither pattern. */
export function ditherThreshold(p: DitherPattern, x: number, y: number): number {
  switch (p) {
    case "checker": return (x + y) % 2 ? 0.75 : 0.25;
    case "bayer2": return (BAYER2[(y % 2) * 2 + (x % 2)]! + 0.5) / 4;
    case "bayer4": return (BAYER4[(y % 4) * 4 + (x % 4)]! + 0.5) / 16;
    case "lines-h": return y % 2 ? 0.75 : 0.25;
    case "lines-v": return x % 2 ? 0.75 : 0.25;
  }
}

/** Mix two values over a mask: ratio 0 → all `from`, 1 → all `to`. Grid offset is used for pattern alignment. */
export function ditherFill(mask: ArrayLike<number>, w: number, h: number, from: number, to: number, pattern: DitherPattern, ratio: number | ((x: number, y: number) => number), proto: Grid, ox = 0, oy = 0): Grid {
  const out = like(proto, w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      const r = typeof ratio === "number" ? ratio : ratio(x, y);
      out[y * w + x] = r > ditherThreshold(pattern, x + ox, y + oy) ? to : from;
    }
  return out;
}

export interface CleanupReport {
  grid: Grid;
  fixed: { rule: string; at: [number, number] }[];
  /** High-contrast lone pixels kept as features (only when a palette is given). */
  kept?: [number, number][];
}

/**
 * Cleanup rules:
 * - orphans: single pixels whose 8 neighbors all differ → replaced with the most common neighbor value
 * - doubles: L-corner pixels in 1px lines (pixel-perfect pass) → set to the surrounding background
 * With `palette` (indexed grids), a lone pixel that contrasts strongly with the color that would replace it
 * is kept as a deliberate feature (pupil, eye glint, button, freckle) instead of being smoothed away.
 */
export function cleanupGrid(g: Grid, w: number, h: number, rules: ("orphans" | "doubles")[], opts: { palette?: Color[] } = {}): CleanupReport {
  const out = g.slice() as Grid;
  const fixed: CleanupReport["fixed"] = [];
  const kept: [number, number][] = [];
  const labs = opts.palette?.map((c) => { const [r, gg, b] = unpack(c); return rgbToOklab(r, gg, b); });
  const contrast = (a: number, b: number) => (labs?.[a] && labs[b] ? Math.sqrt(labDist2(labs[a]!, labs[b]!)) : 0);
  const at = (a: Grid, x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? a[y * w + x]! : 0);
  if (rules.includes("orphans")) {
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const v = at(g, x, y);
        if (!v) continue;
        const counts = new Map<number, number>();
        let same = false;
        for (const [dx, dy] of N8) {
          const n = at(g, x + dx, y + dy);
          if (n === v) { same = true; break; }
          counts.set(n, (counts.get(n) ?? 0) + 1);
        }
        if (same) continue;
        const best = [...counts].sort((a, b) => b[1] - a[1])[0]![0];
        // Isolated pixels on empty background are usually intentional (sparkles, eyes) unless crowded.
        if (best === 0 && (counts.get(0) ?? 0) >= 7) continue;
        if (best !== 0 && contrast(v, best) > 0.3) { kept.push([x, y]); continue; }
        out[y * w + x] = best;
        fixed.push({ rule: "orphans", at: [x, y] });
      }
  }
  if (rules.includes("doubles")) {
    const src = out.slice() as Grid;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const v = at(src, x, y);
        if (!v) continue;
        // Staircase corner: one vertical and one horizontal same-color neighbor that touch diagonally,
        // the inner corner between them is NOT filled, and the line continues diagonally (≥3 neighbors).
        // Plain rectangle corners have only 2 neighbors and are kept.
        const same = (dx: number, dy: number) => at(src, x + dx, y + dy) === v;
        const n8 = N8.filter(([dx, dy]) => same(dx, dy)).length;
        if (n8 < 3) continue;
        const vert = [0, 1, 0, -1].filter((_, i) => i % 2).map((dy) => dy).filter((dy) => same(0, dy));
        const horz = [1, -1].filter((dx) => same(dx, 0));
        if (vert.length !== 1 || horz.length !== 1) continue;
        if (same(horz[0]!, vert[0]!)) continue; // filled inner corner → part of a thick shape
        const bg = [...N4].map(([dx, dy]) => at(src, x + dx, y + dy)).find((n) => n !== v) ?? 0;
        out[y * w + x] = bg;
        src[y * w + x] = bg;
        fixed.push({ rule: "doubles", at: [x, y] });
      }
  }
  return { grid: out, fixed, kept };
}

export function recolorGrid(g: Grid, map: Map<number, number>): Grid {
  const out = g.slice() as Grid;
  for (let i = 0; i < out.length; i++) {
    const n = map.get(out[i]!);
    if (n !== undefined) out[i] = n;
  }
  return out;
}

// ---------- transforms ----------

export function flipGrid(g: Grid, w: number, h: number, axis: "x" | "y"): Grid {
  const out = like(g);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) out[y * w + x] = axis === "x" ? g[y * w + (w - 1 - x)]! : g[(h - 1 - y) * w + x]!;
  return out;
}

/** Shift contents; pixels moving out are dropped. */
export function shiftGrid(g: Grid, w: number, h: number, dx: number, dy: number): Grid {
  const out = like(g);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const sx = x - dx, sy = y - dy;
      if (sx >= 0 && sy >= 0 && sx < w && sy < h) out[y * w + x] = g[sy * w + sx]!;
    }
  return out;
}

/** Scale2x / EPX: doubles resolution while keeping pixel-art edges. */
export function scale2x(g: Grid, w: number, h: number): Grid {
  const out = like(g, w * h * 4);
  const at = (x: number, y: number) => g[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))]!;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = at(x, y), a = at(x, y - 1), b = at(x + 1, y), c = at(x - 1, y), d = at(x, y + 1);
      let e0 = p, e1 = p, e2 = p, e3 = p;
      if (c === a && c !== d && a !== b) e0 = a;
      if (a === b && a !== c && b !== d) e1 = b;
      if (d === c && d !== b && c !== a) e2 = c;
      if (b === d && b !== a && d !== c) e3 = d;
      const W = w * 2;
      out[(2 * y) * W + 2 * x] = e0;
      out[(2 * y) * W + 2 * x + 1] = e1;
      out[(2 * y + 1) * W + 2 * x] = e2;
      out[(2 * y + 1) * W + 2 * x + 1] = e3;
    }
  return out;
}

/**
 * RotSprite-style rotation: upscale 8× with Scale2x, rotate by nearest sampling, sample back at 1×.
 * Rotates around pivot (px, py) in source pixel coordinates; output keeps size w×h.
 */
export function rotateGrid(g: Grid, w: number, h: number, deg: number, px = w / 2, py = h / 2): Grid {
  const rad = (deg * Math.PI) / 180;
  const q = ((deg % 360) + 360) % 360;
  if (q === 0) return g.slice() as Grid;
  let big = g, bw = w, bh = h;
  for (let i = 0; i < 3; i++) { big = scale2x(big, bw, bh); bw *= 2; bh *= 2; }
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const out = like(g);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      // Inverse-rotate the destination pixel center into source space.
      const cx = x + 0.5 - px, cy = y + 0.5 - py;
      const sx = cos * cx + sin * cy + px, sy = -sin * cx + cos * cy + py;
      const bx = Math.floor(sx * 8), by = Math.floor(sy * 8);
      if (bx < 0 || by < 0 || bx >= bw || by >= bh) continue;
      out[y * w + x] = big[by * bw + bx]!;
    }
  return out;
}

/** Nearest-neighbor scale of the whole grid around (0,0) into a new w2×h2 grid. */
export function scaleGrid(g: Grid, w: number, h: number, w2: number, h2: number): Grid {
  const out = like(g, w2 * h2);
  for (let y = 0; y < h2; y++)
    for (let x = 0; x < w2; x++) out[y * w2 + x] = g[Math.floor((y * h) / h2) * w + Math.floor((x * w) / w2)]!;
  return out;
}

/** Paste `src` onto `dst` (same size) where src is non-empty. */
export function overlayGrid(dst: Grid, src: Grid): Grid {
  const out = dst.slice() as Grid;
  for (let i = 0; i < out.length; i++) if (src[i]) out[i] = src[i]!;
  return out;
}
