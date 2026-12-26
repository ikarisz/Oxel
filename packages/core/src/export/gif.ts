import { PaletteMatcher, extractPalette } from "../color/palette-tools";
import { rgba } from "../model/color";
import type { Image } from "../render/composite";

/**
 * Animated GIF encoder (GIF89a, global palette, index 0 = transparent, infinite loop).
 * Colors beyond 255 are reduced with k-means. Alpha < 128 is transparent.
 */
export function encodeGif(frames: { image: Image; delayMs: number }[], opts: { scale?: number; loop?: boolean } = {}): Uint8Array {
  if (!frames.length) throw new Error("no frames");
  const { width: w, height: h } = frames[0]!.image;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) throw new Error("invalid frame size");
  for (let fi = 1; fi < frames.length; fi++) {
    const img = frames[fi]!.image;
    if (img.width !== w || img.height !== h) throw new Error(`frame ${fi} size ${img.width}x${img.height} does not match ${w}x${h}`);
  }
  const k = opts.scale ?? 1;
  if (!Number.isInteger(k) || k < 1) throw new Error("scale must be a positive integer");
  const colors = new Map<number, number>();
  for (const f of frames)
    for (let i = 0; i < w * h; i++) {
      const o = i * 4;
      if (f.image.data[o + 3]! < 128) continue;
      const c = rgba(f.image.data[o]!, f.image.data[o + 1]!, f.image.data[o + 2]!);
      if (!colors.has(c) && colors.size <= 255) colors.set(c, colors.size + 1);
    }
  let palette: number[];
  let lookup: (r: number, g: number, b: number) => number;
  if (colors.size <= 255) {
    palette = [0, ...colors.keys()];
    lookup = (r, g, b) => colors.get(rgba(r, g, b))!;
  } else {
    const big = { width: w, height: h * frames.length, data: new Uint8ClampedArray(w * h * 4 * frames.length) };
    frames.forEach((f, n) => big.data.set(f.image.data, n * w * h * 4));
    palette = [0, ...extractPalette(big, 255)];
    const m = new PaletteMatcher(palette);
    lookup = (r, g, b) => m.nearest(r, g, b);
  }
  const W = w * k, H = h * k;
  const bits = Math.max(2, Math.ceil(Math.log2(palette.length)));
  const tableSize = 1 << bits;

  const out: number[] = [];
  const u16 = (v: number) => out.push(v & 255, (v >> 8) & 255);
  out.push(...[..."GIF89a"].map((c) => c.charCodeAt(0)));
  u16(W); u16(H);
  out.push(0x80 | ((bits - 1) << 4) | (bits - 1), 0, 0);
  for (let i = 0; i < tableSize; i++) {
    const c = palette[i] ?? 0;
    out.push((c >>> 24) & 255, (c >>> 16) & 255, (c >>> 8) & 255);
  }
  if (opts.loop !== false) out.push(0x21, 0xff, 11, ...[..."NETSCAPE2.0"].map((c) => c.charCodeAt(0)), 3, 1, 0, 0, 0);

  for (const f of frames) {
    const delay = Math.max(2, Math.round(f.delayMs / 10));
    out.push(0x21, 0xf9, 4, 0x09 /* dispose: restore bg, transparent */, delay & 255, delay >> 8, 0, 0);
    out.push(0x2c); u16(0); u16(0); u16(W); u16(H); out.push(0);
    const idx = new Uint8Array(W * H);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const o = (Math.floor(y / k) * w + Math.floor(x / k)) * 4;
        idx[y * W + x] = f.image.data[o + 3]! < 128 ? 0 : lookup(f.image.data[o]!, f.image.data[o + 1]!, f.image.data[o + 2]!);
      }
    out.push(bits);
    const data = lzw(idx, bits);
    for (let i = 0; i < data.length; i += 255) {
      const n = Math.min(255, data.length - i);
      out.push(n, ...data.subarray(i, i + n));
    }
    out.push(0);
  }
  out.push(0x3b);
  return new Uint8Array(out);
}

function lzw(indices: Uint8Array, minBits: number): Uint8Array {
  if (indices.length === 0) throw new Error("empty gif pixel buffer");
  const clear = 1 << minBits, eoi = clear + 1;
  const bytes: number[] = [];
  let cur = 0, curBits = 0;
  let size = minBits + 1;
  const emit = (code: number) => {
    cur |= code << curBits;
    curBits += size;
    while (curBits >= 8) { bytes.push(cur & 255); cur >>>= 8; curBits -= 8; }
  };
  let dict = new Map<string, number>();
  let next = eoi + 1;
  emit(clear);
  let prefix = String(indices[0]);
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i]!;
    const key = `${prefix},${k}`;
    if (dict.has(key)) { prefix = key; continue; }
    emit(prefix.includes(",") ? dict.get(prefix)! : Number(prefix));
    if (next < 4096) {
      dict.set(key, next++);
      if (next > 1 << size && size < 12) size++;
    } else {
      emit(clear);
      dict = new Map();
      next = eoi + 1;
      size = minBits + 1;
    }
    prefix = String(k);
  }
  emit(prefix.includes(",") ? dict.get(prefix)! : Number(prefix));
  emit(eoi);
  if (curBits > 0) bytes.push(cur & 255);
  return new Uint8Array(bytes);
}
