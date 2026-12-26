import { PaletteMatcher } from "../color/palette-tools";
import type { Color } from "../model/types";
import type { Image } from "../render/composite";
import { ditherThreshold, type DitherPattern } from "./grid-ops";

export interface PixelizeOptions {
  width: number;
  height: number;
  fit: "contain" | "cover" | "stretch";
  method: "nearest" | "majority" | "edge-aware";
  dither: "none" | DitherPattern;
  removeBackground?: boolean;
  alphaThreshold?: number;
}

/**
 * Turn a reference image into palette indices at a target size (docs/AI-TOOLS.md §3.5).
 * Returns indices (0 = transparent) of size width×height.
 */
export function pixelize(src: Image, palette: Color[], o: PixelizeOptions): Uint8Array {
  const img = o.removeBackground ? removeBackground(src) : src;
  const { width: W, height: H } = o;
  const sx = img.width / W, sy = img.height / H;
  let scaleX = sx, scaleY = sy, offX = 0, offY = 0;
  if (o.fit !== "stretch") {
    const s = o.fit === "contain" ? Math.max(sx, sy) : Math.min(sx, sy);
    scaleX = scaleY = s;
    offX = (img.width - W * s) / 2;
    offY = (img.height - H * s) / 2;
  }
  const matcher = new PaletteMatcher(palette);
  const out = new Uint8Array(W * H);
  const alphaMin = o.alphaThreshold ?? 128;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const x0 = offX + x * scaleX, y0 = offY + y * scaleY;
      const c = sampleBlock(img, x0, y0, scaleX, scaleY, o.method, matcher, alphaMin);
      if (!c || c[3] < alphaMin) continue;
      if (o.dither === "none") out[y * W + x] = matcher.nearest(c[0], c[1], c[2]);
      else {
        const [a, b, t] = matcher.nearestPair(c[0], c[1], c[2]);
        out[y * W + x] = t * 0.9 > ditherThreshold(o.dither, x, y) ? b : a;
      }
    }
  return out;
}

type RGBA = [number, number, number, number];

function sampleBlock(img: Image, x0: number, y0: number, bw: number, bh: number, method: PixelizeOptions["method"], m: PaletteMatcher, alphaMin = 128): RGBA | null {
  const px = (x: number, y: number): RGBA | null => {
    const ix = Math.floor(x), iy = Math.floor(y);
    if (ix < 0 || iy < 0 || ix >= img.width || iy >= img.height) return null;
    const o = (iy * img.width + ix) * 4;
    return [img.data[o]!, img.data[o + 1]!, img.data[o + 2]!, img.data[o + 3]!];
  };
  if (method === "nearest" || (bw <= 1 && bh <= 1)) return px(x0 + bw / 2, y0 + bh / 2);
  // Gather samples on a grid inside the block.
  const n = Math.max(2, Math.min(8, Math.ceil(Math.max(bw, bh))));
  const samples: RGBA[] = [];
  let transparent = 0;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const c = px(x0 + ((i + 0.5) * bw) / n, y0 + ((j + 0.5) * bh) / n);
      if (!c || c[3] < alphaMin) transparent++;
      else samples.push(c);
    }
  if (transparent > samples.length) return null;
  // Majority vote over palette-quantized colors; return the mean color of the winning bucket.
  const buckets = new Map<number, RGBA[]>();
  for (const c of samples) {
    const k = m.nearest(c[0], c[1], c[2]);
    buckets.set(k, [...(buckets.get(k) ?? []), c]);
  }
  let best: RGBA[] = [];
  for (const b of buckets.values()) if (b.length > best.length) best = b;
  if (method === "edge-aware" && buckets.size > 1) {
    // Thin dark features (lines, outlines) survive downscaling: prefer the darkest bucket with ≥ 20% share.
    const luma = (c: RGBA) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
    const meanL = (b: RGBA[]) => b.reduce((s, c) => s + luma(c), 0) / b.length;
    const darkest = [...buckets.values()].filter((b) => b.length >= samples.length * 0.2).sort((a, b) => meanL(a) - meanL(b))[0];
    if (darkest && meanL(best) - meanL(darkest) > 60) best = darkest;
  }
  const mean = best.reduce((s, c) => [s[0] + c[0], s[1] + c[1], s[2] + c[2], s[3] + c[3]] as RGBA, [0, 0, 0, 0] as RGBA);
  return mean.map((v) => Math.round(v / best.length)) as RGBA;
}

/** Make pixels similar to opaque corner colors (flood-filled from the borders) transparent. */
export function removeBackground(img: Image, tolerance = 40): Image {
  const { width: w, height: h } = img;
  const data = new Uint8ClampedArray(img.data);
  if (w <= 0 || h <= 0) return { width: w, height: h, data };
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  const ref = (i: number) => [data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!];
  const corners = [0, w - 1, (h - 1) * w, h * w - 1];
  for (const c of corners) {
    // Already-transparent corners must not flood-fill [0,0,0] RGB into opaque black outlines.
    if (data[c * 4 + 3]! < 128) continue;
    const target = ref(c);
    stack.push(c);
    while (stack.length) {
      const i = stack.pop()!;
      if (seen[i]) continue;
      if (data[i * 4 + 3]! === 0) { seen[i] = 1; continue; }
      const [r, g, b] = ref(i);
      if (Math.abs(r! - target[0]!) + Math.abs(g! - target[1]!) + Math.abs(b! - target[2]!) > tolerance) continue;
      seen[i] = 1;
      data[i * 4 + 3] = 0;
      const x = i % w, y = Math.floor(i / w);
      if (x > 0) stack.push(i - 1);
      if (x < w - 1) stack.push(i + 1);
      if (y > 0) stack.push(i - w);
      if (y < h - 1) stack.push(i + w);
    }
  }
  return { width: w, height: h, data };
}
