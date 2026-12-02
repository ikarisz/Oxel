import { allTools, executeTool, type ToolHost, type ToolResult } from "@oxel/agent-tools";
import { applyCommand, CommandError, decodePxl, emptyDocument, newId, type Command, type Document } from "@oxel/core";
import type { AgentEvent, C2S, Peer, S2C, UiContext } from "@oxel/protocol";
import { api } from "./api";

export interface SessionEvents {
  changed(): void;
  status(text: string): void;
  agent?(runId: string, ev: AgentEvent): void;
  peers?(peers: Peer[]): void;
  connection?(state: "connecting" | "online" | "offline"): void;
}

/** Where edits go: a local document (file/demo) or a live project room. */
export abstract class Session {
  abstract readonly kind: "local" | "remote";
  doc: Document = emptyDocument("local");
  constructor(protected ev: SessionEvents) {}

  /** Apply a command locally (and send it when remote). Returns false when it was invalid. */
  abstract dispatch(cmd: Command): boolean;
  abstract undo(): void;
  abstract redo(): void;
  close() {}

  /** Run one of the agent's tools as the human (same validated code path as Claude). */
  async tool(name: string, input: unknown): Promise<ToolResult> {
    const host: ToolHost = {
      doc: this.doc,
      apply: (cmds, label) => {
        if (!cmds.length) return;
        const cmd: Command = cmds.length === 1 ? cmds[0]! : { t: "batch", label, cmds };
        if (!this.dispatch(cmd)) throw new CommandError("batch", "edit rejected");
      },
      checkpoint: () => "",
      revert: () => 0,
      listReferences: async () => [],
      getReference: async () => {
        throw new Error("references are only available to the agent");
      },
      setStatus: (t) => this.ev.status(t),
      cursor: () => {},
    };
    const r = await executeTool(allTools, host, name, input);
    if (r.isError) this.ev.status(r.content.map((c) => (c.type === "text" ? c.text : "")).join(" "));
    return r;
  }
}

export class LocalSession extends Session {
  readonly kind = "local" as const;
  private undoStack: Command[] = [];
  private redoStack: Command[] = [];

  constructor(ev: SessionEvents, doc?: Document) {
    super(ev);
    if (doc) this.doc = doc;
  }

  dispatch(cmd: Command) {
    try {
      const { inverse } = applyCommand(this.doc, cmd);
      this.undoStack.push(inverse);
      if (this.undoStack.length > 500) this.undoStack.shift();
      this.redoStack = [];
      this.ev.changed();
      return true;
    } catch (e) {
      if (e instanceof CommandError) {
        this.ev.status(e.message);
        return false;
      }
      throw e;
    }
  }
  undo() {
    const c = this.undoStack.pop();
    if (!c) return;
    this.redoStack.push(applyCommand(this.doc, c).inverse);
    this.ev.changed();
  }
  redo() {
    const c = this.redoStack.pop();
    if (!c) return;
    this.undoStack.push(applyCommand(this.doc, c).inverse);
    this.ev.changed();
  }
}

/** Live project: optimistic local apply, server is authoritative (docs/PLAN.md §7). */
export class RemoteSession extends Session {
  readonly kind = "remote" as const;
  private ws: WebSocket | null = null;
  private seq: number | null = null;
  private closed = false;
  private pending = new Map<string, Command>();
  peerId = "";

  constructor(
    ev: SessionEvents,
    readonly projectId: string,
  ) {
    super(ev);
    void this.connect();
  }

  private async connect() {
    if (this.closed) return;
    this.ev.connection?.("connecting");
    try {
      const { ticket } = await api<{ ticket: string }>(`/api/projects/${this.projectId}/ws-ticket`);
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const ws = new WebSocket(`${proto}://${location.host}/api/projects/${this.projectId}/ws?ticket=${encodeURIComponent(ticket)}`);
      this.ws = ws;
      ws.onopen = () => {
        this.ev.connection?.("online");
        this.send({ t: "hello", lastSeq: this.seq });
      };
      ws.onmessage = (e) => void this.onMessage(JSON.parse(e.data as string) as S2C);
      ws.onclose = () => {
        this.ev.connection?.("offline");
        if (!this.closed) setTimeout(() => void this.connect(), 1500);
      };
    } catch (e) {
      this.ev.status(`connection failed: ${(e as Error).message}`);
      setTimeout(() => void this.connect(), 3000);
    }
  }

  private send(m: C2S) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  private async onMessage(m: S2C) {
    switch (m.t) {
      case "hello":
        this.peerId = m.peerId;
        if (m.agent) this.ev.agent?.(m.agent.runId, { k: "status", status: m.agent.status as "running" });
        return;
      case "snapshot": {
        const bytes = new Uint8Array(await (await fetch(m.url)).arrayBuffer());
        this.doc = decodePxl(bytes);
        this.seq = m.seq;
        this.pending.clear();
        this.ev.changed();
        return;
      }
      case "ops":
        for (const op of m.ops) {
          if (this.seq !== null && op.seq <= this.seq) continue;
          try {
            applyCommand(this.doc, op.cmd);
          } catch {
            // Diverged (concurrent edit on the same thing): resync from a snapshot.
            this.seq = null;
            return this.send({ t: "hello", lastSeq: null });
          }
          this.seq = op.seq;
        }
        this.ev.changed();
        return;
      case "ack":
        this.pending.delete(m.cid);
        if (this.seq !== null && m.seq === this.seq + 1) this.seq = m.seq;
        return;
      case "reject":
        if (m.cid && this.pending.has(m.cid)) {
          this.pending.delete(m.cid);
          this.seq = null;
          this.send({ t: "hello", lastSeq: null });
        }
        if (m.reason) this.ev.status(m.reason);
        return;
      case "presence":
        this.ev.peers?.(m.peers.filter((p) => p.id !== this.peerId));
        return;
      case "agent":
        this.ev.agent?.(m.runId, m.ev);
        return;
    }
  }

  dispatch(cmd: Command) {
    try {
      applyCommand(this.doc, cmd);
    } catch (e) {
      if (e instanceof CommandError) {
        this.ev.status(e.message);
        return false;
      }
      throw e;
    }
    const cid = newId("c");
    this.pending.set(cid, cmd);
    this.send({ t: "cmd", cid, cmd });
    this.ev.changed();
    return true;
  }
  undo() {
    this.send({ t: "undo" });
  }
  redo() {
    this.send({ t: "redo" });
  }
  prompt(text: string, context: UiContext, attachments: { refId: string }[] = []) {
    this.send({ t: "agent.prompt", text, context, attachments });
  }
  stopAgent(runId: string) {
    this.send({ t: "agent.stop", runId });
  }
  undoAgent(runId: string) {
    this.send({ t: "agent.undo", runId });
  }
  presence(cursor: [number, number]) {
    this.send({ t: "presence", cursor });
  }
  override close() {
    this.closed = true;
    this.ws?.close();
  }
}
