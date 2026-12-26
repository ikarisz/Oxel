/**
 * Pure `.oxcel` Custom Brush, Pack & Plugin Manifest Codec.
 * Wire format: magic header `"OXCEL1\n"` + UTF-8 JSON (also accepts raw JSON `{ magic: "OXCEL1", ... }`).
 * 100% data-only — zero code execution, zero DOM/Node/fetch dependencies.
 */
import { strFromU8, strToU8 } from "fflate";
import type { DitherPattern } from "../ops/grid-ops";

export const OXCEL_MAGIC = "OXCEL1";
export const OXCEL_FORMAT_VERSION = 1;
export const OXCEL_MAX_TIP_SIZE = 32;
export const OXCEL_MAX_BRUSHES_PER_PACK = 128;

export type OxcelTipShape = "circle" | "square" | "diamond" | "custom";
export type OxcelShadeMode = "flat" | "lighter" | "darker" | "ramp-up" | "ramp-down" | "dither";
export type OxcelSymmetry = "none" | "x" | "y" | "xy" | "radial4";
export type OxcelKind = "brush" | "brush-pack" | "plugin" | "preset" | "pack";

const TIP_SHAPES = new Set<OxcelTipShape>(["circle", "square", "diamond", "custom"]);
const SHADE_MODES = new Set<OxcelShadeMode>(["flat", "lighter", "darker", "ramp-up", "ramp-down", "dither"]);
const SYMMETRIES = new Set<OxcelSymmetry>(["none", "x", "y", "xy", "radial4"]);
const DITHER_PATTERNS = new Set<string>(["none", "checker", "bayer2", "bayer4", "lines-h", "lines-v"]);
const KINDS = new Set<OxcelKind>(["brush", "brush-pack", "plugin", "preset", "pack"]);

export interface OxcelBrushTip {
  width: number;
  height: number;
  /** Row-major 0/1 values of length `width * height`. */
  bitmap: number[];
}

export interface OxcelBrush {
  id: string;
  name: string;
  author: string;
  version: string;
  description?: string;
  shape: OxcelTipShape;
  tip?: OxcelBrushTip;
  /** Brush diameter in pixels (1..32). */
  size: number;
  /** Step spacing multiplier or px (0.1..32). */
  spacing: number;
  /** Random scatter radius in pixels (0..32). */
  scatter: number;
  /** Jitter factor (0..1). */
  jitter: number;
  ditherPattern: "none" | DitherPattern;
  shadeMode: OxcelShadeMode;
  symmetry: OxcelSymmetry;
  pixelPerfect?: boolean;
  tags: string[];
}

export interface OxcelPluginParam {
  key: string;
  label: string;
  type: "number" | "boolean" | "string" | "select" | "color";
  default: number | boolean | string;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
}

export interface OxcelPluginManifest {
  id: string;
  name: string;
  author: string;
  version: string;
  description: string;
  category?: "filter" | "generator" | "palette" | "outline" | "lighting" | "tile" | "utility";
  handler?: string;
  params?: OxcelPluginParam[];
  tags?: string[];
}

export interface OxcelDocument {
  magic: typeof OXCEL_MAGIC;
  formatVersion: number;
  kind: OxcelKind;
  name: string;
  author?: string;
  version?: string;
  description?: string;
  tags?: string[];
  brush?: OxcelBrush;
  brushes?: OxcelBrush[];
  plugin?: OxcelPluginManifest;
  plugins?: OxcelPluginManifest[];
  preset?: Record<string, unknown>;
}

export class OxcelError extends Error {
  constructor(message: string) {
    super(`oxcel: ${message}`);
    this.name = "OxcelError";
  }
}

function fail(msg: string): never {
  throw new OxcelError(msg);
}

function checkString(v: unknown, label: string, allowEmpty = false): string {
  if (typeof v !== "string" || (!allowEmpty && v.trim().length === 0)) fail(`${label} must be a non-empty string`);
  return v;
}

function checkNumberRange(v: unknown, label: string, min: number, max: number, integer = false): number {
  if (typeof v !== "number" || !Number.isFinite(v)) fail(`${label} must be a finite number`);
  if (integer && !Number.isInteger(v)) fail(`${label} must be an integer`);
  if (v < min || v > max) fail(`${label} must be in ${min}..${max}`);
  return v;
}

function normalizeTip(raw: unknown): OxcelBrushTip {
  if (!raw || typeof raw !== "object") fail("tip must be an object");
  const t = raw as { width?: unknown; height?: unknown; bitmap?: unknown; rows?: unknown };
  const width = checkNumberRange(t.width, "tip.width", 1, OXCEL_MAX_TIP_SIZE, true);
  const height = checkNumberRange(t.height, "tip.height", 1, OXCEL_MAX_TIP_SIZE, true);
  let bitmap: number[];
  if (Array.isArray(t.bitmap)) {
    if (t.bitmap.length !== width * height) fail(`tip.bitmap length ${t.bitmap.length} != ${width * height}`);
    bitmap = t.bitmap.map((v, i) => {
      if (v !== 0 && v !== 1 && typeof v !== "boolean") fail(`tip.bitmap[${i}] must be 0 or 1`);
      return v ? 1 : 0;
    });
  } else if (Array.isArray(t.rows)) {
    if (t.rows.length !== height) fail(`tip.rows length ${t.rows.length} != ${height}`);
    bitmap = [];
    for (let y = 0; y < height; y++) {
      const row = t.rows[y];
      if (typeof row !== "string" || row.length !== width) fail(`tip.rows[${y}] must have length ${width}`);
      for (let x = 0; x < width; x++) bitmap.push(row[x] === "1" || row[x] === "#" ? 1 : 0);
    }
  } else {
    fail("tip must include bitmap array");
  }
  return { width, height, bitmap };
}

export function validateOxcelBrush(raw: unknown): OxcelBrush {
  if (!raw || typeof raw !== "object") fail("brush must be an object");
  const b = raw as Record<string, unknown>;
  const id = checkString(b.id, "brush.id");
  const name = checkString(b.name, "brush.name");
  const author = checkString(b.author ?? "anonymous", "brush.author");
  const version = checkString(b.version ?? "1.0.0", "brush.version");
  const shape = (b.shape ?? (b.tip ? "custom" : "circle")) as OxcelTipShape;
  if (!TIP_SHAPES.has(shape)) fail(`unsupported brush.shape "${String(shape)}"`);
  const tip = b.tip !== undefined ? normalizeTip(b.tip) : undefined;
  if (shape === "custom" && !tip) fail('custom brush requires "tip"');
  const size = checkNumberRange(b.size ?? (tip ? Math.max(tip.width, tip.height) : 1), "brush.size", 1, OXCEL_MAX_TIP_SIZE, true);
  const spacing = checkNumberRange(b.spacing ?? 1, "brush.spacing", 0.1, 32);
  const scatter = checkNumberRange(b.scatter ?? 0, "brush.scatter", 0, 32);
  const jitter = checkNumberRange(b.jitter ?? 0, "brush.jitter", 0, 1);
  const ditherPattern = (b.ditherPattern ?? "none") as OxcelBrush["ditherPattern"];
  if (!DITHER_PATTERNS.has(ditherPattern)) fail(`unsupported brush.ditherPattern "${String(ditherPattern)}"`);
  const shadeMode = (b.shadeMode ?? "flat") as OxcelShadeMode;
  if (!SHADE_MODES.has(shadeMode)) fail(`unsupported brush.shadeMode "${String(shadeMode)}"`);
  const symmetry = (b.symmetry ?? "none") as OxcelSymmetry;
  if (!SYMMETRIES.has(symmetry)) fail(`unsupported brush.symmetry "${String(symmetry)}"`);
  const tagsRaw = b.tags ?? [];
  if (!Array.isArray(tagsRaw) || !tagsRaw.every((t) => typeof t === "string")) fail("brush.tags must be string[]");
  const out: OxcelBrush = {
    id,
    name,
    author,
    version,
    shape,
    size,
    spacing,
    scatter,
    jitter,
    ditherPattern,
    shadeMode,
    symmetry,
    tags: [...tagsRaw],
  };
  if (typeof b.description === "string") out.description = b.description;
  if (tip) out.tip = tip;
  if (typeof b.pixelPerfect === "boolean") out.pixelPerfect = b.pixelPerfect;
  return out;
}

export function validateOxcelPlugin(raw: unknown): OxcelPluginManifest {
  if (!raw || typeof raw !== "object") fail("plugin must be an object");
  const p = raw as Record<string, unknown>;
  const id = checkString(p.id, "plugin.id");
  const name = checkString(p.name, "plugin.name");
  const author = checkString(p.author ?? "anonymous", "plugin.author");
  const version = checkString(p.version ?? "1.0.0", "plugin.version");
  const description = checkString(p.description ?? "", "plugin.description", true);
  const out: OxcelPluginManifest = { id, name, author, version, description };
  if (typeof p.category === "string") out.category = p.category as OxcelPluginManifest["category"];
  if (typeof p.handler === "string") out.handler = p.handler;
  if (Array.isArray(p.params)) out.params = p.params as OxcelPluginParam[];
  if (Array.isArray(p.tags) && p.tags.every((t) => typeof t === "string")) out.tags = [...p.tags];
  return out;
}

export function validateOxcelDocument(raw: unknown): OxcelDocument {
  if (!raw || typeof raw !== "object") fail("document must be an object");
  const d = raw as Record<string, unknown>;
  if (d.magic !== undefined && d.magic !== OXCEL_MAGIC) fail(`unsupported magic "${String(d.magic)}"`);
  const formatVersion = checkNumberRange(d.formatVersion ?? OXCEL_FORMAT_VERSION, "formatVersion", 1, OXCEL_FORMAT_VERSION, true);
  const kind = d.kind as OxcelKind;
  if (!KINDS.has(kind)) fail(`unsupported kind "${String(kind)}"`);
  const name = checkString(d.name, "name");
  const out: OxcelDocument = {
    magic: OXCEL_MAGIC,
    formatVersion,
    kind,
    name,
  };
  if (typeof d.author === "string") out.author = d.author;
  if (typeof d.version === "string") out.version = d.version;
  if (typeof d.description === "string") out.description = d.description;
  if (Array.isArray(d.tags) && d.tags.every((t) => typeof t === "string")) out.tags = [...d.tags];
  if (d.brush !== undefined) out.brush = validateOxcelBrush(d.brush);
  if (d.brushes !== undefined) {
    if (!Array.isArray(d.brushes)) fail("brushes must be an array");
    if (d.brushes.length > OXCEL_MAX_BRUSHES_PER_PACK) fail(`too many brushes (max ${OXCEL_MAX_BRUSHES_PER_PACK})`);
    out.brushes = d.brushes.map(validateOxcelBrush);
  }
  if (d.plugin !== undefined) out.plugin = validateOxcelPlugin(d.plugin);
  if (d.plugins !== undefined) {
    if (!Array.isArray(d.plugins)) fail("plugins must be an array");
    out.plugins = d.plugins.map(validateOxcelPlugin);
  }
  if (d.preset !== undefined) {
    if (!d.preset || typeof d.preset !== "object" || Array.isArray(d.preset)) fail("preset must be an object");
    out.preset = { ...(d.preset as Record<string, unknown>) };
  }
  if (kind === "brush" && !out.brush) fail('kind "brush" requires "brush"');
  if (kind === "brush-pack" && (!out.brushes || out.brushes.length === 0)) fail('kind "brush-pack" requires non-empty "brushes"');
  if (kind === "plugin" && !out.plugin) fail('kind "plugin" requires "plugin"');
  return out;
}

/** Encode an `.oxcel` document as `"OXCEL1\n"` + canonical JSON string. */
export function encodeOxcelString(doc: OxcelDocument): string {
  const valid = validateOxcelDocument(doc);
  return `${OXCEL_MAGIC}\n${JSON.stringify(valid, null, 2)}\n`;
}

/** Encode an `.oxcel` document as UTF-8 bytes. */
export function encodeOxcel(doc: OxcelDocument): Uint8Array {
  return strToU8(encodeOxcelString(doc));
}

/**
 * Decode an `.oxcel` file from UTF-8 bytes or string.
 * Accepts both `"OXCEL1\n{...}"` wire format and raw JSON `{ magic: "OXCEL1", ... }`.
 */
export function decodeOxcel(input: Uint8Array | string): OxcelDocument {
  const text = typeof input === "string" ? input : strFromU8(input);
  const trimmed = text.trimStart();
  let jsonText = trimmed;
  if (trimmed.startsWith(`${OXCEL_MAGIC}\r\n`)) {
    jsonText = trimmed.slice(OXCEL_MAGIC.length + 2);
  } else if (trimmed.startsWith(`${OXCEL_MAGIC}\n`)) {
    jsonText = trimmed.slice(OXCEL_MAGIC.length + 1);
  } else if (!trimmed.startsWith("{")) {
    fail("missing OXCEL1 header or JSON object");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (e) {
    fail(`invalid JSON: ${(e as Error).message}`);
  }
  return validateOxcelDocument(parsed);
}

export function createBrushOxcel(brush: OxcelBrush): OxcelDocument {
  const valid = validateOxcelBrush(brush);
  return {
    magic: OXCEL_MAGIC,
    formatVersion: OXCEL_FORMAT_VERSION,
    kind: "brush",
    name: valid.name,
    author: valid.author,
    version: valid.version,
    ...(valid.description ? { description: valid.description } : {}),
    tags: [...valid.tags],
    brush: valid,
  };
}

export function createBrushPackOxcel(
  meta: { name: string; author?: string; version?: string; description?: string; tags?: string[] },
  brushes: OxcelBrush[],
): OxcelDocument {
  return validateOxcelDocument({
    magic: OXCEL_MAGIC,
    formatVersion: OXCEL_FORMAT_VERSION,
    kind: "brush-pack",
    name: meta.name,
    author: meta.author ?? "anonymous",
    version: meta.version ?? "1.0.0",
    ...(meta.description ? { description: meta.description } : {}),
    tags: meta.tags ?? [],
    brushes,
  });
}

export function createPluginOxcel(plugin: OxcelPluginManifest): OxcelDocument {
  const valid = validateOxcelPlugin(plugin);
  return {
    magic: OXCEL_MAGIC,
    formatVersion: OXCEL_FORMAT_VERSION,
    kind: "plugin",
    name: valid.name,
    author: valid.author,
    version: valid.version,
    description: valid.description,
    ...(valid.tags ? { tags: [...valid.tags] } : {}),
    plugin: valid,
  };
}

export function createPresetOxcel(
  meta: { name: string; author?: string; version?: string; description?: string; tags?: string[] },
  preset: Record<string, unknown>,
): OxcelDocument {
  return validateOxcelDocument({
    magic: OXCEL_MAGIC,
    formatVersion: OXCEL_FORMAT_VERSION,
    kind: "preset",
    name: meta.name,
    author: meta.author ?? "anonymous",
    version: meta.version ?? "1.0.0",
    ...(meta.description ? { description: meta.description } : {}),
    tags: meta.tags ?? [],
    preset,
  });
}

/** Rasterize a brush's tip (circle, square, diamond, or custom bitmap) into a 0/1 mask. */
export function rasterizeBrushTip(
  brush: Pick<OxcelBrush, "shape" | "size" | "tip">,
): { width: number; height: number; mask: Uint8Array } {
  if (brush.shape === "custom" && brush.tip) {
    const { width, height, bitmap } = normalizeTip(brush.tip);
    return { width, height, mask: Uint8Array.from(bitmap) };
  }
  const s = checkNumberRange(brush.size, "size", 1, OXCEL_MAX_TIP_SIZE, true);
  const mask = new Uint8Array(s * s);
  if (brush.shape === "square" || s === 1) {
    mask.fill(1);
    return { width: s, height: s, mask };
  }
  const c = (s - 1) / 2;
  const r = s / 2;
  for (let y = 0; y < s; y++)
    for (let x = 0; x < s; x++) {
      const dx = x - c, dy = y - c;
      if (brush.shape === "diamond") {
        if (Math.abs(dx) + Math.abs(dy) <= r) mask[y * s + x] = 1;
      } else {
        // circle
        if (dx * dx + dy * dy <= r * r) mask[y * s + x] = 1;
      }
    }
  return { width: s, height: s, mask };
}
