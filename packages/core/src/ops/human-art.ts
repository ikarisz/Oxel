/**
 * Human-hand pixel art algorithms (Wave 2 RFC H1, H2, H4, H5, H6, H7).
 * 100% pure TypeScript, deterministic, zero external dependencies.
 */
import type { Ramp } from "../model/types";
import type { Point } from "../raster/primitives";
import { outlineMask, rampIndex, shiftOnRamp, solidMask, type Grid } from "./grid-ops";

const likeGrid = (g: Grid, n = g.length): Grid => (g instanceof Uint8Array ? new Uint8Array(n) : new Uint32Array(n));

const N4: readonly [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];

// ============================================================================
// H1: Per-Material Cluster-Aware Terminator Shading
// ============================================================================

export interface TerminatorShadeOpts {
  /** Direction toward the light in screen space (y down), e.g. [-1, -1] = top-left. */
  light: [number, number];
  /** Surface height profile (default "dome"). */
  profile?: "dome" | "cylinder" | "soft" | "flat-bevel";
  /** Partition 3D forms per ramp/material so touching parts shade independently (default true). */
  byMaterial?: boolean;
  /** Subtle +1 rim bounce light on outer shadow edge for thick forms (default true). */
  bounce?: boolean;
  /** Tight directional half-vector specular highlight cluster for metal/gloss (default false). */
  specular?: boolean;
  /** Protect pre-drawn dark interior folds/creases (default true). */
  preserveDarker?: boolean;
  /** Minimum cluster size for noise consolidation (default 2). */
  minCluster?: number;
  /** Shading contrast multiplier 0.5..1.5 (default 1.0). */
  contrast?: number;
}

/**
 * Per-material cluster-aware terminator shading (H1).
 * Scales shading per connected material component (preventing thin limbs/plumes from flooding),
 * applies directional Lambertian + core shadow + optional bounce light + optional specular cluster,
 * protects pre-drawn dark folds, and consolidates 1px orphan shade speckles.
 */
export function shadeTerminator(base: Grid, w: number, h: number, ramps: Ramp[], opts: TerminatorShadeOpts): Grid {
  const out = base.slice() as Grid;
  const idx = rampIndex(ramps);
  const profile = opts.profile ?? "dome";
  const contrast = Math.max(0.25, Math.min(2.0, Number.isFinite(opts.contrast) ? opts.contrast! : 1.0));
  const byMat = opts.byMaterial !== false;
  const minCluster = Math.max(1, Math.round(opts.minCluster ?? 2));

  const matOf = (v: number): string => {
    if (!v) return "";
    const hit = idx.get(v);
    if (!hit) return ""; // Non-ramp pixels (e.g. black ink visor slits) divide adjacent forms.
    return byMat ? hit.ramp.id : "_all";
  };

  const comp = new Int32Array(w * h).fill(-1);
  const compMaxD: number[] = [];
  const compBBox: { x0: number; y0: number; x1: number; y1: number }[] = [];
  const dist = new Float64Array(w * h);

  let cid = 0;
  for (let i = 0; i < w * h; i++) {
    const m = matOf(base[i]!);
    if (!m || comp[i]! >= 0) continue;
    const stack = [i];
    const pixels: number[] = [];
    comp[i] = cid;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    while (stack.length) {
      const p = stack.pop()!;
      pixels.push(p);
      const x = p % w, y = (p / w) | 0;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
      for (const [dx, dy] of N4) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx;
        if (comp[q]! < 0 && matOf(base[q]!) === m) {
          comp[q] = cid;
          stack.push(q);
        }
      }
    }

    // Local 3-4 chamfer distance strictly inside this component's bbox.
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const INF = 1e9;
    const ld = new Float64Array(bw * bh);
    for (let ly = 0; ly < bh; ly++)
      for (let lx = 0; lx < bw; lx++)
        ld[ly * bw + lx] = comp[(y0 + ly) * w + (x0 + lx)] === cid ? INF : 0;

    for (let ly = 0; ly < bh; ly++)
      for (let lx = 0; lx < bw; lx++) {
        const li = ly * bw + lx;
        if (!ld[li]) continue;
        for (const [dx, dy, c] of [[-1, 0, 3], [0, -1, 3], [-1, -1, 4], [1, -1, 4]] as const) {
          const nx = lx + dx, ny = ly + dy;
          const nd = nx < 0 || ny < 0 || nx >= bw || ny >= bh ? c : ld[ny * bw + nx]! + c;
          if (nd < ld[li]!) ld[li] = nd;
        }
      }
    for (let ly = bh - 1; ly >= 0; ly--)
      for (let lx = bw - 1; lx >= 0; lx--) {
        const li = ly * bw + lx;
        if (!ld[li]) continue;
        for (const [dx, dy, c] of [[1, 0, 3], [0, 1, 3], [1, 1, 4], [-1, 1, 4]] as const) {
          const nx = lx + dx, ny = ly + dy;
          const nd = nx < 0 || ny < 0 || nx >= bw || ny >= bh ? c : ld[ny * bw + nx]! + c;
          if (nd < ld[li]!) ld[li] = nd;
        }
      }

    let maxD = 0;
    for (const p of pixels) {
      const lx = (p % w) - x0, ly = ((p / w) | 0) - y0;
      const d = ld[ly * bw + lx]! / 3;
      dist[p] = d;
      if (d > maxD) maxD = d;
    }
    compMaxD.push(Math.max(1, maxD));
    compBBox.push({ x0, y0, x1, y1 });
    cid++;
  }

  // Smooth height field within each component (2 passes of 3x3 Gaussian-weighted blur).
  let H = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const c = comp[i]!;
    if (c < 0) continue;
    const dNorm = Math.min(1, dist[i]! / compMaxD[c]!);
    if (profile === "flat-bevel") H[i] = Math.min(1, dNorm * 2.0);
    else if (profile === "cylinder") H[i] = Math.pow(dNorm, 0.55);
    else H[i] = Math.sqrt(Math.max(0, 1 - (1 - dNorm) * (1 - dNorm)));
  }
  for (let pass = 0; pass < 2; pass++) {
    const next = new Float64Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x, c = comp[i]!;
        if (c < 0) continue;
        let sum = 0, cnt = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx, ny = y + dy;
            const wt = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
            const val = nx >= 0 && ny >= 0 && nx < w && ny < h && comp[ny * w + nx] === c ? H[ny * w + nx]! : 0;
            sum += val * wt;
            cnt += wt;
          }
        next[i] = sum / cnt;
      }
    H = next;
  }

  const lLen = Math.hypot(opts.light[0], opts.light[1]) || 1;
  const lx2 = opts.light[0] / lLen, ly2 = opts.light[1] / lLen;
  const lz = 0.65;
  const Lnorm = Math.hypot(lx2, ly2, lz);
  const L: [number, number, number] = [lx2 / Lnorm, ly2 / Lnorm, lz / Lnorm];
  const hx = L[0], hy = L[1], hz = L[2] + 1;
  const hLen = Math.hypot(hx, hy, hz);
  const HV: [number, number, number] = [hx / hLen, hy / hLen, hz / hLen];

  const shifts = new Int8Array(w * h);
  const isSpec = new Uint8Array(w * h);

  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = y * w + x, c = comp[p]!;
      if (c < 0) continue;
      const v = base[p]!;
      const hit = idx.get(v)!;
      const maxD = compMaxD[c]!;
      const bb = compBBox[c]!;
      const getH = (xx: number, yy: number) => (xx >= 0 && yy >= 0 && xx < w && yy < h && comp[yy * w + xx] === c ? H[yy * w + xx]! : 0);
      const gx =
        getH(x + 1, y - 1) + 2 * getH(x + 1, y) + getH(x + 1, y + 1) -
        (getH(x - 1, y - 1) + 2 * getH(x - 1, y) + getH(x - 1, y + 1));
      const gy =
        getH(x - 1, y + 1) + 2 * getH(x, y + 1) + getH(x + 1, y + 1) -
        (getH(x - 1, y - 1) + 2 * getH(x, y - 1) + getH(x + 1, y - 1));
      const bx = (x - (bb.x0 + bb.x1) / 2) / Math.max(1, (bb.x1 - bb.x0 + 1) / 2);
      const by = (y - (bb.y0 + bb.y1) / 2) / Math.max(1, (bb.y1 - bb.y0 + 1) / 2);
      const thinWeight = maxD <= 2.0 ? 0.55 : 0.25;
      const scale = profile === "soft" ? 0.5 : 0.78;
      let nx = -gx * scale + bx * thinWeight;
      let ny = -gy * scale + by * thinWeight;
      let nz = 1.0;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      nx /= nLen; ny /= nLen; nz /= nLen;

      const ndl = nx * L[0] + ny * L[1] + nz * L[2];
      const rel = (ndl - L[2] * 0.86) * contrast;

      let sh = 0;
      if (rel > 0.26) sh = 1;
      if (rel > 0.52 && maxD >= 2.2) sh = 2;
      if (rel < -0.18) sh = -1;
      if (rel < -0.46) sh = -2;

      // Reflected bounce light on far outer shadow rim (never brighter than -1).
      if (opts.bounce !== false && maxD >= 2.8 && sh <= -2 && dist[p]! <= 1.35 && nx * L[0] + ny * L[1] < -0.25) {
        sh = -1;
      }
      // Tight directional specular highlight cluster.
      if (opts.specular && maxD >= 2.0) {
        const ndh = nx * HV[0] + ny * HV[1] + nz * HV[2];
        if (ndh > 0.945 && rel > 0.25) {
          sh = Math.max(sh, 2);
          isSpec[p] = 1;
        }
      }
      // Protect pre-drawn dark interior folds/creases.
      const midPos = Math.floor((hit.ramp.indices.length - 1) / 2);
      if (opts.preserveDarker !== false && hit.pos < midPos) {
        sh = hit.pos === 0 ? 0 : Math.min(0, sh);
      }
      shifts[p] = sh;
    }

  // Cluster consolidation: eliminate isolated 1px shade speckles when minCluster >= 2.
  const cleaned = shifts.slice();
  if (minCluster >= 2) {
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const p = y * w + x, c = comp[p]!;
        if (c < 0 || isSpec[p] || compMaxD[c]! <= 1.5) continue;
        let same4 = 0;
        const nbs: number[] = [];
        for (const [dx, dy] of N4) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const q = ny * w + nx;
          if (comp[q] !== c) continue;
          if (shifts[q] === shifts[p]) same4++;
          nbs.push(shifts[q]!);
        }
        if (same4 === 0 && nbs.length >= 2) {
          nbs.sort((a, b) => a - b);
          cleaned[p] = nbs[Math.floor(nbs.length / 2)]!;
        }
      }
  }

  for (let p = 0; p < w * h; p++) {
    if (comp[p]! < 0 || cleaned[p] === 0) continue;
    out[p] = shiftOnRamp(base[p]!, cleaned[p]!, idx);
  }
  return out;
}

// ============================================================================
// H2: Smoothed-Normal Light-Aware Selout & Broken/Weighted Outline
// ============================================================================

export interface OrganicOutlineOpts {
  /** Direction toward the light source, e.g. [-1, -1] = top-left. */
  light: [number, number];
  /** "selout" (light-aware colored), "broken" (omits convex lit peaks + prunes teeth), "ink-weighted" (ink shadows/creases + colored lit). */
  style: "selout" | "broken" | "ink-weighted";
  /** Ink color used on shadows/creases for "ink-weighted" or fallback for non-ramp pixels. */
  inkColor?: number;
  /** Dot-product threshold for omitting lit contour pixels in "broken" style (default 0.68). */
  breakThreshold?: number;
  /** 8-connected corners (default false for clean 4-connected contours). */
  corners?: boolean;
}

/**
 * Organic hand-drawn outline generator (H2).
 * Uses a 5×5 inverse-square weighted solid centroid normal (eliminating stair-step oscillation),
 * concave AO crease detection, and stranded 1px comb-tooth pruning for `"broken"` style.
 */
export function outlineOrganic(shape: Grid, w: number, h: number, ramps: Ramp[], opts: OrganicOutlineOpts): Grid {
  const out = likeGrid(shape);
  const idx = rampIndex(ramps);
  const solid = solidMask(shape);
  const mask = outlineMask(solid, w, h, "outside", opts.corners ?? false);
  const lLen = Math.hypot(opts.light[0], opts.light[1]) || 1;
  const lx = opts.light[0] / lLen, ly = opts.light[1] / lLen;
  const breakTh = opts.breakThreshold ?? 0.68;
  const atSolid = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? solid[y * w + x]! : 0);

  const litScore = new Float64Array(w * h);
  const isBreakCand = new Uint8Array(w * h);
  const baseColor = likeGrid(shape);
  const creaseMask = new Uint8Array(w * h);

  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!mask[p]) continue;
      let sx = 0, sy = 0, near5 = 0;
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++) {
          if (!dx && !dy) continue;
          if (!atSolid(x + dx, y + dy)) continue;
          near5++;
          const wt = 1 / (dx * dx + dy * dy);
          sx -= dx * wt;
          sy -= dy * wt;
        }
      const nLen = Math.hypot(sx, sy) || 1;
      const litDot = (sx / nLen) * lx + (sy / nLen) * ly;
      litScore[p] = litDot;

      let bestNb = 0, bestPos = -1;
      for (const [dx, dy] of N4) {
        if (atSolid(x + dx, y + dy)) {
          const v = shape[(y + dy) * w + (x + dx)]!;
          const hit = idx.get(v);
          const pos = hit ? hit.pos : 0;
          if (!bestNb || pos > bestPos) { bestNb = v; bestPos = pos; }
        }
      }
      if (!bestNb) {
        // Fallback for corners=true pixels that only touch diagonally.
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++)
            if ((dx || dy) && atSolid(x + dx, y + dy)) {
              const v = shape[(y + dy) * w + (x + dx)]!;
              const hit = idx.get(v);
              const pos = hit ? hit.pos : 0;
              if (!bestNb || pos > bestPos) { bestNb = v; bestPos = pos; }
            }
      }
      // A crease is enclosed by solid: squeezed between two opposite sides, or inside a concave corner
      // (>= 13 of 24 solid in 5x5; a straight edge has 10). Stair-step corners of a convex contour are not
      // creases: counting them would put a dark dot on every step of a lit edge.
      const pinched = (atSolid(x - 1, y) && atSolid(x + 1, y)) || (atSolid(x, y - 1) && atSolid(x, y + 1));
      const isCrease = Boolean(pinched) || near5 >= 13;
      creaseMask[p] = isCrease ? 1 : 0;
      const hit = idx.get(bestNb);
      if (!hit) {
        baseColor[p] = opts.inkColor ?? 1;
        continue;
      }
      const rLen = hit.ramp.indices.length;

      if (isCrease) {
        baseColor[p] = opts.style === "ink-weighted" && opts.inkColor ? opts.inkColor : hit.ramp.indices[0]!;
      } else if (opts.style === "broken" && litDot > breakTh && hit.pos >= Math.floor(rLen / 2)) {
        isBreakCand[p] = 1;
        baseColor[p] = hit.ramp.indices[Math.min(rLen - 1, 1)]!;
      } else if (litDot > 0.3) {
        const stepIdx = Math.min(rLen - 1, Math.min(hit.pos - 1, 1));
        baseColor[p] = hit.ramp.indices[Math.max(0, stepIdx)]!;
      } else if (litDot < -0.35) {
        baseColor[p] = opts.style === "ink-weighted" && opts.inkColor ? opts.inkColor : hit.ramp.indices[0]!;
      } else {
        baseColor[p] = hit.ramp.indices[0]!;
      }
    }

  for (let p = 0; p < w * h; p++) {
    if (!mask[p] || isBreakCand[p]) continue;
    out[p] = baseColor[p]!;
  }

  if (opts.style === "broken") {
    const pruned = out.slice() as Grid;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        if (!out[p] || creaseMask[p]) continue;
        let nbOut = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const nx = x + dx, ny = y + dy;
            if (nx >= 0 && ny >= 0 && nx < w && ny < h && out[ny * w + nx]) nbOut++;
          }
        if (nbOut === 0 && litScore[p]! > 0.2) pruned[p] = 0;
      }
    return pruned;
  }
  return out;
}

// ============================================================================
// H4: Selective Manual Pixel AA (Internal Staircase Pockets Only, Opt-In)
// ============================================================================

export interface SelectiveAAOpts {
  /** Max AA pixels placed per staircase corner (1 or 2; default 2). */
  maxRun?: 1 | 2;
  /** Minimum sprite bbox dimension to apply AA (default 24; prevents over-softening tiny <=16px icons). Set 0 to force. */
  minSpriteSize?: number;
  preserveFeatures?: boolean;
}

/**
 * Selective manual pixel anti-aliasing (H4).
 * Strictly opt-in and internal-only: NEVER writes to transparent pixels (zero alpha halos)
 * and uses ONLY existing palette ramp steps. Guarded against sprites smaller than `minSpriteSize` (default 24px).
 */
export function selectiveAA(grid: Grid, w: number, h: number, ramps: Ramp[], opts: SelectiveAAOpts = {}): Grid {
  const out = grid.slice() as Grid;
  const minSize = opts.minSpriteSize ?? 24;
  if (minSize > 0) {
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        if (grid[y * w + x]) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
    if (maxX < minX) return out;
    if (Math.max(maxX - minX + 1, maxY - minY + 1) < minSize) return out;
  }

  const idx = rampIndex(ramps);
  const maxRun = opts.maxRun ?? 2;
  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? grid[y * w + x]! : 0);

  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const b = at(x, y);
      if (!b) continue; // Strictly internal-only: never write onto transparent pixels!
      const hitB = idx.get(b);
      if (!hitB || hitB.pos < 1) continue;
      for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
        const ah = at(x + sx, y), av = at(x, y + sy);
        if (!ah || ah !== av || ah === b) continue;
        if (at(x - sx, y - sy) !== b) continue;
        const hitA = idx.get(ah);
        if (hitA && !(hitA.ramp.id === hitB.ramp.id && hitA.pos <= hitB.pos - 2)) continue;
        let runH = 0;
        while (at(x + sx - sx * (runH + 1), y + sy) === ah && runH < 6) runH++;
        let runV = 0;
        while (at(x + sx, y + sy - sy * (runV + 1)) === ah && runV < 6) runV++;
        // Skip 45-degree diagonals (max < 2) and crisp 90-degree box corners (both >= 3).
        if (Math.max(runH, runV) < 2 || (runH >= 3 && runV >= 3)) continue;
        const aaCol = shiftOnRamp(b, -1, idx);
        if (aaCol !== b && aaCol !== ah) {
          out[y * w + x] = aaCol;
          if (maxRun >= 2) {
            if (runH >= 4 && at(x - sx, y) === b && at(x - sx, y + sy) === ah) out[y * w + (x - sx)] = aaCol;
            else if (runV >= 4 && at(x, y - sy) === b && at(x + sx, y - sy) === ah) out[(y - sy) * w + x] = aaCol;
          }
        }
        break;
      }
    }
  return out;
}

// ============================================================================
// H5: Zero-Boil Sub-Pixel Motion + Signed-Distance Limbs & Blades
// ============================================================================

/**
 * Zero-boil sub-pixel luminance shift (H5, Metal Slug / Celeste technique).
 * Keeps the silhouette 100% locked while shifting internal same-ramp pixels by ±1 step
 * along `(phaseX, phaseY)` to convey subtle breathing, idle sway, or cloth shimmer.
 */
export function subpixelShift(grid: Grid, w: number, h: number, ramps: Ramp[], phaseX: number, phaseY: number): Grid {
  const out = grid.slice() as Grid;
  const idx = rampIndex(ramps);
  const mag = Math.hypot(phaseX, phaseY);
  if (mag < 0.5) return out;
  const sx = Math.abs(phaseX) >= Math.abs(phaseY) ? Math.sign(phaseX) : 0;
  const sy = Math.abs(phaseY) > Math.abs(phaseX) ? Math.sign(phaseY) : 0;
  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? grid[y * w + x]! : 0);

  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const cur = grid[p]!;
      if (!cur) continue;
      const hitCur = idx.get(cur);
      if (!hitCur) continue;
      const prev = at(x - sx, y - sy);
      const hitPrev = idx.get(prev);
      if (!hitPrev || hitPrev.ramp.id !== hitCur.ramp.id) continue;
      const diff = hitPrev.pos - hitCur.pos;
      if (diff !== 0) out[p] = shiftOnRamp(cur, Math.sign(diff), idx);
    }
  return out;
}

function evalBezier(pts: Point[], t: number): Point {
  let p = pts.map((q) => [...q] as Point);
  while (p.length > 1) {
    const next: Point[] = [];
    for (let i = 0; i < p.length - 1; i++) {
      next.push([
        p[i]![0] + (p[i + 1]![0] - p[i]![0]) * t,
        p[i]![1] + (p[i + 1]![1] - p[i]![1]) * t,
      ]);
    }
    p = next;
  }
  return p[0]!;
}

/**
 * Watertight signed-distance tapered capsule along a polyline or Bezier spine (H5).
 * Ideal for organic 2-joint bent limbs, tails, and helmet plumes with zero stair gaps.
 */
export function taperedCapsule(
  w: number,
  h: number,
  spine: Point[],
  rStart: number,
  rEnd: number,
  color: number,
  opts: { curve?: boolean; rMid?: number } = {},
): Uint8Array {
  const out = new Uint8Array(w * h);
  if (spine.length === 0) return out;
  const useCurve = opts.curve === true && spine.length >= 3;
  const radiusAt = (t: number) => {
    if (opts.rMid !== undefined) {
      const omt = 1 - t;
      return omt * omt * rStart + 2 * omt * t * opts.rMid + t * t * rEnd;
    }
    return rStart + (rEnd - rStart) * t;
  };

  // Sample polyline segments for exact signed distance evaluation.
  const samples: { x: number; y: number; t: number }[] = [];
  if (spine.length === 1) {
    samples.push({ x: spine[0]![0], y: spine[0]![1], t: 0 });
  } else if (useCurve) {
    const segs = 24;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const [x, y] = evalBezier(spine, t);
      samples.push({ x, y, t });
    }
  } else {
    const cumLen: number[] = [0];
    for (let i = 1; i < spine.length; i++) {
      cumLen.push(cumLen[i - 1]! + Math.hypot(spine[i]![0] - spine[i - 1]![0], spine[i]![1] - spine[i - 1]![1]));
    }
    const total = cumLen[cumLen.length - 1]! || 1;
    for (let i = 0; i < spine.length; i++) {
      samples.push({ x: spine[i]![0], y: spine[i]![1], t: cumLen[i]! / total });
    }
  }

  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const px = x + 0.5, py = y + 0.5;
      let hit = false;
      if (samples.length === 1) {
        const s0 = samples[0]!;
        if (Math.hypot(px - s0.x, py - s0.y) <= rStart + 0.05) hit = true;
      } else {
        for (let i = 0; i < samples.length - 1; i++) {
          const a = samples[i]!, b = samples[i + 1]!;
          const vx = b.x - a.x, vy = b.y - a.y;
          const len2 = vx * vx + vy * vy;
          const u = len2 > 1e-9 ? Math.max(0, Math.min(1, ((px - a.x) * vx + (py - a.y) * vy) / len2)) : 0;
          const cx = a.x + vx * u, cy = a.y + vy * u;
          const t = a.t + (b.t - a.t) * u;
          const r = radiusAt(t);
          if (Math.hypot(px - cx, py - cy) <= r + 0.05) {
            hit = true;
            break;
          }
        }
      }
      if (hit) out[y * w + x] = color;
    }
  return out;
}

export interface BladeOpts {
  pivot: Point;
  angleDeg: number;
  length: number;
  /** Half-width of the blade in pixels (default 1.35). */
  halfWidth?: number;
  /** Palette ramp indices ordered dark -> bright (at least 1 color). */
  ramp: number[];
  /** Crossguard and grip color (optional; defaults to ramp[0]). */
  guardColor?: number;
  /** Half-width of the crossguard (default 3.2; set 0 to omit guard). */
  guardHalf?: number;
  /** Grip length behind the guard (default 3.0; set 0 to omit grip). */
  gripLen?: number;
  /** Direction toward the light; the bright bevel is the side facing it (default top-left). */
  light?: [number, number];
}

/**
 * Watertight signed-distance parametric blade with 3-tone metallic bevel, crossguard, and grip (H5).
 * Eliminates RotSprite notching, crossguard shattering, and diagonal-only detached tip pixels across 0°..360°.
 */
export function sdBlade(w: number, h: number, opts: BladeOpts): Uint8Array {
  const out = new Uint8Array(w * h);
  if (opts.ramp.length === 0 || opts.length <= 0) return out;
  const [px, py] = opts.pivot;
  const rad = (opts.angleDeg * Math.PI) / 180;
  const dx = Math.cos(rad), dy = Math.sin(rad);
  const nx = -dy, ny = dx;
  const halfWidth = opts.halfWidth ?? 1.35;
  const guardHalf = opts.guardHalf ?? 3.2;
  const gripLen = opts.gripLen ?? 3.0;
  const guardColor = opts.guardColor ?? opts.ramp[0]!;
  const [lx, ly] = opts.light ?? [-1, -1];
  const litSide = nx * lx + ny * ly >= 0 ? 1 : -1;

  const dark = opts.ramp[0]!;
  const mid = opts.ramp[Math.floor((opts.ramp.length - 1) / 2)]!;
  const bright = opts.ramp[opts.ramp.length - 1]!;

  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const vx = x + 0.5 - px, vy = y + 0.5 - py;
      const along = vx * dx + vy * dy;
      const perp = vx * nx + vy * ny;
      if (along >= 0 && along <= opts.length) {
        const t = along / opts.length;
        // Taper final 22% cleanly while keeping >=0.52 until tip so 4-connectivity holds at all angles.
        const localHalf = t > 0.78
          ? Math.max(0.5, halfWidth * (1 - ((t - 0.78) / 0.24) * 0.65))
          : halfWidth;
        if (Math.abs(perp) <= localHalf) {
          let col = mid;
          if (perp * litSide > localHalf * 0.3 || t > 0.85) col = bright;
          else if (perp * litSide < -localHalf * 0.35) col = dark;
          out[y * w + x] = col;
        }
      }
      if (guardHalf > 0 && Math.abs(along) <= 0.65 && Math.abs(perp) <= guardHalf) {
        out[y * w + x] = guardColor;
      }
      if (gripLen > 0 && along >= -gripLen && along < -0.5 && Math.abs(perp) <= 0.75) {
        out[y * w + x] = guardColor;
      }
    }

  // Ensure the entire blade+guard+grip is a single 4-connected component (no detached diagonal tip pixel).
  const startX = Math.max(0, Math.min(w - 1, Math.round(px)));
  const startY = Math.max(0, Math.min(h - 1, Math.round(py)));
  let seed = -1;
  if (out[startY * w + startX]) {
    seed = startY * w + startX;
  } else {
    let bestD = Infinity;
    for (let i = 0; i < w * h; i++) {
      if (!out[i]) continue;
      const d = Math.hypot((i % w) + 0.5 - px, ((i / w) | 0) + 0.5 - py);
      if (d < bestD) { bestD = d; seed = i; }
    }
  }
  if (seed >= 0) {
    const reach = new Uint8Array(w * h);
    const flood = (s: number) => {
      const stack = [s];
      reach[s] = 1;
      while (stack.length) {
        const p = stack.pop()!;
        const x = p % w, y = (p / w) | 0;
        for (const [ox, oy] of N4) {
          const xx = x + ox, yy = y + oy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const q = yy * w + xx;
          if (out[q] && !reach[q]) { reach[q] = 1; stack.push(q); }
        }
      }
    };
    flood(seed);
    // Bridge any pixel that is diagonally adjacent to the main 4-connected component (e.g. sharp tip at 22°/45°).
    for (let pass = 0; pass < 2; pass++) {
      let bridged = false;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const p = y * w + x;
          if (!out[p] || reach[p]) continue;
          let bestBridge = -1, bestPerp = Infinity;
          for (const [ox, oy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
            const rx = x + ox, ry = y + oy;
            if (rx < 0 || ry < 0 || rx >= w || ry >= h || !reach[ry * w + rx]) continue;
            // Two cardinal bridge candidates connecting (x,y) to (rx,ry): (x+ox, y) and (x, y+oy).
            for (const [bx, by] of [[x + ox, y], [x, y + oy]] as const) {
              if (bx < 0 || by < 0 || bx >= w || by >= h) continue;
              const bp = Math.abs((bx + 0.5 - px) * nx + (by + 0.5 - py) * ny);
              if (bp < bestPerp) { bestPerp = bp; bestBridge = by * w + bx; }
            }
          }
          if (bestBridge >= 0) {
            out[bestBridge] = out[p]!;
            flood(bestBridge);
            bridged = true;
          }
        }
      if (!bridged) break;
    }
    // Prune any still-unreachable stray fragment.
    for (let i = 0; i < w * h; i++) if (out[i] && !reach[i]) out[i] = 0;
  }
  return out;
}

// ============================================================================
// H6: Pivot-Anchored Pixel-Snapped Smear Arc
// ============================================================================

export interface SmearArcOpts {
  pivot: Point;
  rInner: number;
  rOuter: number;
  startDeg: number;
  /** End angle in degrees; sweep direction comes from sign(endDeg - startDeg). */
  endDeg: number;
  /** Palette ramp indices ordered dark -> brightest leading edge. */
  ramp: number[];
  /** Fraction of trailing arc using concentric-ring speed streaks (default 0.35). */
  tailBreak?: number;
}

/**
 * Pivot-anchored pixel-snapped weapon/attack smear arc (H6).
 * Uses deterministic concentric-ring breakup on the trailing edge (zero salt-and-pepper noise, 0 foreignPx).
 */
export function smearArc(w: number, h: number, opts: SmearArcOpts): Uint8Array {
  const out = new Uint8Array(w * h);
  if (opts.ramp.length === 0) return out;
  const [cx, cy] = opts.pivot;
  const a0 = (opts.startDeg * Math.PI) / 180;
  const a1 = (opts.endDeg * Math.PI) / 180;
  const span = a1 - a0;
  if (Math.abs(span) < 1e-4 || opts.rOuter <= opts.rInner) return out;
  const dir = Math.sign(span) || 1;
  const absSpan = Math.abs(span);
  const tailBreak = Math.max(0, Math.min(0.8, opts.tailBreak ?? 0.35));

  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      const r = Math.hypot(dx, dy);
      if (r < opts.rInner || r > opts.rOuter) continue;
      let d = (Math.atan2(dy, dx) - a0) * dir;
      while (d < -Math.PI) d += Math.PI * 2;
      while (d > Math.PI) d -= Math.PI * 2;
      if (d < 0 || d > absSpan) continue;
      const t = d / absSpan;
      const localInner = opts.rInner + (opts.rOuter - opts.rInner) * Math.pow(1 - t, 1.5) * 0.88;
      if (r < localInner) continue;
      const rt = (r - localInner) / Math.max(0.5, opts.rOuter - localInner);
      if (tailBreak > 0 && t < tailBreak) {
        const ring = Math.floor(r) % 3;
        const scale = tailBreak / 0.35;
        const thresh = (ring === 0 ? 0.08 : ring === 1 ? 0.22 : 0.34) * scale;
        if (t < thresh) continue;
      }
      const intensity = Math.min(1, t * 0.7 + rt * 0.42);
      const step = Math.min(opts.ramp.length - 1, Math.max(0, Math.floor(intensity * opts.ramp.length)));
      out[y * w + x] = opts.ramp[step]!;
    }
  return out;
}

// ============================================================================
// H7: Cyclic Secondary-Motion Chain & Pinhole-Free Draped Ribbon
// ============================================================================

export interface ChainOpts {
  segments: number;
  segLen: number;
  gravity?: [number, number];
  wind?: [number, number];
  damping?: number;
  stiffness?: number;
  flutter?: number;
}

/**
 * Cyclic damped-Verlet chain simulation for capes, plumes, hair, and tails (H7).
 * Runs 3 warm-up cycles over `anchors` so frame `N - 1` flows seamlessly into frame `0`.
 */
export function simulateCyclicChain(anchors: Point[], opts: ChainOpts): Point[][] {
  const N = anchors.length;
  if (N === 0) return [];
  const segments = Math.max(1, Math.round(opts.segments));
  const segLen = Math.max(0.5, opts.segLen);
  const [gx, gy] = opts.gravity ?? [0, 0.35];
  const [wx, wy] = opts.wind ?? [-0.45, 0];
  const damp = opts.damping ?? 0.82;
  const iters = Math.max(1, Math.round(opts.stiffness ?? 4));
  const flutterAmp = opts.flutter ?? 0.18;

  const pos: Point[] = Array.from({ length: segments + 1 }, (_, k) => [
    anchors[0]![0] - k * segLen * 0.7,
    anchors[0]![1] + k * segLen * 0.7,
  ]);
  const prev: Point[] = pos.map((p) => [...p] as Point);

  let recorded: Point[][] = [];
  for (let cycle = 0; cycle < 3; cycle++) {
    recorded = [];
    for (let f = 0; f < N; f++) {
      const anc = anchors[f]!;
      pos[0] = [anc[0], anc[1]];
      prev[0] = [anc[0], anc[1]];
      for (let k = 1; k <= segments; k++) {
        const vx = (pos[k]![0] - prev[k]![0]) * damp;
        const vy = (pos[k]![1] - prev[k]![1]) * damp;
        prev[k] = [pos[k]![0], pos[k]![1]];
        const flutter = Math.sin((f / N) * Math.PI * 2 + k * 0.9) * flutterAmp;
        pos[k] = [pos[k]![0] + vx + gx + wx, pos[k]![1] + vy + gy + wy + flutter];
      }
      for (let it = 0; it < iters; it++) {
        pos[0] = [anc[0], anc[1]];
        for (let k = 1; k <= segments; k++) {
          const dx = pos[k]![0] - pos[k - 1]![0];
          const dy = pos[k]![1] - pos[k - 1]![1];
          const d = Math.hypot(dx, dy) || 0.001;
          const err = (d - segLen) / d;
          if (k === 1) {
            pos[k] = [pos[k]![0] - dx * err, pos[k]![1] - dy * err];
          } else {
            pos[k - 1] = [pos[k - 1]![0] + dx * err * 0.35, pos[k - 1]![1] + dy * err * 0.35];
            pos[k] = [pos[k]![0] - dx * err * 0.65, pos[k]![1] - dy * err * 0.65];
          }
        }
      }
      recorded.push(pos.map((p) => [p[0], p[1]] as Point));
    }
  }
  return recorded;
}

/**
 * Pinhole-free barycentric scanline-filled draped ribbon (H7) for billowing capes, scarves, and banners.
 * Shades `(u, v)` along the ribbon with a traveling sinusoidal cloth-fold wave mapped strictly to `ramp`.
 */
export function drapedRibbon(
  w: number,
  h: number,
  topSpine: Point[],
  botSpine: Point[],
  ramp: number[],
  phase: number,
): Uint8Array {
  const out = new Uint8Array(w * h);
  if (topSpine.length < 2 || botSpine.length < 2 || ramp.length === 0) return out;
  const segs = 14;
  for (let s = 0; s < segs; s++) {
    const u0 = s / segs, u1 = (s + 1) / segs;
    const p00 = evalBezier(topSpine, u0), p10 = evalBezier(topSpine, u1);
    const p01 = evalBezier(botSpine, u0), p11 = evalBezier(botSpine, u1);
    const minX = Math.max(0, Math.floor(Math.min(p00[0], p10[0], p01[0], p11[0])));
    const maxX = Math.min(w - 1, Math.ceil(Math.max(p00[0], p10[0], p01[0], p11[0])));
    const minY = Math.max(0, Math.floor(Math.min(p00[1], p10[1], p01[1], p11[1])));
    const maxY = Math.min(h - 1, Math.ceil(Math.max(p00[1], p10[1], p01[1], p11[1])));

    const tris: [Point, Point, Point, [number, number], [number, number], [number, number]][] = [
      [p00, p10, p11, [u0, 0], [u1, 0], [u1, 1]],
      [p00, p11, p01, [u0, 0], [u1, 1], [u0, 1]],
    ];
    for (let y = minY; y <= maxY; y++)
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5, py = y + 0.5;
        for (const [a, b, c, uva, uvb, uvc] of tris) {
          const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
          if (Math.abs(det) < 1e-6) continue;
          const w0 = ((b[1] - c[1]) * (px - c[0]) + (c[0] - b[0]) * (py - c[1])) / det;
          const w1 = ((c[1] - a[1]) * (px - c[0]) + (a[0] - c[0]) * (py - c[1])) / det;
          const w2 = 1 - w0 - w1;
          if (w0 >= -0.02 && w1 >= -0.02 && w2 >= -0.02) {
            const u = w0 * uva[0] + w1 * uvb[0] + w2 * uvc[0];
            const v = w0 * uva[1] + w1 * uvb[1] + w2 * uvc[1];
            const fold = Math.sin(u * 7.5 - phase * Math.PI * 2) * 0.35;
            const lit = (1 - v) * 0.85 + fold * (0.3 + 0.7 * u) - u * 0.15;
            let normStep = 0.5;
            if (lit > 0.72) normStep = 0.75;
            if (lit > 0.96 && u < 0.68) normStep = 1.0;
            if (lit < 0.32) normStep = 0.25;
            if (lit < 0.12) normStep = 0.0;
            const step = Math.round(normStep * (ramp.length - 1));
            out[y * w + x] = ramp[Math.max(0, Math.min(ramp.length - 1, step))]!;
            break;
          }
        }
      }
  }
  return out;
}
