import { decodePixels, encodePixels } from "../codec/patch";
import type { Command } from "../commands/types";
import { rgba, unpack } from "../model/color";
import { getOrCreateCel, readRegion, resolveCel, writeRegion } from "../model/pixels";
import { celKey, type Region, type Sprite } from "../model/types";
import type { Image } from "../render/composite";

export interface SoftPixel {
  x: number;
  y: number;
  /** Coverage / alpha in (0, 1]. */
  alpha: number;
}

export interface SoftStrokePoint {
  x: number;
  y: number;
  /** Optional pen pressure in [0.05, 1], defaults to 1. */
  pressure?: number;
}

export interface SoftBrushOptions {
  /** Base brush diameter in pixels (1..128). */
  size: number;
  /** Edge hardness in [0, 1]. 1 = crisp AA edge, 0 = soft Gaussian/smoothstep falloff. */
  hardness: number;
  /** Stroke max opacity cap in [0, 1]. */
  opacity: number;
  /** Per-dab flow in [0, 1]. */
  flow: number;
  /** Dab spacing as fraction of diameter (e.g. 0.25 = 25% of size). */
  spacing: number;
  /** Packed RGBA (for rgba mode) or palette index (for indexed mode). */
  color: number;
  /** Erase alpha instead of painting color. */
  erase?: boolean;
  /** Taper start & end of stroke in [0, 1] (0 = blunt, 0.8 = sharp calligraphic ends). */
  taper?: number;
  /** Subtle deterministic per-stroke RGB jitter in [0, 0.35] for natural oil/gouache feel. */
  colorJitter?: number;
  /** Multi-bristle sub-dabs across brush width (1..7, default 1). */
  bristles?: number;
  /** Optional deterministic seed for jitter/bristles. */
  seed?: number;
  /** Optional selection mask (1 = editable, 0 = protected). */
  selectionMask?: Uint8Array | null;
}

export interface SoftBatchStroke extends SoftBrushOptions {
  points: SoftStrokePoint[];
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Xiaolin Wu anti-aliased line rasterizer.
 * Returns pixel coordinates with fractional coverage alpha in (0, 1].
 */
export function aaLine(x0: number, y0: number, x1: number, y1: number): SoftPixel[] {
  const out: SoftPixel[] = [];
  const plot = (x: number, y: number, c: number) => {
    const a = clamp01(c);
    if (a > 1e-4) out.push({ x, y, alpha: a });
  };
  const ipart = (x: number) => Math.floor(x);
  const fpart = (x: number) => x - Math.floor(x);
  const rfpart = (x: number) => 1 - fpart(x);

  const steep = Math.abs(y1 - y0) > Math.abs(x1 - x0);
  let ax = steep ? y0 : x0;
  let ay = steep ? x0 : y0;
  let bx = steep ? y1 : x1;
  let by = steep ? x1 : y1;

  if (ax > bx) {
    [ax, bx] = [bx, ax];
    [ay, by] = [by, ay];
  }

  const dx = bx - ax;
  const dy = by - ay;
  const gradient = dx === 0 ? 1 : dy / dx;

  // First endpoint
  let xend = Math.round(ax);
  let yend = ay + gradient * (xend - ax);
  let xgap = rfpart(ax + 0.5);
  const xpxl1 = xend;
  const ypxl1 = ipart(yend);
  if (steep) {
    plot(ypxl1, xpxl1, rfpart(yend) * xgap);
    plot(ypxl1 + 1, xpxl1, fpart(yend) * xgap);
  } else {
    plot(xpxl1, ypxl1, rfpart(yend) * xgap);
    plot(xpxl1, ypxl1 + 1, fpart(yend) * xgap);
  }
  let intery = yend + gradient;

  // Second endpoint
  xend = Math.round(bx);
  yend = by + gradient * (xend - bx);
  xgap = fpart(bx + 0.5);
  const xpxl2 = xend;
  const ypxl2 = ipart(yend);
  if (steep) {
    plot(ypxl2, xpxl2, rfpart(yend) * xgap);
    plot(ypxl2 + 1, xpxl2, fpart(yend) * xgap);
  } else {
    plot(xpxl2, ypxl2, rfpart(yend) * xgap);
    plot(xpxl2, ypxl2 + 1, fpart(yend) * xgap);
  }

  // Main loop
  if (steep) {
    for (let x = xpxl1 + 1; x < xpxl2; x++) {
      plot(ipart(intery), x, rfpart(intery));
      plot(ipart(intery) + 1, x, fpart(intery));
      intery += gradient;
    }
  } else {
    for (let x = xpxl1 + 1; x < xpxl2; x++) {
      plot(x, ipart(intery), rfpart(intery));
      plot(x, ipart(intery) + 1, fpart(intery));
      intery += gradient;
    }
  }

  return out;
}

/**
 * Signed-distance anti-aliased ellipse (outline or filled).
 */
export function aaEllipse(cx: number, cy: number, rx: number, ry: number, filled = false): SoftPixel[] {
  if (rx <= 0 || ry <= 0) return [];
  const x0 = Math.floor(cx - rx - 1.5);
  const y0 = Math.floor(cy - ry - 1.5);
  const x1 = Math.ceil(cx + rx + 1.5);
  const y1 = Math.ceil(cy + ry + 1.5);
  const out: SoftPixel[] = [];

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      const d = Math.hypot(nx, ny);
      // Approximate pixel-space SDF using gradient magnitude
      const gx = nx / rx;
      const gy = ny / ry;
      const grad = Math.hypot(gx, gy) || 1;
      const distPx = (d - 1) / grad;
      const alpha = filled ? clamp01(0.5 - distPx) : clamp01(1 - Math.abs(distPx));
      if (alpha > 1e-4) out.push({ x, y, alpha });
    }
  }
  return out;
}

/** Compute SDF dab falloff in [0, 1] at distance ratio t = dist / radius. */
function dabAlpha(dist: number, radius: number, hardness: number): number {
  if (radius <= 0.5) return dist <= 0.5 ? 1 : 0;
  if (dist >= radius + 0.5) return 0;
  const h = clamp01(hardness);
  const core = radius * h;
  if (dist <= core) return 1;
  const span = Math.max(1, radius - core + 0.5);
  const t = clamp01((dist - core) / span);
  // Smoothstep falloff for soft edge, crisp 1px AA at hardness = 1
  return 1 - t * t * (3 - 2 * t);
}

/**
 * Pure soft/anti-aliased brush stroke rasterizer (PLAN.md §18.2 Phase 1).
 * Compiles to a minimal dirty-region `cel.patch` Command.
 */
export function softBrushStroke(
  sprite: Sprite,
  layerId: string,
  frameId: string,
  points: SoftStrokePoint[],
  opts: SoftBrushOptions,
): { command: Command | null; region: Region | null } {
  if (!points.length) return { command: null, region: null };
  const layer = sprite.layers.find((l) => l.id === layerId);
  if (!layer || layer.locked || layer.kind === "group") return { command: null, region: null };

  const w = sprite.width;
  const h = sprite.height;
  const baseSize = Math.max(1, Math.min(128, opts.size));
  const hardness = clamp01(opts.hardness);
  const opacity = clamp01(opts.opacity);
  const flow = clamp01(opts.flow);
  const spacingRatio = Math.max(0.05, Math.min(2, opts.spacing));

  // Build evenly spaced dab centers along polyline with interpolated pressure
  const dabs: { x: number; y: number; pressure: number }[] = [];
  const firstP = clamp01(points[0]!.pressure ?? 1) || 0.05;
  dabs.push({ x: points[0]!.x, y: points[0]!.y, pressure: firstP });

  let carry = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const pa = clamp01(a.pressure ?? 1) || 0.05;
    const pb = clamp01(b.pressure ?? 1) || 0.05;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const segLen = Math.hypot(dx, dy);
    if (segLen < 1e-4) continue;

    let dist = 0;
    while (true) {
      const pAt = pa + (pb - pa) * (dist / segLen);
      const step = Math.max(0.5, baseSize * Math.max(0.15, pAt) * spacingRatio);
      const need = step - carry;
      if (dist + need > segLen) {
        carry += segLen - dist;
        break;
      }
      dist += need;
      carry = 0;
      const t = dist / segLen;
      dabs.push({
        x: a.x + dx * t,
        y: a.y + dy * t,
        pressure: pa + (pb - pa) * t,
      });
    }
  }

  // Apply optional taper at stroke ends + multi-bristle offsets
  const taper = clamp01(opts.taper ?? 0);
  const bristles = Math.max(1, Math.min(7, Math.round(opts.bristles ?? 1)));
  if (taper > 0 && dabs.length > 2) {
    for (let i = 0; i < dabs.length; i++) {
      const u = i / (dabs.length - 1);
      const endFade = Math.sin(Math.PI * u); // 0 at ends, 1 in middle
      const factor = (1 - taper) + taper * Math.pow(endFade, 0.55);
      dabs[i]!.pressure = Math.max(0.08, dabs[i]!.pressure * factor);
    }
  }

  // Deterministic jitter helper
  let rng = ((opts.seed ?? Math.round(points[0]!.x * 73856093 + points[0]!.y * 19349663)) >>> 0) || 1;
  const nextRand = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 0xffffffff;
  };

  // Compute tight bounding box across all dabs
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (const d of dabs) {
    const r = (baseSize * Math.max(0.15, d.pressure)) / 2 + 2;
    minX = Math.min(minX, Math.floor(d.x - r));
    minY = Math.min(minY, Math.floor(d.y - r));
    maxX = Math.max(maxX, Math.ceil(d.x + r));
    maxY = Math.max(maxY, Math.ceil(d.y + r));
  }
  minX = Math.max(0, minX);
  minY = Math.max(0, minY);
  maxX = Math.min(w - 1, maxX);
  maxY = Math.min(h - 1, maxY);
  if (maxX < minX || maxY < minY) return { command: null, region: null };

  const reg: Region = { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  const cel = resolveCel(sprite, celKey(layerId, frameId));
  const before = readRegion(sprite, cel, reg);
  const accum = new Float32Array(reg.w * reg.h);

  // Accumulate dab coverage into stroke alpha buffer capped at `opacity`
  for (let di = 0; di < dabs.length; di++) {
    const d = dabs[di]!;
    const prev = dabs[Math.max(0, di - 1)]!;
    const next = dabs[Math.min(dabs.length - 1, di + 1)]!;
    const tx = next.x - prev.x;
    const ty = next.y - prev.y;
    const tlen = Math.hypot(tx, ty) || 1;
    const nx = -ty / tlen;
    const ny = tx / tlen;

    const r = (baseSize * Math.max(0.15, d.pressure)) / 2;
    const subR = bristles > 1 ? Math.max(0.7, r * (0.65 / Math.sqrt(bristles))) : r;

    for (let b = 0; b < bristles; b++) {
      const bFrac = bristles === 1 ? 0 : (b / (bristles - 1) - 0.5) * 1.4;
      const bx = d.x + nx * r * bFrac;
      const by = d.y + ny * r * bFrac;
      const x0 = Math.max(minX, Math.floor(bx - subR - 1));
      const y0 = Math.max(minY, Math.floor(by - subR - 1));
      const x1 = Math.min(maxX, Math.ceil(bx + subR + 1));
      const y1 = Math.min(maxY, Math.ceil(by + subR + 1));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          if (opts.selectionMask && !opts.selectionMask[y * w + x]) continue;
          const a = dabAlpha(Math.hypot(x - bx, y - by), subR, hardness) * flow;
          if (a <= 1e-4) continue;
          const li = (y - minY) * reg.w + (x - minX);
          const cur = accum[li]!;
          accum[li] = Math.min(opacity, cur + a * (1 - cur));
        }
      }
    }
  }

  let changed = false;
  if (sprite.colorMode === "rgba") {
    const out = new Uint32Array(before.length);
    const [rawR, rawG, rawB, sa] = unpack(opts.color);
    const jit = clamp01(opts.colorJitter ?? 0) * 0.35;
    const jAmt = (nextRand() - 0.5) * 2 * jit * 255;
    const jWarm = (nextRand() - 0.5) * jit * 90;
    const sr = Math.max(0, Math.min(255, Math.round(rawR + jAmt + jWarm)));
    const sg = Math.max(0, Math.min(255, Math.round(rawG + jAmt)));
    const sb = Math.max(0, Math.min(255, Math.round(rawB + jAmt - jWarm)));
    const srcA = sa / 255;
    for (let i = 0; i < before.length; i++) {
      const dst = before[i]!;
      const strokeA = accum[i]!;
      if (strokeA <= 1e-4 || (layer.alphaLock && (dst & 0xff) === 0)) {
        out[i] = dst;
        continue;
      }
      const [dr, dg, db, da] = unpack(dst);
      const daN = da / 255;
      if (opts.erase) {
        const na = Math.round(daN * (1 - strokeA) * 255);
        out[i] = na === 0 ? 0 : rgba(dr, dg, db, na);
      } else {
        const effA = strokeA * srcA;
        const outA = effA + daN * (1 - effA);
        if (outA <= 1e-5) {
          out[i] = 0;
        } else {
          const r = Math.round((sr * effA + dr * daN * (1 - effA)) / outA);
          const g = Math.round((sg * effA + dg * daN * (1 - effA)) / outA);
          const b = Math.round((sb * effA + db * daN * (1 - effA)) / outA);
          const a = Math.round(outA * 255);
          out[i] = a === 0 ? 0 : rgba(r, g, b, a);
        }
      }
      if (out[i] !== dst) changed = true;
    }
    if (!changed) return { command: null, region: null };
    return {
      command: { t: "cel.patch", layerId, frameId, region: reg, data: encodePixels(out) },
      region: reg,
    };
  }

  // Indexed fallback: threshold coverage >= 0.5
  const out = new Uint8Array(before.length);
  for (let i = 0; i < before.length; i++) {
    const dst = before[i]!;
    if (accum[i]! >= 0.5 && !(layer.alphaLock && dst === 0)) {
      out[i] = opts.erase ? 0 : opts.color;
    } else {
      out[i] = dst;
    }
    if (out[i] !== dst) changed = true;
  }
  if (!changed) return { command: null, region: null };
  return {
    command: { t: "cel.patch", layerId, frameId, region: reg, data: encodePixels(out) },
    region: reg,
  };
}

export interface PaintReferenceSoftOptions {
  /** Detail level controls finest brush pass size: low=6px, medium=3.5px, high=2px. */
  detail?: "low" | "medium" | "high";
  /** Edge hardness for painterly strokes in [0, 1] (default 0.25). */
  hardness?: number;
  /** Stroke opacity per pass in [0.2, 1] (default 0.85). */
  opacity?: number;
}

/**
 * Paint a reference image onto an RGBA layer using multi-scale painterly soft brush strokes
 * aligned to local luminance gradients (coarse wash -> midtone blocking -> fine detail).
 */
export function paintReferenceSoft(
  sprite: Sprite,
  layerId: string,
  frameId: string,
  ref: Image,
  opts: PaintReferenceSoftOptions = {},
): { command: Command | null; strokeCount: number } {
  if (sprite.colorMode !== "rgba") {
    throw new Error("paintReferenceSoft requires colorMode: 'rgba'");
  }
  const layer = sprite.layers.find((l) => l.id === layerId);
  if (!layer || layer.locked || layer.kind === "group") return { command: null, strokeCount: 0 };

  const w = sprite.width;
  const h = sprite.height;
  const hardness = clamp01(opts.hardness ?? 0.25);
  const passOpacity = clamp01(opts.opacity ?? 0.85);
  const detail = opts.detail ?? "high";

  // Resample reference bilinearly to canvas w×h
  const refR = new Float32Array(w * h);
  const refG = new Float32Array(w * h);
  const refB = new Float32Array(w * h);
  const refA = new Float32Array(w * h);
  const lum = new Float32Array(w * h);

  for (let y = 0; y < h; y++) {
    const sy = ((y + 0.5) * ref.height) / h - 0.5;
    const y0 = Math.max(0, Math.min(ref.height - 1, Math.floor(sy)));
    const y1 = Math.max(0, Math.min(ref.height - 1, y0 + 1));
    const fy = Math.max(0, sy - y0);
    for (let x = 0; x < w; x++) {
      const sx = ((x + 0.5) * ref.width) / w - 0.5;
      const x0 = Math.max(0, Math.min(ref.width - 1, Math.floor(sx)));
      const x1 = Math.max(0, Math.min(ref.width - 1, x0 + 1));
      const fx = Math.max(0, sx - x0);
      const i00 = (y0 * ref.width + x0) * 4;
      const i10 = (y0 * ref.width + x1) * 4;
      const i01 = (y1 * ref.width + x0) * 4;
      const i11 = (y1 * ref.width + x1) * 4;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      const r = ref.data[i00]! * w00 + ref.data[i10]! * w10 + ref.data[i01]! * w01 + ref.data[i11]! * w11;
      const g = ref.data[i00 + 1]! * w00 + ref.data[i10 + 1]! * w10 + ref.data[i01 + 1]! * w01 + ref.data[i11 + 1]! * w11;
      const b = ref.data[i00 + 2]! * w00 + ref.data[i10 + 2]! * w10 + ref.data[i01 + 2]! * w01 + ref.data[i11 + 2]! * w11;
      const a = ref.data[i00 + 3]! * w00 + ref.data[i10 + 3]! * w10 + ref.data[i01 + 3]! * w01 + ref.data[i11 + 3]! * w11;
      const idx = y * w + x;
      refR[idx] = r;
      refG[idx] = g;
      refB[idx] = b;
      refA[idx] = a / 255;
      lum[idx] = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    }
  }

  // Sobel gradient for stroke orientation & detail density
  const gradMag = new Float32Array(w * h);
  const tanX = new Float32Array(w * h);
  const tanY = new Float32Array(w * h);
  const L = (x: number, y: number) => lum[Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x))]!;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const gx = -L(x - 1, y - 1) + L(x + 1, y - 1) - 2 * L(x - 1, y) + 2 * L(x + 1, y) - L(x - 1, y + 1) + L(x + 1, y + 1);
      const gy = -L(x - 1, y - 1) - 2 * L(x, y - 1) - L(x + 1, y - 1) + L(x - 1, y + 1) + 2 * L(x, y + 1) + L(x + 1, y + 1);
      const mag = Math.hypot(gx, gy);
      const i = y * w + x;
      gradMag[i] = mag;
      if (mag > 1e-4) {
        // Tangent perpendicular to gradient (follows contours!)
        tanX[i] = -gy / mag;
        tanY[i] = gx / mag;
      } else {
        tanX[i] = 1;
        tanY[i] = 0;
      }
    }
  }

  // Working canvas initialized from existing cel
  const reg: Region = { x: 0, y: 0, w, h };
  const existing = readRegion(sprite, resolveCel(sprite, celKey(layerId, frameId)), reg);
  const bufR = new Float32Array(w * h);
  const bufG = new Float32Array(w * h);
  const bufB = new Float32Array(w * h);
  const bufA = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const [r, g, b, a] = unpack(existing[i]!);
    bufR[i] = r;
    bufG[i] = g;
    bufB[i] = b;
    bufA[i] = a / 255;
  }

  let strokeCount = 0;
  const stampSoftStroke = (cx: number, cy: number, radius: number, len: number, hard: number, op: number) => {
    const ci = Math.max(0, Math.min(h - 1, Math.round(cy))) * w + Math.max(0, Math.min(w - 1, Math.round(cx)));
    const sa = refA[ci]!;
    if (sa <= 0.02) return;
    const sr = refR[ci]!;
    const sg = refG[ci]!;
    const sb = refB[ci]!;
    const tx = tanX[ci]!;
    const ty = tanY[ci]!;
    const steps = Math.max(1, Math.ceil(len / Math.max(0.8, radius * 0.5)));
    strokeCount++;

    for (let s = 0; s < steps; s++) {
      const t = steps === 1 ? 0 : (s / (steps - 1) - 0.5) * len;
      const dx = cx + tx * t;
      const dy = cy + ty * t;
      const x0 = Math.max(0, Math.floor(dx - radius - 1));
      const y0 = Math.max(0, Math.floor(dy - radius - 1));
      const x1 = Math.min(w - 1, Math.ceil(dx + radius + 1));
      const y1 = Math.min(h - 1, Math.ceil(dy + radius + 1));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const a = dabAlpha(Math.hypot(x - dx, y - dy), radius, hard) * op * sa;
          if (a <= 1e-4) continue;
          const idx = y * w + x;
          const da = bufA[idx]!;
          const outA = a + da * (1 - a);
          if (outA <= 1e-5) continue;
          bufR[idx] = (sr * a + bufR[idx]! * da * (1 - a)) / outA;
          bufG[idx] = (sg * a + bufG[idx]! * da * (1 - a)) / outA;
          bufB[idx] = (sb * a + bufB[idx]! * da * (1 - a)) / outA;
          bufA[idx] = outA;
        }
      }
    }
  };

  // Multi-scale painterly passes
  const passes: Array<{ step: number; radius: number; len: number; hard: number; minGrad: number; op: number }> = [
    { step: 14, radius: 14, len: 18, hard: Math.max(0, hardness - 0.2), minGrad: 0, op: 0.95 },
    { step: 7, radius: 6.5, len: 10, hard: hardness, minGrad: 0, op: passOpacity },
    { step: 3.5, radius: 3.2, len: 5, hard: Math.min(1, hardness + 0.15), minGrad: 0.03, op: passOpacity * 0.9 },
  ];
  if (detail === "high") {
    passes.push({ step: 2, radius: 1.6, len: 2.5, hard: Math.min(1, hardness + 0.35), minGrad: 0.07, op: passOpacity * 0.85 });
  } else if (detail === "low") {
    passes.splice(2, 1);
  }

  for (let pi = 0; pi < passes.length; pi++) {
    const p = passes[pi]!;
    const offset = (pi * 1.7) % p.step;
    for (let y = offset; y < h; y += p.step) {
      for (let x = offset; x < w; x += p.step) {
        const gi = Math.min(h - 1, Math.round(y)) * w + Math.min(w - 1, Math.round(x));
        if (gradMag[gi]! < p.minGrad) continue;
        stampSoftStroke(x, y, p.radius, p.len, p.hard, p.op);
      }
    }
  }

  const out = new Uint32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const a = Math.round(clamp01(bufA[i]!) * 255);
    out[i] = a === 0 ? 0 : rgba(Math.round(bufR[i]!), Math.round(bufG[i]!), Math.round(bufB[i]!), a);
  }

  return {
    command: { t: "cel.patch", layerId, frameId, region: reg, data: encodePixels(out) },
    strokeCount,
  };
}

/**
 * Execute multiple soft/AA brush strokes sequentially on a layer and return a single `cel.patch` Command.
 * Keeps undo atomic and avoids per-stroke encode overhead for AI painting.
 */
export function softBrushBatch(
  sprite: Sprite,
  layerId: string,
  frameId: string,
  strokes: SoftBatchStroke[],
): { command: Command | null; appliedCount: number } {
  if (!strokes.length) return { command: null, appliedCount: 0 };
  const layer = sprite.layers.find((l) => l.id === layerId);
  if (!layer || layer.locked || layer.kind === "group") return { command: null, appliedCount: 0 };

  const w = sprite.width;
  const h = sprite.height;
  const reg: Region = { x: 0, y: 0, w, h };
  const key = celKey(layerId, frameId);
  const origCel = resolveCel(sprite, key);

  // Clone into a temporary tiled cel so caller's sprite isn't mutated
  const tempSprite: Sprite = { ...sprite, cels: new Map() };
  const tempCel = getOrCreateCel(tempSprite, layerId, frameId);
  if (origCel) {
    writeRegion(tempSprite, tempCel, reg, readRegion(sprite, origCel, reg));
  }

  let appliedCount = 0;
  for (let si = 0; si < strokes.length; si++) {
    const st = strokes[si]!;
    const { command, region } = softBrushStroke(tempSprite, layerId, frameId, st.points, {
      ...st,
      seed: st.seed ?? (si + 1) * 2654435761,
    });
    if (!command || command.t !== "cel.patch" || !region) continue;
    const patched = decodePixels(command.data, sprite.colorMode, region.w * region.h);
    writeRegion(tempSprite, tempCel, region, patched);
    appliedCount++;
  }

  if (appliedCount === 0) return { command: null, appliedCount: 0 };
  return {
    command: { t: "cel.patch", layerId, frameId, region: reg, data: encodePixels(readRegion(tempSprite, tempCel, reg)) },
    appliedCount,
  };
}
