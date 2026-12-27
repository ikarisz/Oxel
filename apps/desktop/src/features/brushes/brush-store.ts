import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { native } from "../../native";
import { DEFAULT_BRUSHES } from "./default-brushes";
import {
  createBrushOxcel,
  createBrushPackOxcel,
  decodeOxcel,
  encodeOxcel,
  encodeOxcelString,
  normalizeBrush,
} from "./oxcel-format";
import type { BrushDefinition, BrushSymmetry, OxcelPackage } from "./types";

const STORAGE_KEY = "oxel.custom-brushes.v1";
const BUILTIN_OVERRIDES_KEY = "oxel.builtin-brush-overrides.v1";
const ACTIVE_KEY = "oxel.active-brush.v1";

function loadBuiltinOverrides(): Record<string, BrushDefinition> {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(BUILTIN_OVERRIDES_KEY);
    if (!raw) return {};
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== "object") return {};
    const out: Record<string, BrushDefinition> = {};
    for (const [id, val] of Object.entries(obj)) {
      if (val && typeof val === "object") {
        out[id] = { ...normalizeBrush(val), id, builtin: true };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveBuiltinOverrides(brushes: BrushDefinition[]) {
  try {
    if (typeof localStorage === "undefined") return;
    const overrides: Record<string, BrushDefinition> = {};
    for (const b of brushes) {
      if (b.builtin) overrides[b.id] = b;
    }
    localStorage.setItem(BUILTIN_OVERRIDES_KEY, JSON.stringify(overrides));
  } catch {
    // ignore quota errors
  }
}

function loadCustomBrushes(): BrushDefinition[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.map((b, i) => normalizeBrush(b, i));
  } catch {
    return [];
  }
}

function saveCustomBrushes(brushes: BrushDefinition[]) {
  try {
    if (typeof localStorage === "undefined") return;
    const custom = brushes.filter((b) => !b.builtin);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(custom));
  } catch {
    // ignore quota errors in headless/sandbox environments
  }
}

async function syncSaveBrushToRust(brush: BrushDefinition) {
  if (!native || brush.builtin) return;
  try {
    await invoke("save_user_brush", { id: brush.id, content: encodeOxcelString(createBrushOxcel(brush)) });
  } catch {
    // optional Rust persistence
  }
}

async function syncDeleteBrushFromRust(id: string) {
  if (!native) return;
  try {
    await invoke("delete_user_brush", { id });
  } catch {
    // optional
  }
}

function loadActiveId(brushes: BrushDefinition[]): string {
  try {
    if (typeof localStorage !== "undefined") {
      const saved = localStorage.getItem(ACTIVE_KEY);
      if (saved && brushes.some((b) => b.id === saved)) return saved;
    }
  } catch {
    // ignore
  }
  return brushes[0]?.id ?? DEFAULT_BRUSHES[0]!.id;
}

export interface BrushStoreState {
  brushes: BrushDefinition[];
  activeBrushId: string;
  symmetry: BrushSymmetry;
  studioOpen: boolean;
  selectBrush(id: string): void;
  setSymmetry(sym: Partial<BrushSymmetry>): void;
  setStudioOpen(open: boolean): void;
  addBrush(brush: BrushDefinition): BrushDefinition;
  updateBrush(id: string, patch: Partial<BrushDefinition>): void;
  deleteBrush(id: string): boolean;
  duplicateBrush(id: string): BrushDefinition | null;
  importOxcel(input: Uint8Array | string): { pkg: OxcelPackage; imported: BrushDefinition[] };
  exportBrushOxcel(id: string): { pkg: OxcelPackage; text: string; bytes: Uint8Array };
  exportPackOxcel(ids: string[], name: string, author?: string, description?: string): { pkg: OxcelPackage; text: string; bytes: Uint8Array };
  loadFromNativeDisk(): Promise<number>;
  resetDefaults(): void;
}

const initialOverrides = loadBuiltinOverrides();
const initialBrushes: BrushDefinition[] = [
  ...DEFAULT_BRUSHES.map((b) => initialOverrides[b.id] ?? b),
  ...loadCustomBrushes(),
];

export const useBrushStore = create<BrushStoreState>((set, get) => ({
  brushes: initialBrushes,
  activeBrushId: loadActiveId(initialBrushes),
  symmetry: { x: false, y: false },
  studioOpen: false,

  selectBrush(id) {
    if (!get().brushes.some((b) => b.id === id)) return;
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(ACTIVE_KEY, id);
    } catch {
      // ignore
    }
    set({ activeBrushId: id });
  },

  setSymmetry(sym) {
    set((s) => ({ symmetry: { ...s.symmetry, ...sym } }));
  },

  setStudioOpen(open) {
    set({ studioOpen: open });
  },

  addBrush(brush) {
    const clean = normalizeBrush(brush);
    const existing = get().brushes;
    // Replace if same non-builtin ID, otherwise ensure unique ID
    const idx = existing.findIndex((b) => b.id === clean.id);
    let next: BrushDefinition[];
    if (idx >= 0 && !existing[idx]!.builtin) {
      next = [...existing];
      next[idx] = clean;
    } else {
      let id = clean.id;
      let suffix = 2;
      while (existing.some((b) => b.id === id)) {
        id = `${clean.id}-${suffix++}`;
      }
      const unique = { ...clean, id, builtin: false };
      next = [...existing, unique];
      saveCustomBrushes(next);
      void syncSaveBrushToRust(unique);
      set({ brushes: next, activeBrushId: unique.id });
      return unique;
    }
    saveCustomBrushes(next);
    void syncSaveBrushToRust(clean);
    set({ brushes: next, activeBrushId: clean.id });
    return clean;
  },

  updateBrush(id, patch) {
    set((s) => {
      const next = s.brushes.map((b) => {
        if (b.id !== id) return b;
        // Allow tweaking built-in brush settings in-session while keeping builtin flag
        const updated = { ...b, ...patch, id: b.id, builtin: b.builtin };
        if (!updated.builtin) void syncSaveBrushToRust(updated);
        return updated;
      });
      saveCustomBrushes(next);
      saveBuiltinOverrides(next);
      return { brushes: next };
    });
  },

  deleteBrush(id) {
    const target = get().brushes.find((b) => b.id === id);
    if (!target || target.builtin) return false;
    const next = get().brushes.filter((b) => b.id !== id);
    saveCustomBrushes(next);
    void syncDeleteBrushFromRust(id);
    const activeBrushId = get().activeBrushId === id ? (next[0]?.id ?? DEFAULT_BRUSHES[0]!.id) : get().activeBrushId;
    set({ brushes: next, activeBrushId });
    return true;
  },

  duplicateBrush(id) {
    const src = get().brushes.find((b) => b.id === id);
    if (!src) return null;
    const copy: BrushDefinition = {
      ...src,
      id: `${src.id.replace(/^oxel-/, "")}-copy`,
      name: `${src.name} Copy`,
      builtin: false,
      tags: [...src.tags],
      symmetry: { ...src.symmetry },
      ...(src.customTip ? { customTip: { ...src.customTip, pixels: [...src.customTip.pixels] } } : {}),
    };
    return get().addBrush(copy);
  },

  importOxcel(input) {
    const pkg = decodeOxcel(input);
    const imported: BrushDefinition[] = [];
    for (const b of pkg.brushes ?? []) {
      imported.push(get().addBrush(b));
    }
    return { pkg, imported };
  },

  exportBrushOxcel(id) {
    const b = get().brushes.find((x) => x.id === id);
    if (!b) throw new Error(`Brush "${id}" not found`);
    const pkg = createBrushOxcel(b);
    return { pkg, text: encodeOxcelString(pkg), bytes: encodeOxcel(pkg) };
  },

  exportPackOxcel(ids, name, author = "Artist", description) {
    const selected = get().brushes.filter((b) => ids.includes(b.id));
    if (!selected.length) throw new Error("No brushes selected for .oxcel pack export");
    const pkg = createBrushPackOxcel(name, author, selected, description);
    return { pkg, text: encodeOxcelString(pkg), bytes: encodeOxcel(pkg) };
  },

  async loadFromNativeDisk() {
    if (!native) return 0;
    try {
      const entries = await invoke<Array<{ id: string; content?: string }>>("list_user_brushes");
      if (!Array.isArray(entries)) return 0;
      let loaded = 0;
      for (const entry of entries) {
        try {
          const read = entry.content
            ? { content: entry.content }
            : await invoke<{ content: string }>("read_user_brush", { id: entry.id });
          if (!read?.content) continue;
          const { imported } = get().importOxcel(read.content);
          loaded += imported.length;
        } catch {
          // skip invalid disk entries safely
        }
      }
      return loaded;
    } catch {
      return 0;
    }
  },

  resetDefaults() {
    try {
      if (typeof localStorage !== "undefined") localStorage.removeItem(BUILTIN_OVERRIDES_KEY);
    } catch {
      // ignore
    }
    const custom = get().brushes.filter((b) => !b.builtin);
    const next = [...DEFAULT_BRUSHES, ...custom];
    set({ brushes: next });
  },
}));

/** Convenience hook returning the active BrushDefinition + global symmetry state. */
export function useActiveBrush() {
  const brushes = useBrushStore((s) => s.brushes);
  const activeBrushId = useBrushStore((s) => s.activeBrushId);
  const symmetry = useBrushStore((s) => s.symmetry);
  const brush = brushes.find((b) => b.id === activeBrushId) ?? DEFAULT_BRUSHES[0]!;
  return { brush, symmetry };
}
