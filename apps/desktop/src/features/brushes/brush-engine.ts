import {
  celKey,
  line,
  oklabToRgb,
  PaletteMatcher,
  pixelPerfect,
  plotToPatch,
  rampIndex,
  readRegion,
  resolveCel,
  rgba,
  rgbToOklab,
  shiftOnRamp,
  spriteRegion,
  unpack,
  type Point,
  type Sprite,
} from "@oxel/core";
import type {
  BrushDefinition,
  BrushDitherPattern,
  BrushPixelEdit,
  BrushStrokeOptions,
  BrushStrokeResult,
  BrushSymmetry,
} from "./types";

const BAYER2 = [0, 2, 3, 1];
const BAYER4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];
// Sparse stipple matrix (4x4) weighted toward isolated organic dots
const SPARSE4 = [
  0, 12, 4, 14,
  10, 6, 15, 2,
  3, 13, 1, 9,
  11, 7, 8, 5,
];

function posMod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

/** Positive-modulo ordered dither threshold in (0, 1). */
export function brushDitherThreshold(pattern: BrushDitherPattern, x: number, y: number): number {
  switch (pattern) {
    case "checker":
      return posMod(x + y, 2) ? 0.75 : 0.25;
    case "bayer2": {
      const mx = posMod(x, 2);
      const my = posMod(y, 2);
      return (BAYER2[my * 2 + mx]! + 0.5) / 4;
    }
    case "bayer4": {
      const mx = posMod(x, 4);
      const my = posMod(y, 4);
      return (BAYER4[my * 4 + mx]! + 0.5) / 16;
    }
    case "sparse": {
      const mx = posMod(x, 4);
      const my = posMod(y, 4);
      return (SPARSE4[my * 4 + mx]! + 0.5) / 16;
    }
  }
}

/** Deterministic Mulberry32 PRNG for reproducible scatter and jitter. */
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface TipMask {
  width: number;
  height: number;
  mask: Uint8Array;
}

/** Generate a 0/1 tip footprint mask for any BrushDefinition. */
export function generateTipMask(brush: BrushDefinition): TipMask {
  if (brush.tipKind === "custom" && brush.customTip) {
    const { width, height, pixels } = brush.customTip;
    const mask = new Uint8Array(width * height);
    for (let i = 0; i < width * height; i++) mask[i] = pixels[i] ? 1 : 0;
    // Scale custom tip nearest-neighbor only if brush.size differs from native max dimension
    const nativeMax = Math.max(width, height);
    const target = Math.max(1, Math.min(32, Math.round(brush.size)));
    if (target === nativeMax) return { width, height, mask };
    const scale = target / nativeMax;
    const nw = Math.max(1, Math.min(32, Math.round(width * scale)));
    const nh = Math.max(1, Math.min(32, Math.round(height * scale)));
    const scaled = new Uint8Array(nw * nh);
    for (let y = 0; y < nh; y++) {
      const sy = Math.min(height - 1, Math.floor((y * height) / nh));
      for (let x = 0; x < nw; x++) {
        const sx = Math.min(width - 1, Math.floor((x * width) / nw));
        scaled[y * nw + x] = mask[sy * width + sx]!;
      }
    }
    return { width: nw, height: nh, mask: scaled };
  }

  const s = Math.max(1, Math.min(32, Math.round(brush.size)));
  if (s === 1) {
    return { width: 1, height: 1, mask: new Uint8Array([1]) };
  }

  const mask = new Uint8Array(s * s);
  if (brush.tipKind === "square") {
    mask.fill(1);
    return { width: s, height: s, mask };
  }

  if (brush.tipKind === "round" || brush.tipKind === "pixel-perfect") {
    const cx = (s - 1) / 2;
    const cy = (s - 1) / 2;
    // Pixel-art friendly radius bias so 2x2 is full, 3x3 is plus/round, 4x4/5x5 have clipped corners
    const r = s / 2;
    const r2 = r * r + (s <= 2 ? 0.5 : -0.15);
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= r2) mask[y * s + x] = 1;
      }
    }
    if (!mask.some((v) => v === 1)) mask[Math.floor(s / 2) * s + Math.floor(s / 2)] = 1;
    return { width: s, height: s, mask };
  }

  if (brush.tipKind === "calligraphy") {
    const angle = ((brush.calligraphyAngle ?? 45) * Math.PI) / 180;
    const dx = Math.cos(angle) * ((s - 1) / 2);
    const dy = -Math.sin(angle) * ((s - 1) / 2);
    const cx = (s - 1) / 2;
    const cy = (s - 1) / 2;
    const pts = line(Math.round(cx - dx), Math.round(cy - dy), Math.round(cx + dx), Math.round(cy + dy));
    for (const [x, y] of pts) {
      if (x >= 0 && y >= 0 && x < s && y < s) mask[y * s + x] = 1;
    }
    if (!mask.some((v) => v === 1)) mask[0] = 1;
    return { width: s, height: s, mask };
  }

  // "texture" built-in procedural noise/stipple tip
  const cx = (s - 1) / 2;
  const cy = (s - 1) / 2;
  const r2 = (s / 2) * (s / 2);
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= r2 && brushDitherThreshold("sparse", x, y) < 0.65) {
        mask[y * s + x] = 1;
      }
    }
  }
  if (!mask.some((v) => v === 1)) mask[Math.floor(s / 2) * s + Math.floor(s / 2)] = 1;
  return { width: s, height: s, mask };
}

/** Convert raw pointer polyline into Bresenham-interpolated, optional pixel-perfect & spaced stamp centers. */
export function sampleStrokePath(points: Point[], brush: BrushDefinition): Point[] {
  if (!points.length) return [];
  const raw: Point[] = [];
  for (let i = 0; i < points.length; i++) {
    const curr = points[i]!;
    if (i === 0) {
      raw.push([Math.round(curr[0]), Math.round(curr[1])]);
      continue;
    }
    const prev = points[i - 1]!;
    const seg = line(Math.round(prev[0]), Math.round(prev[1]), Math.round(curr[0]), Math.round(curr[1]));
    for (let j = 1; j < seg.length; j++) raw.push(seg[j]!);
  }

  const cleaned =
    brush.pixelPerfect || brush.tipKind === "pixel-perfect" ? pixelPerfect(raw) : raw;

  const spacing = Math.max(1, Math.round(brush.spacing));
  if (spacing <= 1 || cleaned.length <= 1) return cleaned;

  const out: Point[] = [cleaned[0]!];
  let acc = 0;
  for (let i = 1; i < cleaned.length; i++) {
    const prev = cleaned[i - 1]!;
    const curr = cleaned[i]!;
    acc += Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
    if (acc >= spacing) {
      out.push(curr);
      acc = 0;
    }
  }
  return out;
}

function colorLightness(sprite: Sprite, val: number): number {
  if (val === 0) return 0;
  const packed = sprite.colorMode === "indexed" ? (sprite.palette.colors[val] ?? 0) : val;
  const [r, g, b] = unpack(packed);
  return rgbToOklab(r, g, b)[0];
}

function shadeValue(
  sprite: Sprite,
  currentVal: number,
  steps: number,
  rIdx: Map<number, { ramp: { indices: number[] }; pos: number }>,
  matcher: PaletteMatcher | null,
): number {
  if (currentVal === 0) return 0;
  if (sprite.colorMode === "indexed") {
    const shifted = shiftOnRamp(currentVal, steps, rIdx as never);
    if (shifted !== currentVal) return shifted;
    // Fallback: perceptual lightness shift in OKLab mapped to nearest palette color
    const packed = sprite.palette.colors[currentVal] ?? 0;
    const [r, g, b] = unpack(packed);
    const [L, a, bb] = rgbToOklab(r, g, b);
    const nextL = Math.max(0.05, Math.min(0.98, L + steps * 0.12));
    const [nr, ng, nb] = oklabToRgb([nextL, a, bb]);
    return matcher ? matcher.nearest(nr, ng, nb) : currentVal;
  }
  // RGBA mode: perceptual OKLab lightness shift keeping alpha
  const [r, g, b, a] = unpack(currentVal);
  if (a === 0) return 0;
  const [L, oa, ob] = rgbToOklab(r, g, b);
  const nextL = Math.max(0.04, Math.min(0.98, L + steps * 0.11));
  const [nr, ng, nb] = oklabToRgb([nextL, oa, ob]);
  return rgba(nr, ng, nb, a);
}

/**
 * Compute pixel edits and a single atomic `cel.patch` Command for a brush stroke.
 * Never mutates the sprite directly!
 */
export function computeBrushStroke(
  sprite: Sprite,
  layerId: string,
  frameId: string,
  path: Point[],
  brush: BrushDefinition,
  opts: BrushStrokeOptions,
): BrushStrokeResult {
  const layer = sprite.layers.find((l) => l.id === layerId);
  if (!layer || layer.locked || !path.length) {
    return { edits: [], command: null, pixelCount: 0, stampedPath: [] };
  }

  const w = sprite.width;
  const h = sprite.height;
  const cel = resolveCel(sprite, celKey(layerId, frameId));
  const snapshot = readRegion(sprite, cel, spriteRegion(sprite));

  const sym: BrushSymmetry = {
    x: Boolean(brush.symmetry.x || opts.symmetry?.x),
    y: Boolean(brush.symmetry.y || opts.symmetry?.y),
  };

  const stampedPath = sampleStrokePath(path, brush);
  const tip = generateTipMask(brush);
  const ox = Math.floor((tip.width - 1) / 2);
  const oy = Math.floor((tip.height - 1) / 2);

  const seed = opts.seed ?? ((Math.round(path[0]![0]) * 73856093) ^ (Math.round(path[0]![1]) * 19349663));
  const rng = makeRng(seed);

  const rIdx = rampIndex(sprite.palette.ramps);
  const matcher = sprite.colorMode === "indexed" ? new PaletteMatcher(sprite.palette.colors) : null;

  // Determine replace target if mode === "replace"
  let replaceTarget = opts.replaceTarget ?? brush.replaceTarget;
  if (brush.mode === "replace" && replaceTarget === undefined) {
    const [sx, sy] = stampedPath[0]!;
    if (sx >= 0 && sy >= 0 && sx < w && sy < h) {
      replaceTarget = snapshot[sy * w + sx]!;
    }
  }

  // Precompute dark-outline mask if mode === "outline-aware"
  let protectedOutline: Uint8Array | null = null;
  if (brush.mode === "outline-aware" && !opts.erase) {
    protectedOutline = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const v = snapshot[i]!;
        if (!v) continue;
        // Consider a pixel an outline if it borders transparency AND is dark (L < 0.38)
        // OR if protectDark is enabled and it is a very dark line color (L < 0.24).
        const isBorder =
          x === 0 ||
          y === 0 ||
          x === w - 1 ||
          y === h - 1 ||
          snapshot[i - 1] === 0 ||
          snapshot[i + 1] === 0 ||
          snapshot[i - w] === 0 ||
          snapshot[i + w] === 0;
        const L = colorLightness(sprite, v);
        if ((isBorder && L < 0.42) || (brush.outlineAwareProtectDark !== false && L < 0.24)) {
          protectedOutline[i] = 1;
        }
      }
    }
  }

  const editMap = new Map<number, number>();
  const touchedShade = new Set<number>();
  const paintVal = opts.erase ? 0 : opts.color;
  const shadeDelta = (brush.shadeDirection === "lighten" ? 1 : -1) * Math.max(1, Math.min(3, brush.shadeSteps));

  const tryStampPixel = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const idx = y * w + x;
    if (opts.selectionMask && !opts.selectionMask[idx]) return;

    const existing = snapshot[idx]!;
    if (layer.alphaLock && existing === 0) return;

    if (brush.jitter > 0 && rng() < brush.jitter) return;
    if (brush.opacity < 0.999 && brush.opacity <= brushDitherThreshold("bayer4", x, y)) return;

    if (opts.erase) {
      if (existing !== 0 || editMap.has(idx)) editMap.set(idx, 0);
      return;
    }

    switch (brush.mode) {
      case "normal": {
        editMap.set(idx, paintVal);
        break;
      }
      case "dither": {
        const th = brushDitherThreshold(brush.ditherPattern, x, y);
        if (brush.ditherDensity > th) {
          editMap.set(idx, paintVal);
        } else if (opts.secondaryColor !== undefined && opts.secondaryColor !== 0) {
          editMap.set(idx, opts.secondaryColor);
        }
        break;
      }
      case "shade": {
        if (existing === 0 || touchedShade.has(idx)) return;
        const nextVal = shadeValue(sprite, existing, shadeDelta, rIdx, matcher);
        touchedShade.add(idx);
        if (nextVal !== existing) editMap.set(idx, nextVal);
        break;
      }
      case "replace": {
        if (replaceTarget === undefined || existing !== replaceTarget) return;
        editMap.set(idx, paintVal);
        break;
      }
      case "outline-aware": {
        if (existing === 0) return;
        if (protectedOutline && protectedOutline[idx]) return;
        editMap.set(idx, paintVal);
        break;
      }
    }
  };

  const stampAt = (cx: number, cy: number) => {
    for (let ty = 0; ty < tip.height; ty++) {
      for (let tx = 0; tx < tip.width; tx++) {
        if (!tip.mask[ty * tip.width + tx]) continue;
        const px = cx + tx - ox;
        const py = cy + ty - oy;
        tryStampPixel(px, py);
        if (sym.x) tryStampPixel(w - 1 - px, py);
        if (sym.y) tryStampPixel(px, h - 1 - py);
        if (sym.x && sym.y) tryStampPixel(w - 1 - px, h - 1 - py);
      }
    }
  };

  for (const [px, py] of stampedPath) {
    let sx = px;
    let sy = py;
    if (brush.scatter > 0) {
      const ang = rng() * Math.PI * 2;
      const rad = rng() * brush.scatter;
      sx = Math.round(px + Math.cos(ang) * rad);
      sy = Math.round(py + Math.sin(ang) * rad);
    }
    stampAt(sx, sy);
  }

  if (editMap.size === 0) {
    return { edits: [], command: null, pixelCount: 0, stampedPath };
  }

  // Group edits by pixel value for compact plotToPatch command
  const byValue = new Map<number, Point[]>();
  const edits: BrushPixelEdit[] = [];
  for (const [idx, value] of editMap) {
    const x = idx % w;
    const y = Math.floor(idx / w);
    edits.push({ x, y, value });
    let arr = byValue.get(value);
    if (!arr) {
      arr = [];
      byValue.set(value, arr);
    }
    arr.push([x, y]);
  }

  const items = [...byValue.entries()].map(([value, pts]) => ({ value, points: pts }));
  const command = plotToPatch(sprite, layerId, frameId, items);

  return {
    edits,
    command,
    pixelCount: edits.length,
    stampedPath,
  };
}
