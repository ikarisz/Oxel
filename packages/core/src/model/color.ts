import type { Color } from "./types";

export const rgba = (r: number, g: number, b: number, a = 255): Color =>
  (((r & 255) << 24) | ((g & 255) << 16) | ((b & 255) << 8) | (a & 255)) >>> 0;

export const unpack = (c: Color): [number, number, number, number] => [
  (c >>> 24) & 255,
  (c >>> 16) & 255,
  (c >>> 8) & 255,
  c & 255,
];

/** "#rgb", "#rrggbb" or "#rrggbbaa" → packed color. */
export function parseHex(hex: string): Color {
  const h = hex.replace(/^#/, "");
  if (!/^([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(h)) throw new Error(`invalid color "${hex}"`);
  const full = h.length === 3 ? h.replace(/./g, (c) => c + c) : h;
  return parseInt(full.length === 6 ? full + "ff" : full, 16) >>> 0;
}

export const toHex = (c: Color): string => {
  const s = (c >>> 0).toString(16).padStart(8, "0");
  return s.endsWith("ff") ? `#${s.slice(0, 6)}` : `#${s}`;
};
