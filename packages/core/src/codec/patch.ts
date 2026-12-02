import { deflateSync, inflateSync } from "fflate";
import type { ColorMode } from "../model/types";
import { allocPixels, type PixelArray } from "../model/pixels";

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_LOOKUP = new Uint8Array(128);
for (let i = 0; i < B64.length; i++) B64_LOOKUP[B64.charCodeAt(i)] = i;

export function toBase64(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += B64[n >> 18]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    out += B64[n >> 18]! + B64[(n >> 12) & 63]! + "==";
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += B64[n >> 18]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + "=";
  }
  return out;
}

export function fromBase64(s: string): Uint8Array {
  const clean = s.replace(/=+$/, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const n =
      (B64_LOOKUP[clean.charCodeAt(i)]! << 18) |
      (B64_LOOKUP[clean.charCodeAt(i + 1)]! << 12) |
      ((B64_LOOKUP[clean.charCodeAt(i + 2)] ?? 0) << 6) |
      (B64_LOOKUP[clean.charCodeAt(i + 3)] ?? 0);
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

const asBytes = (a: PixelArray): Uint8Array => {
  if (a instanceof Uint8Array) return a;
  // Always little-endian on the wire, independent of host.
  const out = new Uint8Array(a.length * 4);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < a.length; i++) dv.setUint32(i * 4, a[i]!, true);
  return out;
};

/** Pixels → base64(deflate(bytes)). */
export function encodePixels(pixels: PixelArray): string {
  return toBase64(deflateSync(asBytes(pixels), { level: 6 }));
}

export function decodePixels(data: string, mode: ColorMode, length: number): PixelArray {
  const bytes = inflateSync(fromBase64(data));
  const out = allocPixels(mode, length);
  if (mode === "indexed") {
    if (bytes.length !== length) throw new Error(`patch size mismatch: ${bytes.length} != ${length}`);
    out.set(bytes);
  } else {
    if (bytes.length !== length * 4) throw new Error(`patch size mismatch: ${bytes.length} != ${length * 4}`);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < length; i++) out[i] = dv.getUint32(i * 4, true);
  }
  return out;
}

/** 1 = write, 0 = skip. Packed 1 bit per pixel. */
export function encodeMask(mask: ArrayLike<number>): string {
  const bits = new Uint8Array(Math.ceil(mask.length / 8));
  for (let i = 0; i < mask.length; i++) if (mask[i]) bits[i >> 3]! |= 1 << (i & 7);
  return toBase64(deflateSync(bits));
}

export function decodeMask(data: string, length: number): Uint8Array {
  const bits = inflateSync(fromBase64(data));
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (bits[i >> 3]! >> (i & 7)) & 1;
  return out;
}
