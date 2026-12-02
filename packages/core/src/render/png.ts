import { unzlibSync, zlibSync } from "fflate";
import type { Image } from "./composite";

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Encode straight-alpha RGBA bytes as an 8-bit RGBA PNG. Pure TS (works in Workers). */
export function encodePng(img: Image): Uint8Array {
  const { width: w, height: h, data } = img;
  const stride = w * 4;
  const raw = new Uint8Array((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    // Filter 1 (Sub) compresses flat pixel art well.
    const o = y * (stride + 1);
    raw[o] = 1;
    for (let x = 0; x < stride; x++) {
      const cur = data[y * stride + x]!;
      const left = x >= 4 ? data[y * stride + x - 4]! : 0;
      raw[o + 1 + x] = (cur - left) & 255;
    }
  }
  const idat = zlibSync(raw, { level: 9 });
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr.set([8, 6, 0, 0, 0], 8);

  const chunks = [chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(SIG.length + chunks.reduce((n, c) => n + c.length, 0));
  out.set(SIG, 0);
  let off = SIG.length;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(body.length + 12);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  dv.setUint32(8 + body.length, crc32(out, 4, 8 + body.length));
  return out;
}

/**
 * Decode a non-interlaced PNG into RGBA: gray, gray+alpha, RGB, RGBA (8/16-bit) and gray/palette
 * at 1/2/4/8 bits (pixel-art sprites are often 4-bit palette PNGs). Interlaced files throw.
 */
export function decodePng(bytes: Uint8Array): Image {
  for (let i = 0; i < 8; i++) if (bytes[i] !== SIG[i]) throw new Error("not a PNG");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 8;
  let w = 0, h = 0, depth = 0, colorType = 0, interlace = 0;
  let plte: Uint8Array | null = null, trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  while (off < bytes.length) {
    const len = dv.getUint32(off);
    const type = String.fromCharCode(...bytes.subarray(off + 4, off + 8));
    const body = bytes.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      w = dv.getUint32(off + 8);
      h = dv.getUint32(off + 12);
      depth = body[8]!;
      colorType = body[9]!;
      interlace = body[12]!;
    } else if (type === "PLTE") plte = body;
    else if (type === "tRNS") trns = body;
    else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    off += len + 12;
  }
  if (interlace !== 0) throw new Error("unsupported PNG (interlaced)");
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[colorType];
  if (!channels) throw new Error(`unsupported PNG color type ${colorType}`);
  if (![1, 2, 4, 8, 16].includes(depth) || (depth < 8 && colorType !== 0 && colorType !== 3) || (depth === 16 && colorType === 3)) throw new Error(`unsupported PNG (depth ${depth}, color type ${colorType})`);

  const total = idat.reduce((n, c) => n + c.length, 0);
  const z = new Uint8Array(total);
  let p = 0;
  for (const c of idat) { z.set(c, p); p += c.length; }
  const raw = unzlibSync(z);

  const bits = channels * depth;
  const bpp = Math.max(1, bits >> 3); // filter distance in bytes
  const stride = Math.ceil((w * bits) / 8);
  const px = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)]!;
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp]! : 0;
      const b = y > 0 ? px[(y - 1) * stride + x]! : 0;
      const c = x >= bpp && y > 0 ? px[(y - 1) * stride + x - bpp]! : 0;
      let v = line[x]!;
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[y * stride + x] = v & 255;
    }
  }

  // Sample k of pixel (x,y) as an 8-bit value (low depths are scaled for gray, kept raw for palette indices).
  const sample = (x: number, y: number, k: number): number => {
    if (depth === 8) return px[y * stride + x * channels + k]!;
    if (depth === 16) return px[y * stride + (x * channels + k) * 2]!;
    const bit = x * depth, v = (px[y * stride + (bit >> 3)]! >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
    return colorType === 3 ? v : Math.round((v * 255) / ((1 << depth) - 1));
  };
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (colorType === 6) for (let k = 0; k < 4; k++) data[o + k] = sample(x, y, k);
      else if (colorType === 2) { data[o] = sample(x, y, 0); data[o + 1] = sample(x, y, 1); data[o + 2] = sample(x, y, 2); data[o + 3] = 255; }
      else if (colorType === 0) { data[o] = data[o + 1] = data[o + 2] = sample(x, y, 0); data[o + 3] = 255; }
      else if (colorType === 4) { data[o] = data[o + 1] = data[o + 2] = sample(x, y, 0); data[o + 3] = sample(x, y, 1); }
      else {
        const idx = sample(x, y, 0);
        data[o] = plte?.[idx * 3] ?? 0;
        data[o + 1] = plte?.[idx * 3 + 1] ?? 0;
        data[o + 2] = plte?.[idx * 3 + 2] ?? 0;
        data[o + 3] = trns && idx < trns.length ? trns[idx]! : 255;
      }
    }
  return { width: w, height: h, data };
}
