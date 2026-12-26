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

export interface AutoOutlineOptions {
  mode?: "outside" | "inside";
  corners?: boolean;
  /** Flat outline color (or fallback when a selout neighbor is not on any ramp). */
  color?: number;
  /** Selective outline: choose outline color per pixel from the adjacent shape color's ramp. */
  selout?: boolean;
  /** Palette ramps ordered dark → light (used when selout is true). */
  ramps?: Ramp[];
  /**
   * Direction toward the light source (e.g. LIGHT_DIRS.tl = [-1, -1]).
   * When provided with selout:true:
   * - Lit edges (facing light) step brighter on the ramp (softer contour).
   * - Shadow edges (facing away from light) use the darkest ramp step.
   */
  lightDir?: Dir;
  /** Existing target grid to write onto (ignored when `clearTarget: true`). */
  target?: Grid;
  /** When true, clears existing target pixels instead of compositing additively over stale outlines. */
  clearTarget?: boolean;
}

/**
 * Generate a 1px outline grid around (or inside) `shape`.
 * Supports flat color, classic selout, light-aware selout (`lightDir`), and `clearTarget`.
 */
export function autoOutlineGrid(shape: Grid, w: number, h: number, o: AutoOutlineOptions = {}): Grid {
  const mode = o.mode ?? "outside";
  const corners = o.corners ?? false;
  const flat = o.color ?? 0;
  const idx = o.selout ? rampIndex(o.ramps ?? []) : null;
  const light = o.lightDir ? normalize(o.lightDir) : null;
  const solid = solidMask(shape);
  const m = outlineMask(solid, w, h, mode, corners);
  const out = o.clearTarget || !o.target ? like(shape) : (o.target.slice() as Grid);
  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? shape[y * w + x]! : 0);

  for (let p = 0; p < m.length; p++) {
    if (!m[p]) continue;
    let v = flat;
    if (idx) {
      const x = p % w, y = (p / w) | 0;
      let nb = mode === "inside" ? shape[p]! : 0;
      let nx = 0, ny = 0;
      for (let di = 0; di < N8.length; di++) {
        const [dx, dy] = N8[di]!;
        const nv = at(x + dx, y + dy);
        const weight = di < 4 ? 2 : 1;
        if (mode === "outside") {
          if (nv) {
            if (!nb) nb = nv;
            nx -= dx * weight;
            ny -= dy * weight;
          }
        } else {
          if (!nv) {
            nx += dx * weight;
            ny += dy * weight;
          }
        }
      }
      const hit = nb ? idx.get(nb) : undefined;
      if (hit) {
        if (light) {
          const nlen = Math.hypot(nx, ny);
          const dot = nlen > 0 ? (nx / nlen) * light[0] + (ny / nlen) * light[1] : 0;
          const L = hit.ramp.indices.length;
          if (dot > 0.3) {
            // Lit edge: brighter than shadow edge, 1 step darker than fill when headroom allows.
            const pos = L <= 2 ? L - 1 : Math.max(1, Math.min(L - 2, hit.pos - 1));
            v = hit.ramp.indices[pos]!;
          } else if (dot < -0.3) {
            // Shadow edge: darkest step on ramp.
            v = hit.ramp.indices[0]!;
          } else {
            // Neutral/perpendicular edge: intermediate dark on 5+ step ramps, darkest on compact ramps.
            const pos = L >= 5 ? Math.max(0, Math.min(1, hit.pos - 2)) : 0;
            v = hit.ramp.indices[pos]!;
          }
        } else {
          v = hit.ramp.indices[0]!;
        }
      }
      if (!v) v = flat;
    }
    if (v) out[p] = v;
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
  /** Thickness in pixels of each band (auto-scaled down to local part thickness for thin limbs/plumes). */
  band?: number;
  highlight?: boolean;
  rim?: boolean;
  ao?: boolean;
  /** Optional height grid (0..255, same size) — higher = closer to viewer. */
  height?: ArrayLike<number>;
  /** Keep pre-drawn dark interior folds/creases intact (default true). */
  preserveFolds?: boolean;
}

/**
 * Ramp-based shading. Returns a grid with ONLY the changed (shadow/highlight) pixels set,
 * ready to paint on a shade layer above the base.
 * A pixel is in shadow when stepping away from the light leaves the shape quickly,
 * lit when stepping toward the light leaves it quickly.
 * Local part thickness along the light ray scales down `band` so thin limbs/plumes never flood or invert,
 * and pre-drawn dark interior folds are preserved.
 */
export function shadeGrid(base: Grid, w: number, h: number, ramps: Ramp[], o: ShadeOptions): Grid {
  const out = like(base);
  const idx = rampIndex(ramps);
  const levels = Math.max(1, Math.min(3, Math.round(o.levels)));
  const band = Math.max(1, o.band ?? Math.max(1, Math.round(Math.min(w, h) / 12)));
  const preserveFolds = o.preserveFolds !== false;
  const [lx, ly] = normalize(o.light);
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && base[y * w + x] !== 0;
  const distTo = (x: number, y: number, dx: number, dy: number, max: number) => {
    for (let d = 1; d <= max; d++) if (!inside(Math.round(x + dx * d), Math.round(y + dy * d))) return d;
    return max + 1;
  };
  const maxD = band * (levels + 1);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = base[y * w + x]!;
      if (!v) continue;
      const hit = idx.get(v);
      if (!hit) continue;

      // Preserve pre-drawn dark interior folds/creases: if >= 2 same-ramp 4-neighbors are brighter, leave untouched.
      if (preserveFolds) {
        let brighterSameRamp = 0;
        for (const [dx, dy] of N4) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const nv = base[ny * w + nx]!;
          if (!nv || nv === v) continue;
          const nhit = idx.get(nv);
          if (nhit && nhit.ramp === hit.ramp && nhit.pos > hit.pos) brighterSameRamp++;
        }
        if (brighterSameRamp >= 2) continue;
      }

      let shift = 0;
      const away = distTo(x, y, -lx, -ly, maxD);
      const toward = distTo(x, y, lx, ly, maxD);
      // Local thickness along the light ray prevents thin limbs/plumes from flooding or inverting.
      const localSpan = away + toward - 1;
      const localBand = Math.max(1, Math.min(band, Math.floor(localSpan / (levels + 1))));
      const localMaxD = localBand * (levels + 1);
      const localLevels = localSpan <= 1 ? 0 : localSpan <= 2 ? Math.min(1, levels) : levels;

      let level = localLevels > 0 && toward > away
        ? Math.ceil((localMaxD + 1 - away) / localBand) - 1
        : 0;
      if (o.height) level += Math.round((128 - o.height[y * w + x]!) / 96);
      level = Math.max(0, Math.min(localLevels, level));

      if (level > 0) {
        if (o.style === "dither" && (localMaxD + 1 - away) % localBand === 1 && (x + y) % 2) level--;
        shift = -level;
      } else if (o.highlight !== false && toward <= 1) {
        shift = 1;
      }
      if (o.rim && shift < 0 && away <= 1 && toward > localBand) shift = 0;
      if (o.ao && y < h - 1 && !inside(x, y + 1) && shift === 0 && toward > 1) shift = -1;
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

const mod = (n: number, m: number) => ((n % m) + m) % m;

/** Threshold for (x,y) in [0,1) for an ordered-dither pattern. Works cleanly for negative coordinates. */
export function ditherThreshold(p: DitherPattern, x: number, y: number): number {
  switch (p) {
    case "checker": return mod(x + y, 2) ? 0.75 : 0.25;
    case "bayer2": return (BAYER2[mod(y, 2) * 2 + mod(x, 2)]! + 0.5) / 4;
    case "bayer4": return (BAYER4[mod(y, 4) * 4 + mod(x, 4)]! + 0.5) / 16;
    case "lines-h": return mod(y, 2) ? 0.75 : 0.25;
    case "lines-v": return mod(x, 2) ? 0.75 : 0.25;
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
  /** High-contrast lone pixels kept as features (only when a palette is given or grid is RGBA). */
  kept?: [number, number][];
}

/**
 * Cleanup rules:
 * - orphans: single pixels whose 8 neighbors all differ → replaced with the most common neighbor value
 * - doubles: L-corner pixels in 1px lines (pixel-perfect pass) → set to the surrounding background
 * With `palette` (indexed grids) or RGBA Uint32Array grids, a lone pixel that contrasts strongly
 * with the color that would replace it is kept as a deliberate feature (pupil, eye glint, button, freckle).
 */
export function cleanupGrid(g: Grid, w: number, h: number, rules: ("orphans" | "doubles")[], opts: { palette?: Color[] } = {}): CleanupReport {
  const out = g.slice() as Grid;
  const fixed: CleanupReport["fixed"] = [];
  const kept: [number, number][] = [];
  const isRgba = g instanceof Uint32Array;
  const labs = !isRgba
    ? opts.palette?.map((c) => { const [r, gg, b] = unpack(c); return rgbToOklab(r, gg, b); })
    : undefined;
  const contrast = (a: number, b: number) => {
    if (isRgba) {
      const [ar, ag, ab] = unpack(a);
      const [br, bg, bb] = unpack(b);
      return Math.sqrt(labDist2(rgbToOklab(ar, ag, ab), rgbToOklab(br, bg, bb)));
    }
    if (!labs || a < 0 || b < 0 || a >= labs.length || b >= labs.length) return 0;
    return Math.sqrt(labDist2(labs[a]!, labs[b]!));
  };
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
 * RotSprite-style rotation:
 * - Lossless exact fast path for 0°/90°/180°/270° (no EPX or float trig).
 * - Crops to the non-empty bounding box before Scale2x to avoid OOM on large canvases.
 * Rotates around pivot (px, py) in source pixel coordinates; output keeps size w×h.
 */
export function rotateGrid(g: Grid, w: number, h: number, deg: number, px = w / 2, py = h / 2): Grid {
  if (!Number.isFinite(deg)) return g.slice() as Grid;
  const q = ((deg % 360) + 360) % 360;
  if (q === 0) return g.slice() as Grid;
  const out = like(g);

  // Lossless fast path for orthogonal angles (90°, 180°, 270°).
  if (q === 90 || q === 180 || q === 270) {
    const cos = q === 180 ? -1 : 0;
    const sin = q === 90 ? 1 : q === 270 ? -1 : 0;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const cx = x + 0.5 - px, cy = y + 0.5 - py;
        const sx = Math.floor(cos * cx + sin * cy + px);
        const sy = Math.floor(-sin * cx + cos * cy + py);
        if (sx >= 0 && sy >= 0 && sx < w && sy < h) out[y * w + x] = g[sy * w + sx]!;
      }
    return out;
  }

  // Crop to non-empty bounding box (+1px border so Scale2x sees surrounding empty space).
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (g[y * w + x]) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
  if (maxX < minX) return out;

  const x0 = Math.max(0, minX - 1), y0 = Math.max(0, minY - 1);
  const x1 = Math.min(w - 1, maxX + 1), y1 = Math.min(h - 1, maxY + 1);
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const cropped = like(g, cw * ch);
  for (let y = 0; y < ch; y++) {
    const srcOff = (y0 + y) * w + x0;
    cropped.set(g.subarray(srcOff, srcOff + cw), y * cw);
  }

  // Adaptive Scale2x steps keep peak memory bounded even on huge (e.g. 2048x2048) filled canvases.
  const area = cw * ch;
  const steps = area <= 65536 ? 3 : area <= 262144 ? 2 : area <= 1048576 ? 1 : 0;
  let big: Grid = cropped, bw = cw, bh = ch;
  for (let i = 0; i < steps; i++) { big = scale2x(big, bw, bh); bw *= 2; bh *= 2; }
  const mult = 1 << steps;

  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      // Inverse-rotate the destination pixel center into cropped source space.
      const cx = x + 0.5 - px, cy = y + 0.5 - py;
      const sx = cos * cx + sin * cy + px - x0;
      const sy = -sin * cx + cos * cy + py - y0;
      const bx = Math.floor(sx * mult), by = Math.floor(sy * mult);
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
