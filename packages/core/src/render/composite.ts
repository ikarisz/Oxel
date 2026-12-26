import { resolveCel } from "../model/pixels";
import { LIMITS, celKey, type BlendMode, type Sprite } from "../model/types";

export interface CompositeOptions {
  /** Only these layer ids (and their group ancestors) are drawn. */
  layers?: string[];
  /** Include reference layers and layers with exportable=false. Default true. */
  includeNonExportable?: boolean;
  /** Ignore the visible flag (useful for rendering a single layer). */
  ignoreHidden?: boolean;
  onion?: { prev: number; next: number; opacity?: number };
}

/** RGBA bytes, straight (non-premultiplied) alpha. */
export interface Image {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** Float premultiplied RGBA working buffer. */
type Buf = Float32Array;

export function composite(sprite: Sprite, frameId: string, opts: CompositeOptions = {}): Image {
  const { width: w, height: h } = sprite;
  const out = new Float32Array(w * h * 4);
  const fi = sprite.frames.findIndex((f) => f.id === frameId);
  if (fi < 0) throw new Error(`frame ${frameId} not found`);

  if (opts.onion) {
    const alpha = opts.onion.opacity ?? 0.3;
    const tint = (offset: number, rgb: [number, number, number]) => {
      const f = sprite.frames[fi + offset];
      if (!f) return;
      const buf = renderGroup(sprite, f.id, undefined, opts);
      for (let i = 0; i < w * h; i++) {
        const a = buf[i * 4 + 3]! * alpha;
        if (a === 0) continue;
        blendPixel(out, i, rgb[0] / 255 * a, rgb[1] / 255 * a, rgb[2] / 255 * a, a, "normal");
      }
    };
    for (let k = opts.onion.prev; k >= 1; k--) tint(-k, [255, 80, 80]);
    for (let k = opts.onion.next; k >= 1; k--) tint(k, [80, 140, 255]);
  }

  const main = renderGroup(sprite, frameId, undefined, opts);
  if (!opts.onion) return { width: w, height: h, data: toBytes(main) };
  for (let i = 0; i < w * h; i++) {
    const a = main[i * 4 + 3]!;
    if (a > 0) blendPixel(out, i, main[i * 4]!, main[i * 4 + 1]!, main[i * 4 + 2]!, a, "normal");
  }
  return { width: w, height: h, data: toBytes(out) };
}

function renderGroup(sprite: Sprite, frameId: string, parentId: string | undefined, opts: CompositeOptions): Buf {
  const { width: w, height: h } = sprite;
  const buf = new Float32Array(w * h * 4);
  const allowed = opts.layers ? withAncestors(sprite, opts.layers) : null;
  const lut = sprite.colorMode === "indexed" ? paletteLut(sprite.palette.colors) : null;

  const layers = sprite.layers.filter(
    (l) =>
      l.parentId === parentId &&
      (!allowed || allowed.has(l.id)) &&
      (opts.ignoreHidden || l.visible) &&
      !(opts.includeNonExportable === false && (!l.exportable || l.kind === "reference")),
  );

  // Alpha of the most recent non-clipping layer; only tracked when a clipping layer follows it.
  let clip: Float32Array | null = null;

  layers.forEach((layer, li) => {
    const recordClip = !layer.clipToBelow && layers[li + 1]?.clipToBelow === true;
    if (!layer.clipToBelow) clip = recordClip ? new Float32Array(w * h) : null;
    const clipNow = layer.clipToBelow ? clip : null;
    if (layer.clipToBelow && !clipNow) return; // clipping layer with nothing below → invisible
    const target = recordClip ? clip : null;

    if (layer.kind === "group") {
      const src = renderGroup(sprite, frameId, layer.id, opts);
      for (let i = 0; i < w * h; i++) {
        const sa = src[i * 4 + 3]!;
        if (sa <= 0) continue;
        if (target) target[i] = sa * layer.opacity;
        if (clipNow) {
          const cm = clipNow[i]!;
          if (cm <= 0 || layer.opacity <= 0) continue;
          blendPixelAtop(
            buf,
            i,
            src[i * 4]! * layer.opacity,
            src[i * 4 + 1]! * layer.opacity,
            src[i * 4 + 2]! * layer.opacity,
            sa * layer.opacity,
            cm,
            layer.blend,
          );
          continue;
        }
        const k = layer.opacity;
        if (k <= 0) continue;
        blendPixel(buf, i, src[i * 4]! * k, src[i * 4 + 1]! * k, src[i * 4 + 2]! * k, sa * k, layer.blend);
      }
      return;
    }

    const cel = resolveCel(sprite, celKey(layer.id, frameId));
    if (!cel) return;
    const T = LIMITS.tileSize;
    const tilesX = Math.ceil(w / T);
    const fastNormal = layer.blend === "normal" && !clipNow;
    for (const [key, tile] of cel.tiles) {
      const ox = (key % tilesX) * T, oy = Math.floor(key / tilesX) * T;
      const tw = Math.min(T, w - ox), th = Math.min(T, h - oy);
      for (let ty = 0; ty < th; ty++) {
        let i = (oy + ty) * w + ox;
        let ti = ty * T;
        for (let tx = 0; tx < tw; tx++, i++, ti++) {
          const v = tile[ti]!;
          if (v === 0) continue;
          let r: number, g: number, b: number, a: number;
          if (lut) {
            const o = v * 4;
            r = lut[o]!; g = lut[o + 1]!; b = lut[o + 2]!; a = lut[o + 3]!;
          } else {
            a = (v & 255) / 255;
            r = ((v >>> 24) & 255) / 255 * a; g = ((v >>> 16) & 255) / 255 * a; b = ((v >>> 8) & 255) / 255 * a;
          }
          if (a === 0) continue;
          if (target) target[i] = a * layer.opacity;
          if (clipNow) {
            const cm = clipNow[i]!;
            if (cm <= 0 || layer.opacity <= 0) continue;
            blendPixelAtop(buf, i, r * layer.opacity, g * layer.opacity, b * layer.opacity, a * layer.opacity, cm, layer.blend);
            continue;
          }
          const k = layer.opacity;
          if (k <= 0) continue;
          if (fastNormal) {
            const sa = a * k, inv = 1 - sa, o = i * 4;
            buf[o] = r * k + buf[o]! * inv;
            buf[o + 1] = g * k + buf[o + 1]! * inv;
            buf[o + 2] = b * k + buf[o + 2]! * inv;
            buf[o + 3] = sa + buf[o + 3]! * inv;
          } else blendPixel(buf, i, r * k, g * k, b * k, a * k, layer.blend);
        }
      }
    }
  });
  return buf;
}

/** Premultiplied float RGBA per palette index (256 entries). */
function paletteLut(colors: number[]): Float32Array {
  const lut = new Float32Array(256 * 4);
  colors.forEach((c, i) => {
    if (i === 0) return;
    const a = (c & 255) / 255;
    lut[i * 4] = ((c >>> 24) & 255) / 255 * a;
    lut[i * 4 + 1] = ((c >>> 16) & 255) / 255 * a;
    lut[i * 4 + 2] = ((c >>> 8) & 255) / 255 * a;
    lut[i * 4 + 3] = a;
  });
  return lut;
}

/** Composite premultiplied source (r,g,b,a) onto dst[i] with a W3C separable blend mode. */
function blendPixel(dst: Buf, i: number, sr: number, sg: number, sb: number, sa: number, mode: BlendMode) {
  const o = i * 4;
  const da = dst[o + 3]!;
  if (mode === "normal" || da === 0) {
    dst[o] = sr + dst[o]! * (1 - sa);
    dst[o + 1] = sg + dst[o + 1]! * (1 - sa);
    dst[o + 2] = sb + dst[o + 2]! * (1 - sa);
    dst[o + 3] = sa + da * (1 - sa);
    return;
  }
  for (let c = 0; c < 3; c++) {
    const sp = c === 0 ? sr : c === 1 ? sg : sb;
    const cs = sp / sa;              // straight source
    const cb = dst[o + c]! / da;     // straight backdrop
    const mixed = (1 - da) * cs + da * blendFn(mode, cb, cs);
    dst[o + c] = sa * mixed + dst[o + c]! * (1 - sa);
  }
  dst[o + 3] = sa + da * (1 - sa);
}

/**
 * Composite premultiplied source (sr,sg,sb,sa) clipped to a base layer mask `clipAlpha`
 * using true source-atop alpha semantics: destination alpha is preserved (never inflated).
 */
function blendPixelAtop(
  dst: Buf,
  i: number,
  sr: number,
  sg: number,
  sb: number,
  sa: number,
  clipAlpha: number,
  mode: BlendMode,
) {
  const o = i * 4;
  const da = dst[o + 3]!;
  if (da <= 0 || sa <= 0 || clipAlpha <= 0) return;
  const eff = Math.min(1, sa * Math.min(1, clipAlpha / da));
  if (mode === "normal") {
    const inv = 1 - eff;
    const csScale = (eff * da) / sa;
    dst[o] = sr * csScale + dst[o]! * inv;
    dst[o + 1] = sg * csScale + dst[o + 1]! * inv;
    dst[o + 2] = sb * csScale + dst[o + 2]! * inv;
    // dst[o + 3] stays da (source-atop preserves backdrop alpha).
    return;
  }
  for (let c = 0; c < 3; c++) {
    const sp = c === 0 ? sr : c === 1 ? sg : sb;
    const cs = sp / sa;
    const cb = dst[o + c]! / da;
    const mixed = blendFn(mode, cb, cs);
    dst[o + c] = (eff * mixed + (1 - eff) * cb) * da;
  }
}

function blendFn(mode: BlendMode, b: number, s: number): number {
  switch (mode) {
    case "multiply": return b * s;
    case "screen": return b + s - b * s;
    case "add": return Math.min(1, b + s);
    case "overlay": return b <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s);
    default: return s;
  }
}

function toBytes(buf: Buf): Uint8ClampedArray {
  const out = new Uint8ClampedArray(buf.length);
  for (let i = 0; i < buf.length; i += 4) {
    const a = buf[i + 3]!;
    if (a <= 0) continue;
    out[i] = Math.round((buf[i]! / a) * 255);
    out[i + 1] = Math.round((buf[i + 1]! / a) * 255);
    out[i + 2] = Math.round((buf[i + 2]! / a) * 255);
    out[i + 3] = Math.round(a * 255);
  }
  return out;
}

function withAncestors(sprite: Sprite, selected: string[]): Set<string> {
  const ids = [...selected];
  const set = new Set<string>();
  for (let id of selected) {
    for (let i = 0; i < 64 && id; i++) {
      set.add(id);
      id = sprite.layers.find((l) => l.id === id)?.parentId ?? "";
    }
  }
  // A selected group includes all of its descendants.
  let grew = true;
  while (grew) {
    grew = false;
    for (const l of sprite.layers)
      if (l.parentId && set.has(l.parentId) && !set.has(l.id) && ids.includes(l.parentId)) {
        set.add(l.id);
        ids.push(l.id);
        grew = true;
      }
  }
  return set;
}
