import { allTools, executeTool, type ToolHost, type ToolResult } from "@oxel/agent-tools";
import { CommandError, decodePng, newId, toBase64, type Command, type Image } from "@oxel/core";
import { parseC2S, type AgentEvent, type C2S, type Peer, type S2C } from "@oxel/protocol";
import { DurableObject } from "cloudflare:workers";
import { anthropicClient, isApiError } from "../agent/anthropic-client";
import { answerAsk, newRun, runStep, userTurn, type MessageParam, type RunState } from "../agent/runner";
import type { Role } from "../auth";
import { directoryFor } from "../directory-factory";
import type { Env } from "../env";
import { RoomCore, type BroadcastOp } from "./room-core";
import { ROOM_SCHEMA, SqlOpStore } from "./sql-store";

interface Attachment {
  peerId: string;
  userId: string;
  role: Role;
  cursor?: [number, number];
}

const SNAPSHOT_EVERY = 200;
/** DO SQLite rows are limited to 2 MB; bigger commands must be split (see PROGRESS "Deferred"). */
const MAX_CMD_BYTES = 1_800_000;
const MAX_HISTORY = 200;

/** One instance per project: authoritative document, op log, live sync and the agent runner. */
export class ProjectRoom extends DurableObject<Env> {
  private core!: RoomCore;
  private projectId = "";
  private snapSeq = 0;
  private run: RunState | null = null;
  private messages: MessageParam[] = [];
  private persistedMessages = 0;
  private checkpoints = new Map<string, number>();
  private agentCursor: [number, number] | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(() => this.load());
  }

  private get sql() {
    return this.ctx.storage.sql;
  }

  private meta(k: string): string | null {
    return this.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = ?", k).toArray()[0]?.v ?? null;
  }
  private setMeta(k: string, v: string) {
    this.sql.exec("INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)", k, v);
  }

  private async load() {
    for (const s of ROOM_SCHEMA) this.sql.exec(s);
    this.projectId = this.meta("project_id") ?? "";
    this.snapSeq = Number(this.meta("snap_seq") ?? 0);
    let snapshot: { bytes: Uint8Array; seq: number } | undefined;
    if (this.snapSeq && this.projectId) {
      const o = await this.env.BLOBS.get(`projects/${this.projectId}/snap/${this.snapSeq}.pxl`);
      if (o) snapshot = { bytes: new Uint8Array(await o.arrayBuffer()), seq: this.snapSeq };
    }
    this.core = new RoomCore(new SqlOpStore(this.sql), snapshot, this.projectId || "doc");
    const r = this.sql.exec<{ state: string }>("SELECT state FROM agent_runs ORDER BY updated_at DESC LIMIT 1").toArray()[0];
    this.run = r ? (JSON.parse(r.state) as RunState) : null;
    this.messages = this.sql.exec<{ content: string; role: string }>("SELECT role, content FROM agent_messages ORDER BY idx").toArray().map((m) => ({ role: m.role as "user" | "assistant", content: JSON.parse(m.content) }));
    this.persistedMessages = this.messages.length;
  }

  private ensureProject(projectId: string) {
    if (!this.projectId) {
      this.projectId = projectId;
      this.setMeta("project_id", projectId);
    }
  }

  // ---------- HTTP (forwarded by the Worker after auth) ----------

  override async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const userId = req.headers.get("x-user-id") ?? "";
    const role = (req.headers.get("x-role") ?? "viewer") as Role;
    this.ensureProject(req.headers.get("x-project-id") ?? "");
    const path = url.pathname.replace(/^\/api\/projects\/[^/]+/, "");

    if (path === "/ws") {
      if (req.headers.get("upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
      const { 0: client, 1: server } = new WebSocketPair();
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ peerId: newId("peer"), userId, role } satisfies Attachment);
      return new Response(null, { status: 101, webSocket: client });
    }
    if (path === "/doc.pxl") return new Response(this.core.snapshot(), { headers: { "content-type": "application/octet-stream", "x-seq": String(this.core.seq) } });
    if (path === "/refs" && req.method === "GET") return Response.json(await this.listRefs());
    if (path === "/refs" && req.method === "POST") {
      if (role === "viewer") return Response.json({ error: "forbidden" }, { status: 403 });
      const bytes = new Uint8Array(await req.arrayBuffer());
      let img: Image;
      try {
        img = decodePng(bytes);
      } catch {
        return Response.json({ error: "references must be PNG (the editor converts other formats)" }, { status: 400 });
      }
      const id = newId("ref");
      const name = (req.headers.get("x-ref-name") ?? "reference").slice(0, 80);
      await this.env.BLOBS.put(`projects/${this.projectId}/refs/${id}.png`, bytes, { customMetadata: { name, width: String(img.width), height: String(img.height) }, httpMetadata: { contentType: "image/png" } });
      return Response.json({ id, name, width: img.width, height: img.height });
    }
    const ref = path.match(/^\/refs\/(ref_[\w-]+)$/);
    if (ref) {
      const o = await this.env.BLOBS.get(`projects/${this.projectId}/refs/${ref[1]}.png`);
      return o ? new Response(o.body, { headers: { "content-type": "image/png" } }) : new Response("not found", { status: 404 });
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  // ---------- RPC for the MCP endpoint ----------

  async mcpTool(projectId: string, userId: string, name: string, input: unknown): Promise<ToolResult> {
    this.ensureProject(projectId);
    const host = this.host(`mcp:${userId}`, (ev) => this.broadcast({ t: "agent", runId: `mcp:${userId}`, ev }));
    return executeTool(allTools, host, name, input);
  }

  // ---------- WebSocket ----------

  private att(ws: WebSocket) {
    return ws.deserializeAttachment() as Attachment;
  }
  private send(ws: WebSocket, m: S2C) {
    try {
      ws.send(JSON.stringify(m));
    } catch {
      /* closed */
    }
  }
  private broadcast(m: S2C, except?: WebSocket) {
    const s = JSON.stringify(m);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try {
        ws.send(s);
      } catch {
        /* closed */
      }
    }
  }
  private peers(): Peer[] {
    const ps: Peer[] = this.ctx.getWebSockets().map((ws) => {
      const a = this.att(ws);
      return { id: a.peerId, label: a.userId, ...(a.cursor ? { cursor: a.cursor } : {}) };
    });
    if (this.run?.status === "running" && this.agentCursor) ps.push({ id: "agent", label: "Claude", cursor: this.agentCursor, isAgent: true });
    return ps;
  }
  private broadcastOps(ops: BroadcastOp[], except?: WebSocket) {
    if (ops.length) this.broadcast({ t: "ops", from: ops[0]!.seq - 1, ops }, except);
  }

  override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const m = typeof raw === "string" ? parseC2S(raw) : null;
    if (!m) return this.send(ws, { t: "reject", cid: "", reason: "invalid message" });
    const a = this.att(ws);
    const author = `user:${a.userId}`;
    switch (m.t) {
      case "hello": {
        this.send(ws, { t: "hello", peerId: a.peerId, userId: a.userId, role: a.role, agent: this.run ? { runId: this.run.id, status: this.run.status } : null });
        const ops = m.lastSeq !== null ? this.core.opsSince(m.lastSeq) : null;
        if (ops) this.send(ws, { t: "ops", from: m.lastSeq!, ops });
        else this.send(ws, { t: "snapshot", seq: this.core.seq, url: `data:application/octet-stream;base64,${toBase64(this.core.snapshot())}` });
        return this.broadcast({ t: "presence", peers: this.peers() });
      }
      case "cmd": {
        if (a.role === "viewer") return this.send(ws, { t: "reject", cid: m.cid, reason: "read-only" });
        if (JSON.stringify(m.cmd).length > MAX_CMD_BYTES) return this.send(ws, { t: "reject", cid: m.cid, reason: "command too large; split it" });
        const r = this.core.submit(author, m.cmd);
        if (!r.ok) return this.send(ws, { t: "reject", cid: m.cid, reason: r.reason });
        this.send(ws, { t: "ack", cid: m.cid, seq: r.op.seq });
        this.broadcastOps([r.op], ws);
        return this.afterOps();
      }
      case "undo":
      case "redo": {
        if (a.role === "viewer") return;
        const r = m.t === "undo" ? this.core.undo(author) : this.core.redo(author);
        if (!r.ok) return this.send(ws, { t: "reject", cid: m.t, reason: r.reason });
        this.broadcastOps([r.op]);
        return this.afterOps();
      }
      case "presence": {
        ws.serializeAttachment({ ...a, ...(m.cursor ? { cursor: m.cursor } : {}) } satisfies Attachment);
        return this.broadcast({ t: "presence", peers: this.peers() }, ws);
      }
      case "agent.prompt":
        if (a.role === "viewer") return this.send(ws, { t: "reject", cid: "agent", reason: "read-only" });
        return this.prompt(a.userId, m);
      case "agent.stop":
        if (this.run && this.run.id === m.runId) {
          this.run.stopRequested = true;
          if (this.run.status === "waiting") {
            this.run.status = "stopped";
            this.emit({ k: "status", status: "stopped" });
          }
          this.saveRun();
        }
        return;
      case "agent.undo": {
        if (a.role === "viewer") return;
        this.broadcastOps(this.core.undoAll(`agent:${m.runId}`));
        return this.afterOps();
      }
    }
  }

  override async webSocketClose(ws: WebSocket) {
    ws.close();
    this.broadcast({ t: "presence", peers: this.peers().filter((p) => p.id !== this.att(ws).peerId) });
  }

  private async afterOps() {
    if (this.core.seq - this.snapSeq < SNAPSHOT_EVERY) return;
    const seq = this.core.seq;
    await this.env.BLOBS.put(`projects/${this.projectId}/snap/${seq}.pxl`, this.core.snapshot());
    this.snapSeq = seq;
    this.setMeta("snap_seq", String(seq));
  }

  // ---------- agent ----------

  private emit(ev: AgentEvent) {
    if (this.run) this.broadcast({ t: "agent", runId: this.run.id, ev });
  }

  private async prompt(userId: string, m: Extract<C2S, { t: "agent.prompt" }>) {
    const run = this.run;
    if (run?.status === "running") {
      run.queued.push(m.text);
      return this.saveRun();
    }
    if (run?.status === "waiting" && run.pendingAsk) {
      answerAsk(run, this.messages, m.text);
      this.emit({ k: "status", status: "running" });
      this.saveAll();
      return this.ctx.storage.setAlarm(Date.now());
    }
    if (!this.env.ANTHROPIC_API_KEY) {
      return this.broadcast({ t: "agent", runId: "none", ev: { k: "status", status: "error", message: "ANTHROPIC_API_KEY is not configured on the Worker (apps/worker/.dev.vars)." } });
    }
    // Keep the conversation for follow-ups unless it grew long; the document itself is the memory.
    if (this.messages.length > MAX_HISTORY || (this.messages.at(-1)?.role ?? "assistant") !== "assistant") this.resetConversation();
    const images: { png: string }[] = [];
    for (const att of m.attachments ?? []) {
      const o = await this.env.BLOBS.get(`projects/${this.projectId}/refs/${att.refId}.png`);
      if (o) images.push({ png: toBase64(new Uint8Array(await o.arrayBuffer())) });
    }
    const refsNote = m.attachments?.length ? `\n\n(attached reference ids: ${m.attachments.map((x) => x.refId).join(", ")})` : "";
    this.messages.push(userTurn(m.text + refsNote, m.context, images));
    this.run = newRun(newId("run"), userId, m.text);
    this.checkpoints.clear();
    this.emit({ k: "status", status: "running" });
    this.saveAll();
    await this.ctx.storage.setAlarm(Date.now());
  }

  private resetConversation() {
    this.messages = [];
    this.persistedMessages = 0;
    this.sql.exec("DELETE FROM agent_messages");
  }

  override async alarm() {
    const run = this.run;
    if (!run || run.status !== "running" || !this.env.ANTHROPIC_API_KEY) return;
    await runStep(run, {
      client: anthropicClient(this.env.ANTHROPIC_API_KEY),
      host: this.host(`agent:${run.id}`, (ev) => this.emit(ev)),
      tools: allTools,
      emit: (ev) => this.emit(ev),
      messages: this.messages,
      limits: { maxSteps: Number(this.env.AGENT_MAX_STEPS) || 150, maxCostUsd: Number(this.env.AGENT_MAX_COST_USD) || 5, maxMs: 45 * 60_000 },
      isApiError,
    });
    this.saveAll();
    await this.recordRun(run);
    if (run.status === "running") await this.ctx.storage.setAlarm(Date.now());
    else this.broadcast({ t: "presence", peers: this.peers() });
  }

  private saveRun() {
    if (this.run) this.sql.exec("INSERT OR REPLACE INTO agent_runs (run_id, state, updated_at) VALUES (?, ?, ?)", this.run.id, JSON.stringify(this.run), Date.now());
  }

  /** Messages are append-only; the last (not yet sent) user turn may still gain queued text, so it is rewritten. */
  private saveAll() {
    this.saveRun();
    const from = Math.max(0, this.persistedMessages - 1);
    for (let i = from; i < this.messages.length; i++) {
      const msg = this.messages[i]!;
      this.sql.exec("INSERT OR REPLACE INTO agent_messages (idx, role, content) VALUES (?, ?, ?)", i, msg.role, JSON.stringify(msg.content));
    }
    this.persistedMessages = this.messages.length;
  }

  private async recordRun(run: RunState) {
    try {
      await directoryFor(this.env).recordRun({
        id: run.id,
        project_id: this.projectId,
        user_id: run.userId,
        source: run.source,
        prompt: run.prompt.slice(0, 2000),
        status: run.status,
        steps: run.step,
        input_tokens: run.usage.input,
        output_tokens: run.usage.output,
        cache_read_tokens: run.usage.cacheRead,
        cache_write_tokens: run.usage.cacheWrite,
        cost_usd: run.usage.costUsd,
        finished_at: run.status === "running" || run.status === "waiting" ? null : new Date().toISOString(),
      });
    } catch (e) {
      console.warn("recordRun failed", e);
    }
  }

  /** ToolHost backed by the room: every change is a logged, broadcast, undoable op by `author`. */
  private host(author: string, emit: (ev: AgentEvent) => void): ToolHost {
    const core = this.core;
    const depth = () => core.store.since(0).filter((r) => r.author === author && !r.group && !r.undone).length;
    return {
      doc: core.doc,
      apply: (cmds: Command[], label: string) => {
        if (!cmds.length) return;
        const cmd: Command = cmds.length === 1 ? cmds[0]! : { t: "batch", label, cmds };
        if (JSON.stringify(cmd).length > MAX_CMD_BYTES) throw new CommandError("batch", "change too large for one step; work on smaller regions or fewer frames per call");
        const r = core.submit(author, cmd);
        if (!r.ok) throw new CommandError("batch", r.reason);
        this.broadcastOps([r.op]);
        void this.afterOps();
      },
      checkpoint: (name: string) => {
        const id = `cp_${this.checkpoints.size + 1}_${name.replace(/\W+/g, "-").slice(0, 24)}`;
        this.checkpoints.set(id, depth());
        return id;
      },
      revert: (id: string) => {
        const at = this.checkpoints.get(id);
        if (at === undefined) throw new CommandError("batch", `checkpoint ${id} not found`);
        let n = 0;
        while (depth() > at) {
          const r = core.undo(author);
          if (!r.ok) throw new CommandError("batch", r.reason);
          this.broadcastOps([r.op]);
          n++;
        }
        return n;
      },
      listReferences: () => this.listRefs(),
      getReference: async (refId: string) => {
        const o = await this.env.BLOBS.get(`projects/${this.projectId}/refs/${refId}.png`);
        if (!o) throw new Error(`reference ${refId} not found; call list_references`);
        return decodePng(new Uint8Array(await o.arrayBuffer()));
      },
      setStatus: (text: string) => emit({ k: "progress", text }),
      cursor: (x: number, y: number) => {
        this.agentCursor = [x, y];
        this.broadcast({ t: "presence", peers: this.peers() });
      },
    };
  }

  private async listRefs() {
    const l = await this.env.BLOBS.list({ prefix: `projects/${this.projectId}/refs/`, include: ["customMetadata"] });
    return l.objects.map((o) => ({
      id: o.key.split("/").pop()!.replace(/\.png$/, ""),
      name: o.customMetadata?.name ?? "reference",
      width: Number(o.customMetadata?.width ?? 0),
      height: Number(o.customMetadata?.height ?? 0),
    }));
  }
}
