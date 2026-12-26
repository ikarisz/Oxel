import type {
  BrushDefinition,
  BrushDitherPattern,
  BrushMode,
  BrushShadeDirection,
  BrushTipKind,
  CustomTipBitmap,
  OxcelKind,
  OxcelPackage,
  OxcelPalettePreset,
  OxcelParamDef,
  OxcelPluginManifest,
} from "./types";

export const OXCEL_MAGIC = "OXCEL1";
export const OXCEL_MAX_BYTES = 2 * 1024 * 1024;
export const OXCEL_MAX_BRUSHES = 64;
export const OXCEL_MAX_PLUGINS = 16;
export const OXCEL_MAX_TIP_SIZE = 32;

const TIP_KINDS = new Set<BrushTipKind>(["pixel-perfect", "round", "square", "calligraphy", "texture", "custom"]);
const BRUSH_MODES = new Set<BrushMode>(["normal", "dither", "shade", "replace", "outline-aware"]);
const DITHER_PATTERNS = new Set<BrushDitherPattern>(["bayer2", "bayer4", "checker", "sparse"]);
const SHADE_DIRS = new Set<BrushShadeDirection>(["lighten", "darken"]);
const OXCEL_KINDS = new Set<OxcelKind>(["brush", "brush-pack", "plugin", "preset"]);
const PLUGIN_KINDS = new Set<OxcelPluginManifest["kind"]>(["filter", "generator", "palette", "brush-pack", "panel"]);

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : fallback;
  return Math.max(min, Math.min(max, n));
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  return Math.round(clampNum(v, min, max, fallback));
}

function safeStr(v: unknown, fallback: string, maxLen = 128): string {
  if (typeof v !== "string") return fallback;
  const trimmed = v.trim();
  return trimmed.length ? trimmed.slice(0, maxLen) : fallback;
}

function safeId(v: unknown, fallback: string): string {
  const raw = safeStr(v, fallback, 64).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return raw || fallback;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Recursively strip prototype-pollution keys from decoded JSON. */
function stripUnsafeKeys(val: unknown): unknown {
  if (Array.isArray(val)) return val.map(stripUnsafeKeys);
  if (!isRecord(val)) return val;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    out[k] = stripUnsafeKeys(v);
  }
  return out;
}

export function validateCustomTip(raw: unknown): CustomTipBitmap | undefined {
  if (!isRecord(raw)) return undefined;
  const width = clampInt(raw.width, 1, OXCEL_MAX_TIP_SIZE, 0);
  const height = clampInt(raw.height, 1, OXCEL_MAX_TIP_SIZE, 0);
  if (width < 1 || height < 1) return undefined;

  let pixels: number[] = [];
  const rawArr = Array.isArray(raw.pixels) ? raw.pixels : Array.isArray(raw.bitmap) ? raw.bitmap : null;
  if (rawArr) {
    if (rawArr.length > OXCEL_MAX_TIP_SIZE * OXCEL_MAX_TIP_SIZE) {
      throw new Error("Invalid .oxcel custom tip: pixel array exceeds 32x32 limit");
    }
    pixels = new Array<number>(width * height);
    for (let i = 0; i < width * height; i++) {
      pixels[i] = rawArr[i] ? 1 : 0;
    }
  } else if (Array.isArray(raw.rows)) {
    // Interop with string-row bitmaps e.g. ["..#..", ".###.", "#####"]
    pixels = new Array<number>(width * height).fill(0);
    for (let y = 0; y < height; y++) {
      const row = typeof raw.rows[y] === "string" ? (raw.rows[y] as string) : "";
      for (let x = 0; x < width; x++) {
        const ch = row[x];
        pixels[y * width + x] = ch && ch !== "." && ch !== "0" && ch !== " " ? 1 : 0;
      }
    }
  } else {
    return undefined;
  }

  return { width, height, pixels };
}

export function normalizeBrush(raw: unknown, idx = 0): BrushDefinition {
  if (!isRecord(raw)) throw new Error(`Invalid brush entry at index ${idx}`);
  // Interop with @oxel/core OxcelBrush (`shape`, `tip`, `shadeMode`, string `symmetry`)
  const rawShape = typeof raw.shape === "string" ? raw.shape : undefined;
  const tipKindRaw =
    typeof raw.tipKind === "string"
      ? raw.tipKind
      : rawShape === "circle"
        ? "round"
        : rawShape === "square" || rawShape === "custom"
          ? rawShape
          : rawShape === "diamond"
            ? "custom"
            : typeof raw.tip === "string"
              ? raw.tip
              : "round";
  const tipKind: BrushTipKind = TIP_KINDS.has(tipKindRaw as BrushTipKind) ? (tipKindRaw as BrushTipKind) : "round";

  const rawShadeMode = typeof raw.shadeMode === "string" ? raw.shadeMode : undefined;
  const modeRaw =
    typeof raw.mode === "string"
      ? raw.mode
      : rawShadeMode === "dither"
        ? "dither"
        : rawShadeMode === "lighter" || rawShadeMode === "darker" || rawShadeMode === "ramp-up" || rawShadeMode === "ramp-down"
          ? "shade"
          : typeof raw.ditherPattern === "string" && raw.ditherPattern !== "none" && rawShadeMode === "flat"
            ? "dither"
            : "normal";
  const mode: BrushMode = BRUSH_MODES.has(modeRaw as BrushMode) ? (modeRaw as BrushMode) : "normal";

  const ditherRaw = typeof raw.ditherPattern === "string" ? raw.ditherPattern : typeof raw.dither === "string" ? raw.dither : "bayer4";
  const ditherPattern: BrushDitherPattern = DITHER_PATTERNS.has(ditherRaw as BrushDitherPattern)
    ? (ditherRaw as BrushDitherPattern)
    : "bayer4";
  const shadeDirRaw =
    typeof raw.shadeDirection === "string"
      ? raw.shadeDirection
      : rawShadeMode === "lighter" || rawShadeMode === "ramp-up"
        ? "lighten"
        : "darken";
  const shadeDirection: BrushShadeDirection = SHADE_DIRS.has(shadeDirRaw as BrushShadeDirection)
    ? (shadeDirRaw as BrushShadeDirection)
    : "darken";

  const customTip = validateCustomTip(raw.customTip ?? (isRecord(raw.tip) ? raw.tip : undefined) ?? raw.bitmap);
  const symRaw = isRecord(raw.symmetry)
    ? { x: Boolean(raw.symmetry.x), y: Boolean(raw.symmetry.y) }
    : typeof raw.symmetry === "string"
      ? {
          x: raw.symmetry === "x" || raw.symmetry === "xy" || raw.symmetry === "radial4",
          y: raw.symmetry === "y" || raw.symmetry === "xy" || raw.symmetry === "radial4",
        }
      : { x: false, y: false };
  const tags = Array.isArray(raw.tags)
    ? raw.tags.filter((t): t is string => typeof t === "string").map((t) => t.trim().slice(0, 32)).filter(Boolean).slice(0, 12)
    : [];

  const brush: BrushDefinition = {
    id: safeId(raw.id, `brush-${idx + 1}`),
    name: safeStr(raw.name, `Brush ${idx + 1}`, 64),
    author: safeStr(raw.author, "Artist", 64),
    version: safeStr(raw.version, "1.0.0", 24),
    tags,
    builtin: false,
    tipKind: customTip && tipKind === "custom" ? "custom" : tipKind === "custom" && !customTip ? "round" : tipKind,
    size: clampInt(raw.size, 1, OXCEL_MAX_TIP_SIZE, customTip ? Math.max(customTip.width, customTip.height) : 1),
    spacing: clampInt(raw.spacing, 1, OXCEL_MAX_TIP_SIZE, 1),
    scatter: clampInt(raw.scatter, 0, 16, 0),
    jitter: clampNum(raw.jitter, 0, 1, 0),
    opacity: clampNum(raw.opacity, 0.05, 1, 1),
    mode,
    ditherPattern,
    ditherDensity: clampNum(raw.ditherDensity, 0.05, 1, 0.5),
    shadeDirection,
    shadeSteps: clampInt(raw.shadeSteps, 1, 3, 1),
    outlineAwareProtectDark: typeof raw.outlineAwareProtectDark === "boolean" ? raw.outlineAwareProtectDark : true,
    symmetry: { x: Boolean(symRaw.x), y: Boolean(symRaw.y) },
    pixelPerfect: typeof raw.pixelPerfect === "boolean" ? raw.pixelPerfect : tipKind === "pixel-perfect",
  };

  if (typeof raw.description === "string" && raw.description.trim()) {
    brush.description = raw.description.trim().slice(0, 240);
  }
  if (customTip) {
    brush.customTip = customTip;
  }
  if (typeof raw.replaceTarget === "number" && Number.isInteger(raw.replaceTarget) && raw.replaceTarget >= 0) {
    brush.replaceTarget = raw.replaceTarget;
  }
  if (typeof raw.calligraphyAngle === "number" && Number.isFinite(raw.calligraphyAngle)) {
    brush.calligraphyAngle = clampInt(raw.calligraphyAngle, -90, 90, 45);
  }
  return brush;
}

function normalizeParamDef(raw: unknown, idx: number): OxcelParamDef {
  if (!isRecord(raw)) throw new Error(`Invalid plugin param at index ${idx}`);
  const typeRaw = typeof raw.type === "string" ? raw.type : "number";
  const type: OxcelParamDef["type"] =
    typeRaw === "number" || typeRaw === "boolean" || typeRaw === "select" || typeRaw === "color" || typeRaw === "string"
      ? typeRaw
      : "string";
  const key = safeId(raw.key, `param_${idx + 1}`).replace(/-/g, "_");
  const label = safeStr(raw.label, key, 64);

  let defVal: number | boolean | string;
  if (type === "number") defVal = clampNum(raw.default, -10000, 10000, 0);
  else if (type === "boolean") defVal = Boolean(raw.default);
  else if (type === "color") defVal = safeStr(raw.default, "#f2662e", 16);
  else defVal = safeStr(raw.default, "", 128);

  const out: OxcelParamDef = { key, label, type, default: defVal };
  if (typeof raw.min === "number" && Number.isFinite(raw.min)) out.min = raw.min;
  if (typeof raw.max === "number" && Number.isFinite(raw.max)) out.max = raw.max;
  if (typeof raw.step === "number" && Number.isFinite(raw.step) && raw.step > 0) out.step = raw.step;
  if (Array.isArray(raw.options)) {
    out.options = raw.options
      .filter((o): o is Record<string, unknown> => isRecord(o))
      .map((o) => ({ value: safeStr(o.value, "", 64), label: safeStr(o.label, safeStr(o.value, "", 64), 64) }))
      .filter((o) => o.value.length > 0)
      .slice(0, 32);
  }
  if (typeof raw.description === "string" && raw.description.trim()) {
    out.description = raw.description.trim().slice(0, 180);
  }
  return out;
}

export function normalizePluginManifest(raw: unknown, idx = 0): OxcelPluginManifest {
  if (!isRecord(raw)) throw new Error(`Invalid plugin manifest at index ${idx}`);
  const kindRaw = typeof raw.kind === "string" ? raw.kind : "filter";
  const kind: OxcelPluginManifest["kind"] = PLUGIN_KINDS.has(kindRaw as OxcelPluginManifest["kind"])
    ? (kindRaw as OxcelPluginManifest["kind"])
    : "filter";
  const source = typeof raw.source === "string" ? raw.source : "";
  if (!source.trim()) throw new Error(`Plugin "${safeStr(raw.name, `#${idx + 1}`)}" is missing source code`);
  if (source.length > 65536) throw new Error(`Plugin source exceeds 64 KB limit`);

  const params = Array.isArray(raw.params)
    ? raw.params.slice(0, 24).map((p, i) => normalizeParamDef(p, i))
    : [];

  return {
    id: safeId(raw.id, `plugin-${idx + 1}`),
    name: safeStr(raw.name, `Plugin ${idx + 1}`, 64),
    version: safeStr(raw.version, "1.0.0", 24),
    author: safeStr(raw.author, "Community", 64),
    description: safeStr(raw.description, "User-authored Oxel plugin", 280),
    kind,
    params,
    source,
  };
}

function normalizePalette(raw: unknown): OxcelPalettePreset | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.colors)) return undefined;
  const colors = raw.colors
    .filter((c): c is string => typeof c === "string" && /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(c.trim()))
    .map((c) => c.trim())
    .slice(0, 256);
  if (!colors.length) return undefined;
  const out: OxcelPalettePreset = { name: safeStr(raw.name, "Imported Palette", 64), colors };
  if (Array.isArray(raw.ramps)) {
    out.ramps = raw.ramps
      .filter((r): r is Record<string, unknown> => isRecord(r) && Array.isArray(r.indices))
      .map((r, i) => ({
        name: safeStr(r.name, `Ramp ${i + 1}`, 48),
        indices: (r.indices as unknown[])
          .filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n < 256)
          .slice(0, 32),
      }))
      .filter((r) => r.indices.length > 0)
      .slice(0, 32);
  }
  return out;
}

/** True if the decoded .oxcel package contains executable plugin source code. */
export function oxcelContainsCode(pkg: OxcelPackage): boolean {
  return Boolean(pkg.plugins && pkg.plugins.length > 0);
}

/** Encode an .oxcel package to UTF-8 text with the "OXCEL1\n" magic header. */
export function encodeOxcelString(pkg: OxcelPackage): string {
  const clean = validateOxcelPackage(pkg);
  return `${OXCEL_MAGIC}\n${JSON.stringify(clean, null, 2)}\n`;
}

/** Encode an .oxcel package to binary UTF-8 bytes ("OXCEL1\n" + canonical JSON). */
export function encodeOxcel(pkg: OxcelPackage): Uint8Array {
  return new TextEncoder().encode(encodeOxcelString(pkg));
}

/**
 * Safely decode an .oxcel file (Uint8Array or string).
 * Accepts:
 * - "OXCEL1\n{...}" (standard magic header)
 * - "OXCEL1\r\n{...}" or "OXCEL1\0{...}"
 * - Raw JSON with magic:"OXCEL1" or compatible core oxcel codec JSON
 * Never executes any code during decoding!
 */
export function decodeOxcel(input: Uint8Array | string): OxcelPackage {
  let text: string;
  if (typeof input === "string") {
    if (input.length > OXCEL_MAX_BYTES) throw new Error(".oxcel file exceeds 2 MB safety limit");
    text = input;
  } else {
    if (input.byteLength > OXCEL_MAX_BYTES) throw new Error(".oxcel file exceeds 2 MB safety limit");
    text = new TextDecoder("utf-8", { fatal: true }).decode(input);
  }

  const trimmed = text.trimStart();
  let jsonBody = trimmed;
  let hadMagicPrefix = false;

  if (trimmed.startsWith(OXCEL_MAGIC)) {
    hadMagicPrefix = true;
    const after = trimmed.slice(OXCEL_MAGIC.length);
    const sep = after[0];
    if (sep !== "\n" && sep !== "\r" && sep !== "\0" && sep !== " " && sep !== "\t" && sep !== "{") {
      throw new Error("Invalid .oxcel header separator");
    }
    jsonBody = after.replace(/^[\r\n\0\s]+/, "");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonBody);
  } catch (e) {
    throw new Error(`Malformed .oxcel JSON: ${e instanceof Error ? e.message : String(e)}`);
  }

  const sanitized = stripUnsafeKeys(parsed);
  if (!isRecord(sanitized)) throw new Error("Invalid .oxcel payload: expected JSON object");

  // Validate magic/format marker when no prefix header was present
  const magic = sanitized.magic ?? sanitized.format;
  if (!hadMagicPrefix && magic !== OXCEL_MAGIC && magic !== "oxcel" && magic !== "oxcel1") {
    throw new Error(`Invalid .oxcel file: missing "${OXCEL_MAGIC}" magic header`);
  }

  return validateOxcelPackage(sanitized);
}

export function validateOxcelPackage(raw: Record<string, unknown> | OxcelPackage): OxcelPackage {
  const obj = raw as Record<string, unknown>;
  const rawKind = typeof obj.kind === "string" ? obj.kind : undefined;

  // Support single-brush shorthand `{ brush: {...} }` as well as `brushes: [...]`
  const rawBrushes: unknown[] = [];
  if (Array.isArray(obj.brushes)) rawBrushes.push(...obj.brushes);
  else if (isRecord(obj.brush)) rawBrushes.push(obj.brush);

  const rawPlugins: unknown[] = [];
  if (Array.isArray(obj.plugins)) rawPlugins.push(...obj.plugins);
  else if (isRecord(obj.plugin)) rawPlugins.push(obj.plugin);

  if (rawBrushes.length > OXCEL_MAX_BRUSHES) {
    throw new Error(`.oxcel package exceeds maximum of ${OXCEL_MAX_BRUSHES} brushes`);
  }
  if (rawPlugins.length > OXCEL_MAX_PLUGINS) {
    throw new Error(`.oxcel package exceeds maximum of ${OXCEL_MAX_PLUGINS} plugins`);
  }

  const brushes = rawBrushes.map((b, i) => normalizeBrush(b, i));

  // Enforce zero code on pure brush / brush-pack files!
  let kind: OxcelKind;
  if (rawKind === "pack") {
    kind = "brush-pack";
  } else if (rawKind && OXCEL_KINDS.has(rawKind as OxcelKind)) {
    kind = rawKind as OxcelKind;
  } else if (rawPlugins.length > 0 && brushes.length === 0) {
    kind = "plugin";
  } else if (brushes.length > 1) {
    kind = "brush-pack";
  } else if (brushes.length === 1 && !rawPlugins.length && !obj.palette) {
    kind = "brush";
  } else {
    kind = "preset";
  }

  if ((kind === "brush" || kind === "brush-pack") && rawPlugins.length > 0) {
    throw new Error(`Security policy: "${kind}" .oxcel files cannot carry executable plugin scripts`);
  }

  const plugins = rawPlugins.map((p, i) => normalizePluginManifest(p, i));
  const palette = normalizePalette(obj.palette);

  if (brushes.length === 0 && plugins.length === 0 && !palette) {
    throw new Error(".oxcel package is empty (expected brushes, plugins, or palette)");
  }

  const tags = Array.isArray(obj.tags)
    ? obj.tags.filter((t): t is string => typeof t === "string").map((t) => t.trim().slice(0, 32)).filter(Boolean).slice(0, 16)
    : undefined;

  const pkg: OxcelPackage = {
    magic: OXCEL_MAGIC,
    schemaVersion: 1,
    kind,
    name: safeStr(obj.name, brushes[0]?.name ?? plugins[0]?.name ?? "Oxel Package", 64),
    author: safeStr(obj.author, brushes[0]?.author ?? plugins[0]?.author ?? "Artist", 64),
    version: safeStr(obj.version, "1.0.0", 24),
    createdAt: safeStr(obj.createdAt, new Date().toISOString(), 40),
  };

  if (typeof obj.description === "string" && obj.description.trim()) {
    pkg.description = obj.description.trim().slice(0, 300);
  }
  if (tags?.length) pkg.tags = tags;
  if (brushes.length) pkg.brushes = brushes;
  if (plugins.length) pkg.plugins = plugins;
  if (palette) pkg.palette = palette;

  return pkg;
}

export function createBrushOxcel(brush: BrushDefinition): OxcelPackage {
  const { builtin: _ignored, ...clean } = brush;
  return {
    magic: OXCEL_MAGIC,
    schemaVersion: 1,
    kind: "brush",
    name: brush.name,
    author: brush.author || "Artist",
    version: brush.version || "1.0.0",
    description: brush.description,
    createdAt: new Date().toISOString(),
    tags: brush.tags,
    brushes: [{ ...clean, builtin: false }],
  };
}

export function createBrushPackOxcel(
  name: string,
  author: string,
  brushes: BrushDefinition[],
  description?: string,
): OxcelPackage {
  return {
    magic: OXCEL_MAGIC,
    schemaVersion: 1,
    kind: "brush-pack",
    name,
    author,
    version: "1.0.0",
    description,
    createdAt: new Date().toISOString(),
    brushes: brushes.map(({ builtin: _b, ...rest }) => ({ ...rest, builtin: false })),
  };
}

export function createPluginOxcel(manifest: OxcelPluginManifest): OxcelPackage {
  return {
    magic: OXCEL_MAGIC,
    schemaVersion: 1,
    kind: "plugin",
    name: manifest.name,
    author: manifest.author || "Community",
    version: manifest.version || "1.0.0",
    description: manifest.description,
    createdAt: new Date().toISOString(),
    plugins: [manifest],
  };
}

export function createPresetOxcel(opts: {
  name: string;
  author: string;
  description?: string;
  brushes?: BrushDefinition[];
  plugins?: OxcelPluginManifest[];
  palette?: OxcelPalettePreset;
  tags?: string[];
}): OxcelPackage {
  return validateOxcelPackage({
    magic: OXCEL_MAGIC,
    schemaVersion: 1,
    kind: "preset",
    name: opts.name,
    author: opts.author,
    version: "1.0.0",
    description: opts.description,
    createdAt: new Date().toISOString(),
    brushes: opts.brushes?.map(({ builtin: _b, ...rest }) => ({ ...rest, builtin: false })),
    plugins: opts.plugins,
    palette: opts.palette,
    tags: opts.tags,
  });
}
