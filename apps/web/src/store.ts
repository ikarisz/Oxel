import type { AgentEvent, Peer } from "@oxel/protocol";
import { create } from "zustand";
import { LocalSession, RemoteSession, type Session, type SessionEvents } from "./session";

export type ToolName = "pencil" | "eraser" | "line" | "rect" | "ellipse" | "fill" | "picker";

export type ChatItem =
  | { kind: "user"; text: string }
  | { kind: "assistant"; text: string }
  | { kind: "progress"; text: string }
  | { kind: "tool"; id: string; name: string; summary: string; ok?: boolean; done: boolean }
  | { kind: "status"; text: string };

interface State {
  session: Session | null;
  rev: number;
  status: string;
  connection: "connecting" | "online" | "offline" | "local";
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
  peers: Peer[];
  agent: { runId: string | null; status: string; cost: number; items: ChatItem[] };
  set(p: Partial<State>): void;
  openLocal(doc?: Session["doc"]): void;
  openRemote(projectId: string): void;
  close(): void;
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
    peers: (peers) => set({ peers }),
    connection: (connection) => set({ connection }),
    agent: (runId, ev) => set({ agent: reduceAgent(get().agent, runId, ev) }),
  };
  return {
    session: null,
    rev: 0,
    status: "",
    connection: "local",
    tool: "pencil",
    color: 1,
    brush: 1,
    filled: false,
    layerId: null,
    frame: 0,
    zoom: 8,
    onion: false,
    grid: true,
    playing: false,
    previewTag: null,
    peers: [],
    agent: { runId: null, status: "idle", cost: 0, items: [] },
    set: (p) => set(p),
    openLocal(doc) {
      get().session?.close();
      const session = new LocalSession(events, doc);
      set({ session, connection: "local", layerId: null, frame: 0, previewTag: null, playing: false, agent: { runId: null, status: "idle", cost: 0, items: [] } });
      events.changed();
    },
    openRemote(projectId) {
      get().session?.close();
      set({ session: new RemoteSession(events, projectId), layerId: null, frame: 0, previewTag: null, playing: false, agent: { runId: null, status: "idle", cost: 0, items: [] } });
    },
    close() {
      get().session?.close();
      set({ session: null, connection: "local" });
    },
  };
});

function reduceAgent(a: State["agent"], runId: string, ev: AgentEvent): State["agent"] {
  const items = [...a.items];
  const last = items.at(-1);
  switch (ev.k) {
    case "status":
      if (ev.status !== "running" || a.status !== "running") items.push({ kind: "status", text: ev.message ? `${ev.status}: ${ev.message}` : ev.status });
      return { ...a, runId, status: ev.status, items };
    case "text":
      if (last?.kind === "assistant") items[items.length - 1] = { ...last, text: last.text + ev.delta };
      else items.push({ kind: "assistant", text: ev.delta });
      return { ...a, runId, items };
    case "progress":
      items.push({ kind: "progress", text: ev.text });
      return { ...a, runId, items };
    case "tool":
      if (ev.phase === "start") items.push({ kind: "tool", id: ev.id, name: ev.name, summary: ev.summary, done: false });
      else {
        const i = items.findIndex((x) => x.kind === "tool" && x.id === ev.id);
        if (i >= 0) items[i] = { ...(items[i] as Extract<ChatItem, { kind: "tool" }>), ok: ev.ok, done: true };
      }
      return { ...a, runId, items };
    case "usage":
      return { ...a, runId, cost: ev.costUsd };
  }
}
