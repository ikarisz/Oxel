import { parseHex, toHex } from "../model/color";
import { allocPixels, type PixelArray } from "../model/pixels";
import type { ColorMode } from "../model/types";

/**
 * Char-grid: the main way the AI reads and writes pixels (docs/AI-TOOLS.md §1).
 * Legend maps a char → palette index (indexed) or "#rrggbb[aa]" (rgba). null = transparent.
 * "." is transparent unless mapped; "_" means "leave this pixel unchanged" (masked out).
 */
export type Legend = Record<string, number | string | null>;

export interface CharGrid {
  legend: Legend;
  rows: string[];
}

export const MAX_GRID = 64;
const AUTO_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#$%&*+=?@^~<>!;:";

export class CharGridError extends Error {}

export function decodeCharGrid(
  grid: CharGrid,
  mode: ColorMode,
  paletteSize: number,
): { w: number; h: number; values: PixelArray; mask: Uint8Array } {
  const { rows, legend } = grid;
  const h = rows.length;
  if (h === 0) throw new CharGridError("rows is empty");
  const chars = rows.map((r) => [...r]);
  const w = chars[0]!.length;
  if (w === 0) throw new CharGridError("rows[0] is empty");
  if (w > MAX_GRID || h > MAX_GRID) throw new CharGridError(`grid is ${w}x${h}; max ${MAX_GRID}x${MAX_GRID} per call — split into regions`);
  const resolved = new Map<string, number>();
  for (const [ch, v] of Object.entries(legend)) {
    if ([...ch].length !== 1) throw new CharGridError(`legend key "${ch}" must be one character`);
    if (ch === "_") throw new CharGridError(`"_" is reserved for "leave unchanged"`);
    resolved.set(ch, resolveValue(ch, v, mode, paletteSize));
  }
  const values = allocPixels(mode, w * h);
  const mask = new Uint8Array(w * h);
  chars.forEach((row, y) => {
    if (row.length !== w) throw new CharGridError(`row ${y} has ${row.length} chars; expected ${w}`);
    row.forEach((ch, x) => {
      if (ch === "_") return;
      const v = resolved.get(ch) ?? (ch === "." ? 0 : undefined);
      if (v === undefined) throw new CharGridError(`char "${ch}" at row ${y} col ${x} is not in the legend`);
      values[y * w + x] = v;
      mask[y * w + x] = 1;
    });
  });
  return { w, h, values, mask };
}

function resolveValue(ch: string, v: number | string | null, mode: ColorMode, paletteSize: number): number {
  if (v === null) return 0;
  if (mode === "indexed") {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v >= paletteSize)
      throw new CharGridError(`legend "${ch}": expected a palette index 0..${paletteSize - 1}`);
    return v;
  }
  if (typeof v !== "string") throw new CharGridError(`legend "${ch}": expected "#rrggbb" in rgba mode`);
  try {
    return parseHex(v);
  } catch {
    throw new CharGridError(`legend "${ch}": invalid color "${v}"`);
  }
}

/** Encode values as a char-grid with an auto-generated legend ("." = transparent). */
export function encodeCharGrid(values: ArrayLike<number>, w: number, h: number, mode: ColorMode): CharGrid {
  const legend: Legend = {};
  const charOf = new Map<number, string>([[0, "."]]);
  const rows: string[] = [];
  for (let y = 0; y < h; y++) {
    let row = "";
    for (let x = 0; x < w; x++) {
      const v = values[y * w + x]!;
      let ch = charOf.get(v);
      if (ch === undefined) {
        ch = AUTO_CHARS[charOf.size - 1];
        if (!ch) throw new CharGridError(`region has more than ${AUTO_CHARS.length} colors; read a smaller region`);
        charOf.set(v, ch);
        legend[ch] = mode === "indexed" ? v : toHex(v);
      }
      row += ch;
    }
    rows.push(row);
  }
  return { legend, rows };
}
