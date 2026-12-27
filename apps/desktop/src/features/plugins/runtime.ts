import {
  applyCommand,
  celKey,
  composite,
  ellipse,
  labToLch,
  lchToRgbInGamut,
  line,
  makeLayer,
  newId,
  oklabToRgb,
  outlineMask,
  PaletteMatcher,
  parseHex,
  plotToPatch,
  rampIndex,
  readRegion,
  rect,
  regionPatch,
  resolveCel,
  rgba,
  rgbToOklab,
  serializeSprite,
  shiftOnRamp,
  spriteRegion,
  toHex,
  unpack,
  deserializeSprite,
  type Command,
  type CommandType,
  type Document,
  type Sprite,
} from "@oxel/core";
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { native } from "../../native";
import { brushDitherThreshold } from "../brushes/brush-engine";
import {
  createPluginOxcel,
  decodeOxcel,
  encodeOxcel,
  encodeOxcelString,
  normalizeBrush,
  normalizePluginManifest,
} from "../brushes/oxcel-format";
import type { OxcelPackage, OxcelPluginManifest } from "../brushes/types";
import { BUILTIN_PLUGINS } from "./builtin-plugins";
import type {
  OxelPlugin,
  PluginCommandBuilder,
  PluginContext,
  PluginExecutionOutcome,
  PluginRunOptions,
  PluginRunResult,
  PluginSafeUtils,
  PluginSpriteSnapshot,
} from "./types";

const USER_PLUGINS_KEY = "oxel.user-plugins.v1";
const DISABLED_PLUGINS_KEY = "oxel.disabled-plugins.v1";
const MAX_COMMANDS_PER_RUN = 512;

const ALLOWED_COMMAND_TYPES = new Set<CommandType>([
  "cel.patch",
  "cel.clear",
  "layer.add",
  "layer.update",
  "layer.move",
  "palette.set",
  "palette.ramps",
  "frame.add",
  "frame.update",
  "tag.set",
  "slice.set",
  "batch",
]);

/** Static denylist preventing user plugins from reaching DOM, Tauri IPC, network, or prototype escape hatches. */
const FORBIDDEN_SOURCE_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\b(window|top|parent|frames|opener)\b/, reason: "DOM window/frame access is forbidden in plugins" },
  { re: /\bdocument\b/, reason: "DOM document access is forbidden in plugins" },
  { re: /\b(globalThis|self)\b/, reason: "globalThis/self access is forbidden in plugins" },
  { re: /\b__TAURI\w*\b/, reason: "Tauri IPC access is forbidden in plugins" },
  { re: /\b(fetch|XMLHttpRequest|WebSocket|EventSource)\b/, reason: "Network access is forbidden in plugins" },
  { re: /\b(localStorage|sessionStorage|indexedDB|caches)\b/, reason: "Browser storage access is forbidden in plugins" },
  { re: /\b(navigator|location|history)\b/, reason: "Browser environment access is forbidden in plugins" },
  { re: /\b(Worker|SharedWorker|ServiceWorker|BroadcastChannel|MessageChannel|WebAssembly|importScripts)\b/, reason: "Worker/Wasm/channel APIs are forbidden in plugins" },
  { re: /\b(eval|Function|Reflect|Proxy)\b|\bimport\s*\(|\brequire\s*\(/, reason: "Dynamic code execution/import is forbidden" },
  { re: /\b(__proto__|constructor|prototype)\b/, reason: "Prototype chain access is forbidden" },
  { re: /\[[^\]]*[+`][^\]]*\]/, reason: "Dynamic computed property concatenation is forbidden in plugins" },
  { re: /\b(fromCharCode|fromCodePoint|atob|unescape|decodeURI|decodeURIComponent)\b/, reason: "Encoded string construction is forbidden in plugins" },
  { re: /\b(process|Deno|Bun)\b/, reason: "Runtime process access is forbidden" },
];

export function validatePluginSource(source: string): void {
  if (!source.trim()) throw new Error("Plugin source code cannot be empty");
  if (source.length > 65536) throw new Error("Plugin source exceeds 64 KB limit");
  for (const { re, reason } of FORBIDDEN_SOURCE_PATTERNS) {
    if (re.test(source)) throw new Error(`Sandbox policy violation: ${reason}`);
  }
}

/** Compile a user-authored plugin manifest into an executable sandboxed OxelPlugin. */
export function compileUserPlugin(manifest: OxcelPluginManifest, enabled = true): OxelPlugin {
  const clean = normalizePluginManifest(manifest);
  validatePluginSource(clean.source);

  // Shadow every browser/Node/escape identifier as undefined inside strict mode
  const factory = new Function(
    "ctx",
    "window",
    "top",
    "parent",
    "frames",
    "opener",
    "document",
    "globalThis",
    "self",
    "fetch",
    "XMLHttpRequest",
    "WebSocket",
    "EventSource",
    "localStorage",
    "sessionStorage",
    "indexedDB",
    "caches",
    "navigator",
    "location",
    "history",
    "Worker",
    "SharedWorker",
    "ServiceWorker",
    "BroadcastChannel",
    "MessageChannel",
    "WebAssembly",
    "importScripts",
    "Function",
    "Proxy",
    "Reflect",
    "process",
    "require",
    "__TAURI__",
    "__TAURI_INTERNALS__",
    `"use strict";\n${clean.source}`,
  );

  return {
    id: clean.id,
    name: clean.name,
    version: clean.version,
    author: clean.author,
    description: clean.description,
    kind: clean.kind,
    builtin: false,
    enabled,
    params: clean.params,
    source: clean.source,
    run(ctx: PluginContext): PluginRunResult {
      const raw = factory(ctx) as unknown;
      if (!raw || typeof raw !== "object") {
        return { commands: [], message: `${clean.name} finished with no changes.` };
      }
      const res = raw as Partial<PluginRunResult>;
      const commands = Array.isArray(res.commands) ? res.commands : [];
      const brushes = Array.isArray(res.brushes)
        ? res.brushes.map((b, i) => normalizeBrush(b, i))
        : undefined;
      return {
        commands,
        ...(brushes?.length ? { brushes } : {}),
        message: typeof res.message === "string" ? res.message.slice(0, 280) : undefined,
      };
    },
  };
}

function validateCommands(commands: unknown): Command[] {
  if (!Array.isArray(commands)) throw new Error("Plugin must return an array of commands");
  if (commands.length > MAX_COMMANDS_PER_RUN) {
    throw new Error(`Plugin returned ${commands.length} commands (max ${MAX_COMMANDS_PER_RUN})`);
  }
  const validated: Command[] = [];
  for (const c of commands) {
    if (!c || typeof c !== "object" || typeof (c as { t?: unknown }).t !== "string") {
      throw new Error("Plugin returned malformed Command object");
    }
    const t = (c as { t: CommandType }).t;
    if (!ALLOWED_COMMAND_TYPES.has(t)) {
      throw new Error(`Plugin is not permitted to emit command type "${t}"`);
    }
    if (t === "batch") {
      const inner = (c as { cmds?: unknown }).cmds;
      validateCommands(inner);
    }
    validated.push(c as Command);
  }
  return validated;
}

const safeUtilsImpl: PluginSafeUtils = {
  rgba,
  unpack,
  parseHex,
  toHex,
  rgbToOklab,
  oklabToRgb,
  labToLch,
  lchToRgbInGamut,
  nearestPaletteIndex(colors, r, g, b) {
    const matcher = new PaletteMatcher([...colors]);
    return matcher.nearest(r, g, b);
  },
  shiftOnRamp(value, steps, ramps) {
    return shiftOnRamp(value, steps, rampIndex([...ramps]));
  },
  outlineMask,
  ditherThreshold: brushDitherThreshold,
  line,
  rect,
  ellipse,
};
const SAFE_UTILS: PluginSafeUtils = Object.freeze(safeUtilsImpl);

function buildSnapshot(sprite: Sprite, opts: PluginRunOptions): PluginSpriteSnapshot {
  let activeLayer =
    [...sprite.layers].reverse().find((l) => l.kind === "raster") ??
    sprite.layers[0];
  if (opts.layerId !== undefined) {
    const found = sprite.layers.find((l) => l.id === opts.layerId || l.name === opts.layerId);
    if (!found) throw new Error(`Layer "${opts.layerId}" not found`);
    activeLayer = found;
  }
  if (!activeLayer) throw new Error("Sprite has no layers");

  let activeFrameIndex = 0;
  if (typeof opts.frameIndex === "number") {
    if (!Number.isInteger(opts.frameIndex) || opts.frameIndex < 0 || opts.frameIndex >= sprite.frames.length) {
      throw new Error(`Frame index ${opts.frameIndex} out of range (0..${sprite.frames.length - 1})`);
    }
    activeFrameIndex = opts.frameIndex;
  } else if (opts.frameId !== undefined) {
    const idx = sprite.frames.findIndex((f) => f.id === opts.frameId);
    if (idx < 0) throw new Error(`Frame "${opts.frameId}" not found`);
    activeFrameIndex = idx;
  }
  const activeFrame = sprite.frames[activeFrameIndex] ?? sprite.frames[0];
  if (!activeFrame) throw new Error("Sprite has no frames");

  let activeColor = 1;
  if (typeof opts.activeColor === "number" && Number.isInteger(opts.activeColor)) {
    activeColor = opts.activeColor;
  } else if (typeof opts.activeColor === "string") {
    try {
      const rgba = parseHex(opts.activeColor);
      if (sprite.colorMode === "indexed") {
        // Map RGBA hex string to nearest palette index (1..n)
        const tr = (rgba >>> 24) & 0xff;
        const tg = (rgba >>> 16) & 0xff;
        const tb = (rgba >>> 8) & 0xff;
        let bestIdx = 1;
        let bestDist = Infinity;
        for (let i = 1; i < sprite.palette.colors.length; i++) {
          const c = sprite.palette.colors[i] ?? 0;
          const dr = ((c >>> 24) & 0xff) - tr;
          const dg = ((c >>> 16) & 0xff) - tg;
          const db = ((c >>> 8) & 0xff) - tb;
          const d = dr * dr + dg * dg + db * db;
          if (d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        activeColor = bestIdx;
      } else {
        activeColor = rgba;
      }
    } catch {
      activeColor = 1;
    }
  }

  const frozenPalette = Object.freeze({
    colors: Object.freeze([...sprite.palette.colors]),
    ramps: Object.freeze(sprite.palette.ramps.map((r) => Object.freeze({ ...r, indices: Object.freeze([...r.indices]) as number[] }))),
  });

  return Object.freeze({
    width: sprite.width,
    height: sprite.height,
    colorMode: sprite.colorMode,
    palette: frozenPalette,
    layers: Object.freeze(sprite.layers.map((l) => Object.freeze({ ...l }))),
    frames: Object.freeze(sprite.frames.map((f) => Object.freeze({ ...f }))),
    activeLayerId: activeLayer.id,
    activeFrameId: activeFrame.id,
    activeFrameIndex,
    activeColor,
    readLayer(layerId = activeLayer.id, frameId = activeFrame.id) {
      const cel = resolveCel(sprite, celKey(layerId, frameId));
      return readRegion(sprite, cel, spriteRegion(sprite));
    },
    compositeFrame(frameId = activeFrame.id) {
      return composite(sprite, frameId);
    },
  });
}

function buildCommandBuilder(sprite: Sprite): PluginCommandBuilder {
  const builder: PluginCommandBuilder = {
    patchCel(layerId, frameId, region, values, mask) {
      return regionPatch(layerId, frameId, region, values, mask);
    },
    plotPixels(layerId, frameId, items) {
      return plotToPatch(sprite, layerId, frameId, items);
    },
    clearCel(layerId, frameId) {
      return { t: "cel.clear", layerId, frameId };
    },
    addLayer(name, role = "other", over = {}, index = sprite.layers.length) {
      const layer = makeLayer(name, role, over);
      return { layer, cmd: { t: "layer.add", layer, index } };
    },
    updateLayer(id, patch) {
      return { t: "layer.update", id, patch };
    },
    setPalette(colors) {
      return { t: "palette.set", colors: [...colors] };
    },
    setRamps(ramps) {
      return { t: "palette.ramps", ramps: ramps.map((r) => ({ ...r, indices: [...r.indices] })) };
    },
    addFrame(durationMs, index = sprite.frames.length, copyFrom) {
      const frame = { id: newId("frm"), durationMs: Math.max(10, Math.round(durationMs)) };
      return { frame, cmd: { t: "frame.add", frame, index, ...(copyFrom ? { copyFrom } : {}) } };
    },
  };
  return Object.freeze(builder);
}

function resolveParams(plugin: OxelPlugin, raw?: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const def of plugin.params) {
    const val = raw && raw[def.key] !== undefined ? raw[def.key] : def.default;
    if (def.type === "number") {
      let n = typeof val === "number" && Number.isFinite(val) ? val : Number(def.default);
      if (def.min !== undefined) n = Math.max(def.min, n);
      if (def.max !== undefined) n = Math.min(def.max, n);
      out[def.key] = n;
    } else if (def.type === "boolean") {
      out[def.key] = Boolean(val);
    } else if (def.type === "select") {
      const s = String(val);
      const valid = !def.options?.length || def.options.some((o) => o.value === s);
      out[def.key] = valid ? s : String(def.default);
    } else {
      out[def.key] = String(val ?? def.default);
    }
  }
  return Object.freeze(out);
}

/**
 * Execute any built-in or user plugin safely against a read-only sprite snapshot.
 * Optionally generates a non-destructive preview Image by running commands on a cloned sprite.
 */
export function runPlugin(
  plugin: OxelPlugin,
  sprite: Sprite,
  opts: PluginRunOptions = {},
  withPreview = false,
): PluginExecutionOutcome {
  if (!plugin.enabled) {
    return { ok: false, commands: [], message: `Plugin "${plugin.name}" is disabled.`, error: "Plugin disabled" };
  }
  try {
    const snapshot = buildSnapshot(sprite, opts);
    const params = resolveParams(plugin, opts.params);
    const ctx: PluginContext = Object.freeze({
      sprite: snapshot,
      params,
      cmd: buildCommandBuilder(sprite),
      utils: SAFE_UTILS,
    });
    const rawResult = plugin.run(ctx);
    const commands = validateCommands(rawResult.commands);
    let previewImage = rawResult.previewImage;

    if (withPreview) {
      const clonedDoc: Document = {
        id: "preview",
        version: 0,
        sprite: deserializeSprite(serializeSprite(sprite)),
      };
      if (commands.length > 0) {
        applyCommand(clonedDoc, commands.length === 1 ? commands[0]! : { t: "batch", label: plugin.name, cmds: commands });
      }
      const fid = clonedDoc.sprite!.frames[snapshot.activeFrameIndex]?.id ?? clonedDoc.sprite!.frames[0]!.id;
      previewImage = composite(clonedDoc.sprite!, fid);
    }

    return {
      ok: true,
      commands,
      message: rawResult.message ?? `${plugin.name} generated ${commands.length} command(s).`,
      previewImage,
      brushes: rawResult.brushes,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, commands: [], message: `Plugin "${plugin.name}" failed: ${msg}`, error: msg };
  }
}

// ---------------------------------------------------------------------------
// Starter Templates for Plugin Studio
// ---------------------------------------------------------------------------
export const STARTER_PLUGIN_TEMPLATES: OxcelPluginManifest[] = [
  {
    id: "custom-checker-accent",
    name: "Checker Accent Texture",
    version: "1.0.0",
    author: "Artist",
    description: "Adds a subtle checkerboard ramp-shift texture inside solid pixels on the active layer.",
    kind: "filter",
    params: [
      { key: "steps", label: "Ramp Steps", type: "number", default: -1, min: -2, max: 2, step: 1 },
      { key: "spacing", label: "Grid Modulo", type: "number", default: 2, min: 2, max: 4, step: 1 },
    ],
    source: `const { sprite, params, cmd, utils } = ctx;
const w = sprite.width, h = sprite.height;
const grid = sprite.readLayer();
const out = grid.slice();
const steps = Math.round(Number(params.steps || -1));
const mod = Math.max(2, Math.round(Number(params.spacing || 2)));
let count = 0;
for (let y = 0; y < h; y++) {
  for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const v = grid[i];
    if (!v) continue;
    if ((x + y) % mod === 0) {
      const nv = utils.shiftOnRamp(v, steps, sprite.palette.ramps);
      if (nv !== v) { out[i] = nv; count++; }
    }
  }
}
return {
  commands: count ? [cmd.patchCel(sprite.activeLayerId, sprite.activeFrameId, { x: 0, y: 0, w, h }, out)] : [],
  message: "Textured " + count + " pixels."
};`,
  },
  {
    id: "custom-mirror-sprite",
    name: "Horizontal Symmetry Mirror",
    version: "1.0.0",
    author: "Artist",
    description: "Mirrors the left half of the active layer cleanly onto the right half.",
    kind: "filter",
    params: [{ key: "copyRightToLeft", label: "Copy Right to Left Instead", type: "boolean", default: false }],
    source: `const { sprite, params, cmd } = ctx;
const w = sprite.width, h = sprite.height;
const grid = sprite.readLayer();
const out = grid.slice();
const half = Math.floor(w / 2);
for (let y = 0; y < h; y++) {
  for (let x = 0; x < half; x++) {
    const mx = w - 1 - x;
    if (params.copyRightToLeft) out[y * w + x] = grid[y * w + mx];
    else out[y * w + mx] = grid[y * w + x];
  }
}
return {
  commands: [cmd.patchCel(sprite.activeLayerId, sprite.activeFrameId, { x: 0, y: 0, w, h }, out)],
  message: "Mirrored active layer horizontally."
};`,
  },
];

// ---------------------------------------------------------------------------
// Persistence + Store (localStorage + graceful Rust IPC sync)
// ---------------------------------------------------------------------------
function loadDisabledSet(): Set<string> {
  try {
    if (typeof localStorage === "undefined") return new Set();
    const raw = localStorage.getItem(DISABLED_PLUGINS_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.filter((x): x is string => typeof x === "string")) : new Set();
  } catch {
    return new Set();
  }
}

function saveDisabledSet(ids: Set<string>) {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(DISABLED_PLUGINS_KEY, JSON.stringify([...ids]));
  } catch {
    // ignore
  }
}

function loadLocalUserManifests(): OxcelPluginManifest[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(USER_PLUGINS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    const out: OxcelPluginManifest[] = [];
    for (let i = 0; i < arr.length; i++) {
      try {
        out.push(normalizePluginManifest(arr[i], i));
      } catch {
        // skip corrupted entries safely
      }
    }
    return out;
  } catch {
    return [];
  }
}

function saveLocalUserManifests(manifests: OxcelPluginManifest[]) {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(USER_PLUGINS_KEY, JSON.stringify(manifests));
  } catch {
    // ignore
  }
}

async function syncSaveUserPluginToRust(manifest: OxcelPluginManifest) {
  if (!native) return;
  try {
    const pkg = createPluginOxcel(manifest);
    const content = encodeOxcelString(pkg);
    await invoke("save_user_plugin", { id: manifest.id, content, format: "oxcel" });
  } catch {
    // Rust IPC optional — localStorage already persisted
  }
}

async function syncDeleteUserPluginFromRust(id: string) {
  if (!native) return;
  try {
    await invoke("delete_user_plugin", { id });
  } catch {
    // optional
  }
}

function buildInitialPlugins(): { plugins: OxelPlugin[]; manifests: OxcelPluginManifest[] } {
  const disabled = loadDisabledSet();
  const builtins = BUILTIN_PLUGINS.map((p) => ({ ...p, enabled: !disabled.has(p.id) }));
  const manifests = loadLocalUserManifests();
  const users: OxelPlugin[] = [];
  for (const m of manifests) {
    try {
      users.push(compileUserPlugin(m, !disabled.has(m.id)));
    } catch {
      // skip invalid saved user plugins
    }
  }
  return { plugins: [...builtins, ...users], manifests };
}

export interface PluginStoreState {
  plugins: OxelPlugin[];
  userManifests: OxcelPluginManifest[];
  managerOpen: boolean;
  setManagerOpen(open: boolean): void;
  setEnabled(id: string, enabled: boolean): void;
  saveUserPlugin(manifest: OxcelPluginManifest): OxelPlugin;
  deleteUserPlugin(id: string): boolean;
  installOxcel(input: Uint8Array | string): { pkg: OxcelPackage; installedPlugins: OxelPlugin[]; brushCount: number };
  exportPluginOxcel(id: string): { pkg: OxcelPackage; text: string; bytes: Uint8Array };
  loadFromNativeDisk(): Promise<number>;
}

const init = buildInitialPlugins();

export const usePluginStore = create<PluginStoreState>((set, get) => ({
  plugins: init.plugins,
  userManifests: init.manifests,
  managerOpen: false,

  setManagerOpen(open) {
    set({ managerOpen: open });
  },

  setEnabled(id, enabled) {
    const disabled = loadDisabledSet();
    if (enabled) disabled.delete(id);
    else disabled.add(id);
    saveDisabledSet(disabled);
    set((s) => ({
      plugins: s.plugins.map((p) => (p.id === id ? { ...p, enabled } : p)),
    }));
  },

  saveUserPlugin(manifest) {
    const clean = normalizePluginManifest(manifest);
    if (BUILTIN_PLUGINS.some((b) => b.id === clean.id)) {
      throw new Error(`Cannot overwrite built-in plugin id "${clean.id}". Choose a unique id.`);
    }
    const compiled = compileUserPlugin(clean, true);
    const prevManifests = get().userManifests.filter((m) => m.id !== clean.id);
    const nextManifests = [...prevManifests, clean];
    saveLocalUserManifests(nextManifests);
    void syncSaveUserPluginToRust(clean);

    const prevPlugins = get().plugins.filter((p) => p.id !== compiled.id);
    set({ plugins: [...prevPlugins, compiled], userManifests: nextManifests });
    return compiled;
  },

  deleteUserPlugin(id) {
    const target = get().plugins.find((p) => p.id === id);
    if (!target || target.builtin) return false;
    const nextManifests = get().userManifests.filter((m) => m.id !== id);
    saveLocalUserManifests(nextManifests);
    void syncDeleteUserPluginFromRust(id);
    set({
      plugins: get().plugins.filter((p) => p.id !== id),
      userManifests: nextManifests,
    });
    return true;
  },

  installOxcel(input) {
    const pkg = decodeOxcel(input);
    const installedPlugins: OxelPlugin[] = [];
    for (const m of pkg.plugins ?? []) {
      installedPlugins.push(get().saveUserPlugin(m));
    }
    return { pkg, installedPlugins, brushCount: pkg.brushes?.length ?? 0 };
  },

  exportPluginOxcel(id) {
    const m = get().userManifests.find((x) => x.id === id);
    if (!m) throw new Error(`User plugin "${id}" not found (built-in plugins are already bundled in Oxel).`);
    const pkg = createPluginOxcel(m);
    return { pkg, text: encodeOxcelString(pkg), bytes: encodeOxcel(pkg) };
  },

  async loadFromNativeDisk() {
    if (!native) return 0;
    try {
      const entries = await invoke<Array<{ id: string; filename?: string; content?: string }>>("list_user_plugins");
      if (!Array.isArray(entries)) return 0;
      let loaded = 0;
      for (const entry of entries) {
        try {
          const read = entry.content
            ? { content: entry.content }
            : await invoke<{ content: string }>("read_user_plugin", { id: entry.id });
          if (!read?.content) continue;
          const { installedPlugins } = get().installOxcel(read.content);
          loaded += installedPlugins.length;
        } catch {
          // skip invalid disk entries safely
        }
      }
      return loaded;
    } catch {
      return 0;
    }
  },
}));
