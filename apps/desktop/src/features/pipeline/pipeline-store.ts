import { create } from "zustand";
import { exportAs, type ExportKind } from "../../files";
import { basename, joinPath, native } from "../../native";
import { useStore } from "../../store";

export interface SyncLogEntry {
  id: string;
  timestamp: number;
  ok: boolean;
  files: string[];
  message: string;
}

export interface EngineSyncConfig {
  enabled: boolean;
  targetDir: string;
  kind: ExportKind;
  scale: number;
  padding: number;
  includeNormalSheet: boolean;
  tag: string;
}

export interface PipelineStoreState {
  sync: EngineSyncConfig;
  logs: SyncLogEntry[];
  syncing: boolean;
  updateSync(patch: Partial<EngineSyncConfig>): void;
  runSyncNow(): Promise<{ ok: boolean; files: string[]; message: string }>;
  clearLogs(): void;
}

const STORAGE_KEY = "oxel.engine-sync.v1";

function loadConfig(): EngineSyncConfig {
  const fallback: EngineSyncConfig = {
    enabled: false,
    targetDir: "",
    kind: "godot",
    scale: 1,
    padding: 0,
    includeNormalSheet: false,
    tag: "",
  };
  try {
    if (typeof localStorage === "undefined") return fallback;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const p = JSON.parse(raw) as Partial<EngineSyncConfig>;
    return { ...fallback, ...p };
  } catch {
    return fallback;
  }
}

function saveConfig(cfg: EngineSyncConfig) {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    /* ignore */
  }
}

export const usePipelineStore = create<PipelineStoreState>((set, get) => ({
  sync: loadConfig(),
  logs: [],
  syncing: false,

  updateSync(patch) {
    const next = { ...get().sync, ...patch };
    saveConfig(next);
    set({ sync: next });
  },

  async runSyncNow() {
    const st = useStore.getState();
    const session = st.session;
    const sprite = session?.doc.sprite;
    if (!session || !sprite) {
      return { ok: false, files: [], message: "No open sprite to sync." };
    }
    const cfg = get().sync;
    if (native && !cfg.targetDir.trim()) {
      return { ok: false, files: [], message: "Choose a Game Engine target folder first." };
    }

    set({ syncing: true });
    try {
      const stem = (session.name || "sprite").replace(/\.pxl$/i, "");
      const ext = cfg.kind === "gif" ? "gif" : "png";
      const outTarget = native ? joinPath(cfg.targetDir.trim(), `${stem}.${ext}`) : undefined;
      const files = await exportAs(
        cfg.kind,
        outTarget,
        {
          scale: cfg.scale,
          padding: cfg.padding,
          includeNormalSheet: cfg.includeNormalSheet,
          ...(cfg.tag.trim() ? { tag: cfg.tag.trim() } : {}),
        },
        true,
      );
      const msg = native
        ? `Synced ${files.map(basename).join(", ")} -> ${cfg.targetDir}`
        : `Exported ${stem}.${ext} (${cfg.kind})`;
      const entry: SyncLogEntry = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: Date.now(),
        ok: true,
        files,
        message: msg,
      };
      set({ logs: [entry, ...get().logs.slice(0, 29)], syncing: false });
      useStore.getState().set({ status: msg });
      return { ok: true, files, message: msg };
    } catch (e) {
      const msg = `Engine sync failed: ${e instanceof Error ? e.message : String(e)}`;
      const entry: SyncLogEntry = {
        id: `${Date.now()}_err`,
        timestamp: Date.now(),
        ok: false,
        files: [],
        message: msg,
      };
      set({ logs: [entry, ...get().logs.slice(0, 29)], syncing: false });
      return { ok: false, files: [], message: msg };
    }
  },

  clearLogs() {
    set({ logs: [] });
  },
}));
