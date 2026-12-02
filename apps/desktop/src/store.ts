import type { Document } from "@oxel/core";
import type { AgentEvent } from "@oxel/protocol";
import { create } from "zustand";
import { detectModels, keyInfo, type DetectedModel, type Provider } from "./native";
import { Session, type SessionEvents } from "./session";

export type ToolName = "pencil" | "eraser" | "line" | "rect" | "ellipse" | "fill" | "picker" | "hand";

export type ChatItem =
  | { kind: "user"; text: string; refs?: number }
  | { kind: "assistant"; text: string }
  | { kind: "progress"; text: string }
  | { kind: "tool"; id: string; name: string; summary: string; ok?: boolean; done: boolean }
  | { kind: "status"; text: string; tone?: "error" };

export interface AgentView {
  status: "idle" | "queued" | "running" | "waiting" | "done" | "stopped" | "error";
  cost: number;
  items: ChatItem[];
  /** Undo depth when the current/last run started, for "Undo run". */
  startDepth: number | null;
}

const idleAgent = (): AgentView => ({ status: "idle", cost: 0, items: [], startDepth: null });

interface State {
  session: Session | null;
  rev: number;
  status: string;
  tool: ToolName;
  color: number | string;
  brush: number;
  filled: boolean;
  layerId: string | null;
  frame: number;
  zoom: number;
  onion: boolean;
  grid: boolean;
  playing: boolean;
  previewTag: string | null;
  hover: [number, number] | null;
  agentCursor: [number, number] | null;
  claudeOpen: boolean;
  settingsOpen: boolean;
  byokOpen: boolean;
  hasKey: boolean;
  provider: Provider | null;
  model: string;
  models: DetectedModel[];
  detectingModels: boolean;
  mcpClients: number;
  agent: AgentView;
  set(p: Partial<State>): void;
  setModel(model: string): void;
  refreshKeyAndModels(): Promise<void>;
  open(doc?: Document, path?: string | null): Session;
  close(): void;
  agentEvent(ev: AgentEvent): void;
  pushChat(item: ChatItem): void;
}

export const useStore = create<State>((set, get) => {
  const events: SessionEvents = {
    changed: () => {
      const s = get().session?.doc.sprite;
      const patch: Partial<State> = { rev: get().rev + 1 };
      if (s) {
        if (!s.layers.some((l) => l.id === get().layerId)) patch.layerId = [...s.layers].reverse().find((l) => l.kind !== "group")?.id ?? null;
        if (get().frame >= s.frames.length) patch.frame = Math.max(0, s.frames.length - 1);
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
    brush: 1,
    filled: false,
    layerId: null,
    frame: 0,
    zoom: 12,
    onion: false,
    grid: true,
    playing: false,
    previewTag: null,
    hover: null,
    agentCursor: null,
    claudeOpen: true,
    settingsOpen: false,
    byokOpen: false,
    hasKey: false,
    provider: null,
    model: localStorage.getItem("oxel.model") || "claude-opus-5-5",
    models: [],
    detectingModels: false,
    mcpClients: 0,
    agent: idleAgent(),
    set: (p) => set(p),
    setModel(model) {
      localStorage.setItem("oxel.model", model);
      set({ model });
    },
    async refreshKeyAndModels() {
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
      } catch {
        set({ detectingModels: false });
      }
    },
    open(doc, path = null) {
      const session = new Session(events, doc, path);
      const s = session.doc.sprite;
      const zoom = s ? Math.max(1, Math.min(32, Math.floor(560 / Math.max(s.width, s.height)))) : 12;
      set({ session, layerId: null, frame: 0, previewTag: null, playing: false, zoom, agent: idleAgent(), agentCursor: null });
      events.changed();
      return session;
    },
    close() {
      set({ session: null, agent: idleAgent(), agentCursor: null });
    },
    agentEvent(ev) {
      set({ agent: reduceAgent(get().agent, ev), ...(ev.k === "status" && ev.status !== "running" ? { agentCursor: null } : {}) });
    },
    pushChat(item) {
      set({ agent: { ...get().agent, items: [...get().agent.items, item] } });
    },
  };
});

export function reduceAgent(a: AgentView, ev: AgentEvent): AgentView {
  const items = [...a.items];
  const last = items.at(-1);
  switch (ev.k) {
    case "status":
      if (ev.status !== "running") items.push({ kind: "status", text: ev.message ?? labelFor(ev.status), ...(ev.status === "error" ? { tone: "error" as const } : {}) });
      return { ...a, status: ev.status, items };
    case "text":
      if (last?.kind === "assistant") items[items.length - 1] = { ...last, text: last.text + ev.delta };
      else items.push({ kind: "assistant", text: ev.delta.replace(/^\n+/, "") });
      return { ...a, items };
    case "progress":
      if (last?.kind === "progress") items[items.length - 1] = { kind: "progress", text: ev.text };
      else items.push({ kind: "progress", text: ev.text });
      return { ...a, items };
    case "tool":
      if (ev.phase === "start") items.push({ kind: "tool", id: ev.id, name: ev.name, summary: ev.summary, done: false });
      else {
        const i = items.findIndex((x) => x.kind === "tool" && x.id === ev.id);
        if (i >= 0) items[i] = { ...(items[i] as Extract<ChatItem, { kind: "tool" }>), ok: ev.ok, done: true };
      }
      return { ...a, items };
    case "usage":
      return { ...a, cost: ev.costUsd };
  }
}

const labelFor = (s: string) => (s === "done" ? "Done" : s === "waiting" ? "Waiting for your answer" : s === "stopped" ? "Stopped" : s);
