import { toHex, type Document, type Region } from "@oxel/core";
import type { AgentEvent } from "@oxel/protocol";
import { create } from "zustand";
import { detectModels, keyInfo, mcpInfo, type DetectedModel, type McpInfo, type Provider } from "./native";
import { Session, type SessionEvents } from "./session";
import { useWorkspaceTabs } from "./workspace-tabs";

export type ToolName =
  | "pencil"
  | "eraser"
  | "line"
  | "rect"
  | "ellipse"
  | "fill"
  | "picker"
  | "hand"
  | "select-rect"
  | "select-lasso"
  | "select-wand"
  | "move";

export interface SelectionState {
  mask: Uint8Array;
  width: number;
  height: number;
  bounds: Region;
}

const SUB_ZOOMS = [0.125, 0.25, 0.375, 0.5, 0.75, 1];

export function fitZoom(w: number, h: number): number {
  const raw = Math.min(560 / Math.max(1, w), 480 / Math.max(1, h));
  if (raw >= 1) return Math.min(32, Math.floor(raw));
  return Math.max(0.125, Math.floor(raw * 8) / 8);
}

export function stepZoom(z: number, dir: 1 | -1): number {
  if (dir > 0) {
    if (z < 1) return SUB_ZOOMS.find((x) => x > z + 1e-6) ?? 1;
    return Math.min(64, z + Math.max(1, Math.round(z * 0.25)));
  }
  if (z <= 1) {
    const prev = [...SUB_ZOOMS].reverse().find((x) => x < z - 1e-6);
    return prev ?? 0.125;
  }
  return Math.max(1, z - Math.max(1, Math.round(z * 0.25)));
}

export type ChatItem =
  | { id: string; kind: "user"; text: string; refs?: number }
  | { id: string; kind: "assistant"; text: string }
  | { id: string; kind: "progress"; text: string }
  | { id: string; kind: "tool"; toolId: string; name: string; summary: string; ok?: boolean; done: boolean }
  | { id: string; kind: "status"; text: string; tone?: "error" };

export interface AgentView {
  status: "idle" | "queued" | "running" | "waiting" | "done" | "stopped" | "error";
  cost: number;
  items: ChatItem[];
  /** Monotonic Session seq when the current/last run started, for "Undo run". */
  startDepth: number | null;
}

let chatSeq = 0;
const nextChatId = () => `c_${++chatSeq}`;

const idleAgent = (): AgentView => ({ status: "idle", cost: 0, items: [], startDepth: null });

interface State {
  session: Session | null;
  rev: number;
  status: string;

  // Drawing tools & options
  tool: ToolName;
  color: number | string;
  secondaryColor: number | string;
  brush: number;
  activeBrushId: string;
  pixelPerfect: boolean;
  filled: boolean;
  fillContiguous: boolean;
  fillAllLayers: boolean;
  symmetryX: boolean;
  symmetryY: boolean;
  tiledView: boolean;
  selection: SelectionState | null;

  // Document viewport & animation
  layerId: string | null;
  frame: number;
  zoom: number;
  onion: boolean;
  onionPrev: number;
  onionNext: number;
  onionOpacity: number;
  grid: boolean;
  playing: boolean;
  previewTag: string | null;
  hover: [number, number] | null;
  agentCursor: [number, number] | null;

  // Panels & modals (Graphic-workstation first: AI sidebar starts collapsed)
  claudeOpen: boolean;
  settingsOpen: boolean;
  byokOpen: boolean;
  convert3dOpen: boolean;
  pluginsOpen: boolean;
  brushStudioOpen: boolean;
  tilesetOpen: boolean;
  sfxOpen: boolean;
  lightingOpen: boolean;
  vaultOpen: boolean;
  pipelineOpen: boolean;
  resizeOpen: boolean;
  exportModalOpen: boolean;

  // Keys, models & MCP
  hasKey: boolean;
  provider: Provider | null;
  model: string;
  models: DetectedModel[];
  detectingModels: boolean;
  mcp: McpInfo | null;
  mcpClients: number;
  mcpBusy: boolean;
  agent: AgentView;

  set(p: Partial<State>): void;
  swapColors(): void;
  clearSelection(): void;
  setModel(model: string): void;
  refreshKeyAndModels(): Promise<void>;
  refreshMcpInfo(): Promise<McpInfo | null>;
  open(doc?: Document, path?: string | null): Session;
  close(): void;
  agentEvent(ev: AgentEvent): void;
  pushChat(item: Omit<ChatItem, "id"> | ChatItem): void;
}

export const useStore = create<State>((set, get) => {
  const events: SessionEvents = {
    changed: () => {
      const s = get().session?.doc.sprite;
      const patch: Partial<State> = { rev: get().rev + 1 };
      if (s) {
        if (!s.layers.some((l) => l.id === get().layerId)) {
          patch.layerId = [...s.layers].reverse().find((l) => l.kind !== "group")?.id ?? s.layers.at(-1)?.id ?? null;
        }
        if (get().frame >= s.frames.length) patch.frame = Math.max(0, s.frames.length - 1);
        const sel = get().selection;
        if (sel && (sel.width !== s.width || sel.height !== s.height)) {
          patch.selection = null;
        }
      }
      set(patch);
    },
    status: (text) => set({ status: text }),
    cursor: (_who, at) => set({ agentCursor: at }),
  };

  return {
    session: null,
    rev: 0,
    status: "",

    tool: "pencil",
    color: 1,
    secondaryColor: 0,
    brush: 1,
    activeBrushId: "pixel-1px",
    pixelPerfect: true,
    filled: false,
    fillContiguous: true,
    fillAllLayers: false,
    symmetryX: false,
    symmetryY: false,
    tiledView: false,
    selection: null,

    layerId: null,
    frame: 0,
    zoom: 12,
    onion: false,
    onionPrev: 1,
    onionNext: 1,
    onionOpacity: 0.3,
    grid: true,
    playing: false,
    previewTag: null,
    hover: null,
    agentCursor: null,

    claudeOpen: false,
    settingsOpen: false,
    byokOpen: false,
    convert3dOpen: false,
    pluginsOpen: false,
    brushStudioOpen: false,
    tilesetOpen: false,
    sfxOpen: false,
    lightingOpen: false,
    vaultOpen: false,
    pipelineOpen: false,
    resizeOpen: false,
    exportModalOpen: false,

    hasKey: false,
    provider: null,
    model: (typeof localStorage !== "undefined" ? localStorage.getItem("oxel.model") : null) || "claude-opus-5-5",
    models: [],
    detectingModels: false,
    mcp: null,
    mcpClients: 0,
    mcpBusy: false,
    agent: idleAgent(),

    set: (p) => {
      const tabs = useWorkspaceTabs.getState();
      const rest = { ...p };
      if (p.convert3dOpen === true) { tabs.openTab("convert3d"); rest.convert3dOpen = false; }
      if (p.pluginsOpen === true) { tabs.openTab("plugins"); rest.pluginsOpen = false; }
      if (p.brushStudioOpen === true) { tabs.openTab("brushes"); rest.brushStudioOpen = false; }
      if (p.tilesetOpen === true) { tabs.openTab("tileset"); rest.tilesetOpen = false; }
      if (p.sfxOpen === true) { tabs.openTab("audio"); rest.sfxOpen = false; }
      if (p.lightingOpen === true) { tabs.openTab("lighting"); rest.lightingOpen = false; }
      if (p.vaultOpen === true) { tabs.openTab("vault"); rest.vaultOpen = false; }
      if (p.pipelineOpen === true) { tabs.openTab("atlas"); rest.pipelineOpen = false; }
      set(rest);
    },

    swapColors() {
      const { color, secondaryColor } = get();
      set({ color: secondaryColor, secondaryColor: color });
    },

    clearSelection() {
      set({ selection: null });
    },

    setModel(model) {
      localStorage.setItem("oxel.model", model);
      set({ model });
    },

    async refreshMcpInfo() {
      const info = await mcpInfo();
      set({ mcp: info });
      return info;
    },

    async refreshKeyAndModels() {
      try {
        const info = await keyInfo();
        set({ hasKey: info.hasKey, provider: info.provider });
        if (!info.hasKey) {
          set({ models: [], detectingModels: false });
          return;
        }
        set({ detectingModels: true });
        try {
          const models = await detectModels();
          const cur = get().model;
          const next = models.some((m) => m.id === cur) ? cur : (models[0]?.id ?? cur);
          if (next !== cur) localStorage.setItem("oxel.model", next);
          set({ models, model: next, detectingModels: false });
        } catch (err) {
          set({ detectingModels: false, status: `Model detection failed: ${String(err)}` });
        }
      } catch (err) {
        set({ detectingModels: false, status: `Keychain check failed: ${String(err)}` });
      }
    },

    open(doc, path = null) {
      const session = new Session(events, doc, path);
      const s = session.doc.sprite;
      const zoom = s ? fitZoom(s.width, s.height) : 12;
      let color: number | string = 1;
      let secondaryColor: number | string = 0;
      if (s?.colorMode === "rgba") {
        const firstOpaque = s.palette.colors.find((c) => (c & 0xff) > 0);
        color = firstOpaque ? toHex(firstOpaque).slice(0, 7) : "#14101e";
        secondaryColor = "#f2eee6";
      } else if (s) {
        color = s.palette.colors.length > 1 ? 1 : 0;
        secondaryColor = s.palette.colors.length > 5 ? 5 : 0;
      }
      set({
        session,
        layerId: null,
        frame: 0,
        previewTag: null,
        playing: false,
        zoom,
        color,
        secondaryColor,
        selection: null,
        agent: idleAgent(),
        agentCursor: null,
      });
      events.changed();
      useWorkspaceTabs.getState().openTab("pixel", s ? `2D · ${path ? path.split(/[\\/]/).pop()?.replace(/\.pxl$/i, "") : "Sprite"}` : "2D Editor");
      return session;
    },

    close() {
      set({ session: null, selection: null, agent: idleAgent(), agentCursor: null });
      const wt = useWorkspaceTabs.getState();
      const pTab = wt.tabs.find((t) => t.kind === "pixel");
      if (pTab) wt.closeTab(pTab.id);
    },

    agentEvent(ev) {
      set({
        agent: reduceAgent(get().agent, ev),
        ...(ev.k === "status" && ev.status !== "running" ? { agentCursor: null } : {}),
      });
    },

    pushChat(item) {
      const withId: ChatItem = "id" in item && item.id ? (item as ChatItem) : ({ ...item, id: nextChatId() } as ChatItem);
      set({ agent: { ...get().agent, items: [...get().agent.items, withId] } });
    },
  };
});

export function reduceAgent(a: AgentView, ev: AgentEvent): AgentView {
  const items = [...a.items];
  const last = items.at(-1);
  switch (ev.k) {
    case "status":
      if (ev.status !== "running") {
        items.push({
          id: nextChatId(),
          kind: "status",
          text: ev.message ?? labelFor(ev.status),
          ...(ev.status === "error" ? { tone: "error" as const } : {}),
        });
      }
      return { ...a, status: ev.status, items };
    case "text":
      if (last?.kind === "assistant") items[items.length - 1] = { ...last, text: last.text + ev.delta };
      else items.push({ id: nextChatId(), kind: "assistant", text: ev.delta.replace(/^\n+/, "") });
      return { ...a, items };
    case "progress":
      if (last?.kind === "progress") items[items.length - 1] = { ...last, text: ev.text };
      else items.push({ id: nextChatId(), kind: "progress", text: ev.text });
      return { ...a, items };
    case "tool":
      if (ev.phase === "start") {
        items.push({ id: nextChatId(), kind: "tool", toolId: ev.id, name: ev.name, summary: ev.summary, done: false });
      } else {
        const i = items.findIndex((x) => x.kind === "tool" && x.toolId === ev.id);
        if (i >= 0) items[i] = { ...(items[i] as Extract<ChatItem, { kind: "tool" }>), ok: ev.ok, done: true };
      }
      return { ...a, items };
    case "usage":
      return { ...a, cost: ev.costUsd };
  }
}

const labelFor = (s: string) => (s === "done" ? "Done" : s === "waiting" ? "Waiting for your answer" : s === "stopped" ? "Stopped" : s);
