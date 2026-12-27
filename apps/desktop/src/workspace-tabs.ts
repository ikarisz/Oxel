import { create } from "zustand";

export type WorkspaceTabKind =
  | "home"
  | "pixel"
  | "studio3d"
  | "convert3d"
  | "audio"
  | "vault"
  | "atlas"
  | "tileset"
  | "lighting"
  | "brushes"
  | "plugins";

export interface WorkspaceTab {
  id: string;
  kind: WorkspaceTabKind;
  title: string;
  closable: boolean;
}

export const WORKSPACE_TAB_META: Record<WorkspaceTabKind, { title: string; short: string }> = {
  home: { title: "Home Hub", short: "Home" },
  pixel: { title: "2D Pixel & Art", short: "2D Editor" },
  studio3d: { title: "3D Sculpt, Rig & Shader", short: "3D Studio" },
  convert3d: { title: "3D-to-2D Baker", short: "3D-to-2D" },
  audio: { title: "Pro Audio & SFX DAW", short: "Audio" },
  vault: { title: "Raw Asset Vault", short: "Vault" },
  atlas: { title: "Atlas & Engine Sync", short: "Atlas" },
  tileset: { title: "Tileset & 9-Slice", short: "Tiles" },
  lighting: { title: "Lighting & Parallax", short: "Light" },
  brushes: { title: "Brush Studio (.oxcel)", short: "Brushes" },
  plugins: { title: "Plugins & Filters", short: "Plugins" },
};

export interface WorkspaceTabsState {
  tabs: WorkspaceTab[];
  activeTabId: string;
  openTab(kind: WorkspaceTabKind, customTitle?: string): void;
  activateTab(id: string): void;
  closeTab(id: string): void;
  updateTabTitle(kind: WorkspaceTabKind, title: string): void;
  popoutTab(kind: WorkspaceTabKind): void;
}

export function getPopoutKind(): WorkspaceTabKind | null {
  if (typeof location === "undefined") return null;
  const p = new URLSearchParams(location.search).get("popout");
  if (p && p in WORKSPACE_TAB_META) return p as WorkspaceTabKind;
  return null;
}

export const useWorkspaceTabs = create<WorkspaceTabsState>((set, get) => ({
  tabs: [{ id: "tab_home", kind: "home", title: "Home Hub", closable: false }],
  activeTabId: "tab_home",

  openTab(kind, customTitle) {
    const existing = get().tabs.find((t) => t.kind === kind);
    if (existing) {
      set((s) => ({
        activeTabId: existing.id,
        tabs: customTitle ? s.tabs.map((t) => (t.id === existing.id ? { ...t, title: customTitle } : t)) : s.tabs,
      }));
      return;
    }
    const id = `tab_${kind}`;
    const title = customTitle ?? WORKSPACE_TAB_META[kind].title;
    set((s) => ({
      tabs: [...s.tabs, { id, kind, title, closable: kind !== "home" }],
      activeTabId: id,
    }));
  },

  activateTab(id) {
    if (get().tabs.some((t) => t.id === id)) {
      set({ activeTabId: id });
    }
  },

  closeTab(id) {
    set((s) => {
      const target = s.tabs.find((t) => t.id === id);
      if (!target || !target.closable) return s;
      const idx = s.tabs.indexOf(target);
      const nextTabs = s.tabs.filter((t) => t.id !== id);
      let nextActive = s.activeTabId;
      if (s.activeTabId === id) {
        const fallback = nextTabs[Math.max(0, idx - 1)] ?? nextTabs[0];
        nextActive = fallback ? fallback.id : "tab_home";
      }
      return { tabs: nextTabs, activeTabId: nextActive };
    });
  },

  updateTabTitle(kind, title) {
    set((s) => ({
      tabs: s.tabs.map((t) => (t.kind === kind ? { ...t, title } : t)),
    }));
  },

  popoutTab(kind) {
    const url = `${location.origin}${location.pathname}?popout=${encodeURIComponent(kind)}`;
    window.open(url, `oxel-popout-${kind}`, "width=1280,height=840,menubar=no,toolbar=no,location=no");
  },
}));
