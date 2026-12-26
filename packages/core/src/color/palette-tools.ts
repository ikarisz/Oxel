import { rgba, unpack } from "../model/color";
import type { Color } from "../model/types";
import type { Image } from "../render/composite";
import { labDist2, labToLch, lchToLab, lchToRgbInGamut, oklabToRgb, rgbToOklab, type Lab } from "./oklab";

/** Nearest palette index (skipping index 0) by OKLab distance, with a small cache. */
export class PaletteMatcher {
  private labs: (Lab | null)[];
  private cache = new Map<number, number>();
  constructor(readonly colors: Color[]) {
    this.labs = colors.map((c, i) => {
      if (i === 0) return null;
      const [r, g, b] = unpack(c);
      return rgbToOklab(r, g, b);
    });
  }
  nearest(r: number, g: number, b: number): number {
    const key = (r << 16) | (g << 8) | b;
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    const lab = rgbToOklab(r, g, b);
    let best = 0, bestD = Infinity;
    this.labs.forEach((l, i) => {
      if (!l) return;
      const d = labDist2(lab, l);
      if (d < bestD) { bestD = d; best = i; }
    });
    if (this.cache.size >= 4096) this.cache.clear();
    this.cache.set(key, best);
    return best;
  }
  /** Two nearest indices and the mix ratio toward the second (for dithering). */
  nearestPair(r: number, g: number, b: number): [number, number, number] {
    const lab = rgbToOklab(r, g, b);
    const scored = this.labs
      .map((l, i) => (l ? { i, d: labDist2(lab, l) } : null))
      .filter((x): x is { i: number; d: number } => !!x)
      .sort((a, b) => a.d - b.d);
    const a = scored[0], bb = scored[1] ?? scored[0];
    if (!a || !bb) return [0, 0, 0];
    const da = Math.sqrt(a.d), db = Math.sqrt(bb.d);
    return [a.i, bb.i, da + db === 0 ? 0 : da / (da + db)];
  }
}

/**
 * Extract `k` representative colors from an image with k-means in OKLab
 * (deterministic farthest-point init). Transparent pixels (alpha < 128) are ignored.
 */
export function extractPalette(img: Image, k: number, maxSamples = 20000): Color[] {
  if (!Number.isFinite(k) || k <= 0) return [];
  const pts: Lab[] = [];
  const n = img.width * img.height;
  const step = Math.max(1, Math.floor(n / maxSamples));
  for (let i = 0; i < n; i += step) {
    if (img.data[i * 4 + 3]! < 128) continue;
    pts.push(rgbToOklab(img.data[i * 4]!, img.data[i * 4 + 1]!, img.data[i * 4 + 2]!));
  }
  if (!pts.length) return [];
  k = Math.min(k, pts.length);
  // Farthest-point initialisation starting from the darkest color.
  const centers: Lab[] = [pts.reduce((a, b) => (b[0] < a[0] ? b : a))];
  const nearestD = pts.map((p) => labDist2(p, centers[0]!));
  while (centers.length < k) {
    let far = 0;
    for (let i = 1; i < pts.length; i++) if (nearestD[i]! > nearestD[far]!) far = i;
    if (nearestD[far] === 0) break;
    centers.push([...pts[far]!] as Lab);
    for (let i = 0; i < pts.length; i++) nearestD[i] = Math.min(nearestD[i]!, labDist2(pts[i]!, centers.at(-1)!));
  }
  const assign = new Int32Array(pts.length);
  for (let iter = 0; iter < 12; iter++) {
    let moved = 0;
    pts.forEach((p, i) => {
      let best = 0, bd = Infinity;
      centers.forEach((c, j) => {
        const d = labDist2(p, c);
        if (d < bd) { bd = d; best = j; }
      });
      if (assign[i] !== best) { assign[i] = best; moved++; }
    });
    const sums = centers.map(() => [0, 0, 0, 0]);
    pts.forEach((p, i) => {
      const s = sums[assign[i]!]!;
      s[0]! += p[0]; s[1]! += p[1]; s[2]! += p[2]; s[3]!++;
    });
    sums.forEach((s, j) => { if (s[3]) centers[j] = [s[0]! / s[3]!, s[1]! / s[3]!, s[2]! / s[3]!]; });
    if (!moved && iter > 0) break;
  }
  const uniq = new Set<Color>();
  for (const c of centers) {
    const [r, g, b] = oklabToRgb(c);
    uniq.add(rgba(r, g, b));
  }
  return [...uniq].sort((a, b) => lightness(a) - lightness(b));
}

export const lightness = (c: Color) => {
  const [r, g, b] = unpack(c);
  return rgbToOklab(r, g, b)[0];
};

/**
 * Group palette colors into ramps by hue (achromatic colors form their own ramp),
 * each ordered dark → light. Returns arrays of palette indices.
 */
export function suggestRamps(colors: Color[], hueBuckets = 8): { name: string; indices: number[] }[] {
  const groups = new Map<string, number[]>();
  colors.forEach((c, i) => {
    if (i === 0) return;
    const [r, g, b] = unpack(c);
    const [, C, h] = labToLch(rgbToOklab(r, g, b));
    const key = C < 0.04 ? "neutral" : HUE_NAMES[Math.round(((h + Math.PI) / (2 * Math.PI)) * hueBuckets) % hueBuckets]!;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  return [...groups].map(([name, idx]) => ({ name, indices: idx.sort((a, b) => lightness(colors[a]!) - lightness(colors[b]!)) }));
}
const HUE_NAMES = ["teal", "blue", "violet", "magenta", "red", "orange", "yellow", "green"];

/**
 * Build a hue-shifted ramp around a base color: darker steps rotate hue toward cool (blue),
 * lighter steps toward warm (yellow), as pixel artists do. `hueShift` is degrees per step.
 */
export function hueShiftRamp(base: Color, steps: number, hueShift = 12, satShift = 0.1): Color[] {
  const [r, g, b] = unpack(base);
  const [L, C, h] = labToLch(rgbToOklab(r, g, b));
  const mid = (steps - 1) / 2;
  const span = Math.min(0.28, 0.16 + 0.03 * (steps - 1)); // short ramps need smaller jumps
  const out: Color[] = [];
  for (let s = 0; s < steps; s++) {
    const t = (s - mid) / Math.max(1, mid); // -1 dark … +1 light
    // Light bases leave little headroom: compress the highlight side instead of clipping two steps to white.
    const L2 = Math.min(0.97, Math.max(0.08, L + t * (t > 0 ? Math.min(span, Math.max(0.06, 0.97 - L)) : span)));
    // Rotate toward yellow (~1.2 rad) when lighter, toward blue (~-1.9 rad) when darker.
    // Shadows of yellows/oranges go toward red-orange (not through green); others toward blue.
    const warm = h > 0.75 && h < 2.2;
    const target = t > 0 ? 1.2 : warm ? 0.55 : -1.9;
    const delta = Math.atan2(Math.sin(target - h), Math.cos(target - h));
    const h2 = h + Math.sign(delta) * Math.min(Math.abs(delta), Math.abs(t) * ((hueShift * Math.PI) / 180) * mid);
    const C2 = Math.max(0, C * (1 + (t < 0 ? satShift : -satShift) * Math.abs(t)));
    const [rr, gg, bb] = lchToRgbInGamut([L2, C2, h2]);
    out.push(rgba(rr, gg, bb));
  }
  return out;
}
