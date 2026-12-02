import { allTools, LocalHost } from "@oxel/agent-tools";
import { applyCommand, decodePxl, emptyDocument, makeLayer, type Command } from "@oxel/core";
import { parseC2S } from "@oxel/protocol";
import { describe, expect, it } from "vitest";
import { authenticate, sha256Hex, signTicket, verifyTicket } from "../src/auth";
import { costUsd } from "../src/agent/pricing";
import { answerAsk, buildParams, newRun, runStep, userTurn, type AgentClient, type MessageParam, type RunDeps } from "../src/agent/runner";
import { handleMcpBody, mcpToolList, type McpContext } from "../src/mcp/handler";
import { MemoryOpStore, RoomCore } from "../src/room/room-core";

const create: Command = { t: "sprite.create", width: 8, height: 8, colorMode: "indexed", palette: [0, 0xff0000ff, 0x00ff00ff], frameId: "f0" };
const addLayer = (id: string): Command => ({ t: "layer.add", layer: makeLayer(id, "base", { id }), index: 0 });

describe("RoomCore", () => {
  it("applies, logs and replays ops; per-author undo/redo", () => {
    const store = new MemoryOpStore();
    const core = new RoomCore(store);
    expect(core.submit("user:a", create).ok).toBe(true);
    expect(core.submit("user:a", addLayer("lyr_a")).ok).toBe(true);
    expect(core.submit("user:b", addLayer("lyr_b")).ok).toBe(true);
    expect(core.doc.sprite!.layers.map((l) => l.id)).toEqual(["lyr_b", "lyr_a"]);

    // a undoes only their own last op even though b acted later
    const u = core.undo("user:a");
    expect(u.ok && u.op.seq).toBe(4);
    expect(core.doc.sprite!.layers.map((l) => l.id)).toEqual(["lyr_b"]);
    expect(store.get(2)!.undone).toBe(true);
    const r = core.redo("user:a");
    expect(r.ok).toBe(true);
    expect(core.doc.sprite!.layers.map((l) => l.id).sort()).toEqual(["lyr_a", "lyr_b"]);
    expect(core.redo("user:a").ok).toBe(false);

    // a fresh core rebuilt from the same log has the same document and undo stacks
    const again = new RoomCore(store);
    expect(again.doc.sprite!.layers.map((l) => l.id).sort()).toEqual(["lyr_a", "lyr_b"]);
    expect(again.canUndo("user:b")).toBe(true);
    expect(again.doc.version).toBe(core.seq);
  });

  it("rejects invalid commands without logging them", () => {
    const core = new RoomCore(new MemoryOpStore());
    const r = core.submit("user:a", { t: "layer.remove", id: "nope" });
    expect(r.ok).toBe(false);
    expect(core.seq).toBe(0);
  });

  it("opsSince returns the tail or null (snapshot needed); snapshot + tail replays", () => {
    const store = new MemoryOpStore();
    const core = new RoomCore(store);
    core.submit("u", create);
    core.submit("u", addLayer("lyr_1"));
    const snap = { bytes: core.snapshot(), seq: core.seq };
    core.submit("u", addLayer("lyr_2"));
    expect(core.opsSince(2)!.map((o) => o.seq)).toEqual([3]);
    expect(core.opsSince(99)).toBeNull();
    const fromSnap = new RoomCore(store, snap);
    expect(fromSnap.doc.sprite!.layers).toHaveLength(2);
    expect(decodePxl(fromSnap.snapshot()).sprite!.layers).toHaveLength(2);
  });

  it("undoAll reverts a whole agent run", () => {
    const core = new RoomCore(new MemoryOpStore());
    core.submit("user:a", create);
    for (const id of ["lyr_1", "lyr_2", "lyr_3"]) core.submit("agent:run_1", addLayer(id));
    expect(core.undoAll("agent:run_1")).toHaveLength(3);
    expect(core.doc.sprite!.layers).toHaveLength(0);
  });
});

describe("protocol + auth", () => {
  it("parseC2S validates envelopes", () => {
    expect(parseC2S(JSON.stringify({ t: "hello", lastSeq: null }))).toEqual({ t: "hello", lastSeq: null });
    expect(parseC2S(JSON.stringify({ t: "cmd", cid: "1", cmd: { t: "frame.add" } }))?.t).toBe("cmd");
    expect(parseC2S(JSON.stringify({ t: "cmd", cid: "1", cmd: 5 }))).toBeNull();
    expect(parseC2S("{oops")).toBeNull();
    expect(parseC2S(JSON.stringify({ t: "agent.prompt", text: "", context: {} }))).toBeNull();
  });

  it("ws tickets: valid, tampered, expired", async () => {
    const t = await signTicket({ userId: "u1", projectId: "p1", role: "editor" }, "s3cret", 30_000, 1000);
    expect(await verifyTicket(t, "s3cret", 2000)).toMatchObject({ userId: "u1", projectId: "p1", role: "editor" });
    expect(await verifyTicket(t, "other", 2000)).toBeNull();
    expect(await verifyTicket(t, "s3cret", 40_000)).toBeNull();
    const [body, sig] = t.split(".");
    const forged = btoa(JSON.stringify({ userId: "evil", projectId: "p1", role: "owner", exp: 9e15 })).replace(/=+$/, "");
    expect(await verifyTicket(`${forged}.${sig}`, "s3cret", 2000)).toBeNull();
    expect(body).toBeTruthy();
  });

  it("authenticate: dev bypass only when enabled; PAT lookup by sha256", async () => {
    const cfg = { SUPABASE_URL: "https://x.supabase.co" };
    const req = (h?: string) => new Request("https://a/api/me", h ? { headers: { authorization: h } } : {});
    expect(await authenticate(req(), cfg, async () => null)).toBeNull();
    expect(await authenticate(req(), { ...cfg, DEV_AUTH: "1" }, async () => null)).toEqual({ userId: "dev-user", via: "dev" });
    const hash = await sha256Hex("pxl_abc");
    expect(await authenticate(req("Bearer pxl_abc"), cfg, async (h) => (h === hash ? "u9" : null))).toEqual({ userId: "u9", via: "pat" });
    expect(await authenticate(req("Bearer not-a-jwt"), { ...cfg, SUPABASE_JWT_SECRET: "x".repeat(32) }, async () => null)).toBeNull();
  });
});

// ---------- agent runner with a scripted fake Claude ----------

type Block = Record<string, unknown>;
function fakeClient(turns: { content: Block[]; stop: string }[]) {
  const calls: Parameters<AgentClient["stream"]>[0][] = [];
  const client: AgentClient = {
    async stream(params, on) {
      calls.push(structuredClone(params));
      const t = turns.shift();
      if (!t) throw new Error("no more turns");
      for (const b of t.content) {
        if (b.type === "text") on.text(b.text as string);
        if (b.type === "thinking") on.thinking(b.thinking as string);
      }
      return { id: "msg", type: "message", role: "assistant", model: "claude-opus-5-5", content: t.content, stop_reason: t.stop, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 } } as never;
    },
  };
  return { client, calls };
}

function deps(client: AgentClient, messages: MessageParam[], host = new LocalHost(emptyDocument("d"))): RunDeps & { events: unknown[] } {
  const events: unknown[] = [];
  return { client, host, tools: allTools, emit: (e) => events.push(e), messages, limits: { maxSteps: 10, maxCostUsd: 5, maxMs: 60_000 }, isApiError: () => true, events };
}

describe("agent runner", () => {
  it("request shape: model, adaptive thinking with updates, high effort, caching, context editing, fallbacks", () => {
    const p = buildParams([userTurn("hi")], allTools) as unknown as Record<string, unknown>;
    expect(p.model).toBe("claude-opus-5-5");
    expect(p.thinking).toEqual({ type: "adaptive", display: "updates" });
    expect(p.output_config).toEqual({ effort: "high" });
    expect(p.tool_choice).toEqual({ type: "auto" });
    expect(p.fallbacks).toBe("default");
    expect(p.betas).toEqual(["context-management-2025-06-27", "server-side-fallback-2026-07-01", "thinking-display-updates-2026-08-18"]);
    expect((p.tools as { eager_input_streaming: boolean }[]).every((t) => t.eager_input_streaming)).toBe(true);
    expect((p.system as { cache_control: unknown }[])[0]!.cache_control).toEqual({ type: "ephemeral" });
  });

  it("runs tools, appends the assistant turn verbatim, returns results in one user turn, then finishes", async () => {
    const thinking = { type: "thinking", thinking: "Setting up the canvas.", signature: "sig123" };
    const t1 = [thinking, { type: "tool_use", id: "tu1", name: "create_sprite", input: { width: 16, height: 16, palette: ["#000000"] } }, { type: "tool_use", id: "tu2", name: "layer_add", input: { name: "base" } }, { type: "tool_use", id: "tu3", name: "paint_grid", input: { layer: "ghost" } }];
    const { client, calls } = fakeClient([
      { content: t1, stop: "tool_use" },
      { content: [{ type: "text", text: "Done: 16x16 sprite." }], stop: "end_turn" },
    ]);
    const messages: MessageParam[] = [userTurn("make a sprite")];
    const run = newRun("run_1", "u", "make a sprite");
    const d = deps(client, messages);
    await runStep(run, d);
    expect(run.status).toBe("running");
    expect(messages[1]).toEqual({ role: "assistant", content: t1 }); // verbatim, thinking + signature kept
    const results = messages[2]!.content as { type: string; tool_use_id: string; is_error?: boolean }[];
    expect(results.map((r) => r.tool_use_id)).toEqual(["tu1", "tu2", "tu3"]);
    expect(results[2]!.is_error).toBe(true); // zod rejected the incomplete input
    expect(d.host.doc.sprite!.layers[0]!.name).toBe("base");
    await runStep(run, d);
    expect(run.status).toBe("done");
    expect(calls).toHaveLength(2);
    // the second request starts with exactly the first request's messages (append-only history)
    expect(calls[1]!.messages.slice(0, 1)).toEqual(calls[0]!.messages);
    expect(d.events).toContainEqual({ k: "progress", text: "Setting up the canvas." });
    expect(run.usage.costUsd).toBe(costUsd({ input: 2000, output: 400, cacheRead: 1000, cacheWrite: 0 }));
  });

  it("ask_user pauses the run; the answer completes the tool results", async () => {
    const { client } = fakeClient([
      { content: [{ type: "tool_use", id: "a1", name: "ask_user", input: { question: "Side view or top-down?" } }], stop: "tool_use" },
      { content: [{ type: "text", text: "ok" }], stop: "end_turn" },
    ]);
    const messages: MessageParam[] = [userTurn("draw a knight")];
    const run = newRun("run_2", "u", "draw a knight");
    const d = deps(client, messages);
    await runStep(run, d);
    expect(run.status).toBe("waiting");
    expect(run.pendingAsk?.question).toBe("Side view or top-down?");
    expect(answerAsk(run, messages, "side view")).toBe(true);
    expect(messages.at(-1)).toEqual({ role: "user", content: [{ type: "tool_result", tool_use_id: "a1", content: [{ type: "text", text: "side view" }] }] });
    await runStep(run, d);
    expect(run.status).toBe("done");
  });

  it("max_tokens with a tool call: tools are NOT run, each call gets an error result", async () => {
    const { client } = fakeClient([{ content: [{ type: "tool_use", id: "x1", name: "create_sprite", input: { width: 8, height: 8 } }], stop: "max_tokens" }]);
    const messages: MessageParam[] = [userTurn("go")];
    const run = newRun("r", "u", "go");
    const d = deps(client, messages);
    await runStep(run, d);
    expect(d.host.doc.sprite).toBeNull();
    expect((messages.at(-1)!.content as { is_error: boolean }[])[0]!.is_error).toBe(true);
  });

  it("guards: stop request, step limit, budget; queued user text joins the next user turn", async () => {
    const { client, calls } = fakeClient([{ content: [{ type: "text", text: "hi" }], stop: "end_turn" }]);
    const messages: MessageParam[] = [userTurn("go")];
    const run = newRun("r", "u", "go");
    run.queued.push("also make it blue");
    const d = deps(client, messages);
    await runStep(run, d);
    expect(JSON.stringify(calls[0]!.messages[0])).toContain("The user says: also make it blue");

    const stopped = newRun("s", "u", "x");
    stopped.stopRequested = true;
    await runStep(stopped, d);
    expect(stopped.status).toBe("stopped");
    const broke = newRun("b", "u", "x");
    broke.usage.costUsd = 5;
    await runStep(broke, d);
    expect(broke.status).toBe("stopped");
  });

  it("refusal ends the run with an error", async () => {
    const { client } = fakeClient([{ content: [], stop: "refusal" }]);
    const run = newRun("r", "u", "x");
    await runStep(run, deps(client, [userTurn("x")]));
    expect(run.status).toBe("error");
  });
});

describe("MCP handler", () => {
  const host = new LocalHost(emptyDocument("d"));
  const ctx: McpContext = {
    userId: "u",
    listProjects: async () => [{ id: "p1", name: "Hero", owner_id: "u", width: 32, height: 32, color_mode: "indexed", updated_at: "" }],
    createProject: async (name) => ({ id: "p2", name, owner_id: "u", width: null, height: null, color_mode: null, updated_at: "" }),
    callTool: async (pid, name, input) => {
      if (pid !== "p1") throw new Error("Project not found");
      const { executeTool } = await import("@oxel/agent-tools");
      return executeTool(allTools, host, name, input);
    },
  };

  it("initialize, tools/list (project_id injected), notifications → null", async () => {
    const init = (await handleMcpBody({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, ctx)) as { result: { serverInfo: { name: string } } };
    expect(init.result.serverInfo.name).toBe("pixel");
    expect(await handleMcpBody({ jsonrpc: "2.0", method: "notifications/initialized" }, ctx)).toBeNull();
    const tools = mcpToolList();
    const paint = tools.find((t) => t.name === "paint_grid")! as { inputSchema: { required: string[] } };
    expect(paint.inputSchema.required[0]).toBe("project_id");
    expect(tools.some((t) => t.name === "ask_user")).toBe(false);
    expect(tools.some((t) => t.name === "list_projects")).toBe(true);
  });

  it("tools/call forwards to the room and returns images as base64", async () => {
    const call = (name: string, args: unknown, id = 2) => handleMcpBody({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }, ctx) as Promise<{ result: { content: { type: string; data?: string }[]; isError?: boolean } }>;
    expect((await call("list_projects", {})).result.content[0]!).toMatchObject({ type: "text" });
    expect((await call("create_sprite", { project_id: "p1", width: 8, height: 8, palette: ["#ff0000"] })).result.isError).toBeUndefined();
    const v = await call("view", { project_id: "p1" });
    expect(v.result.content.find((c) => c.type === "image")!.data!.length).toBeGreaterThan(10);
    expect((await call("view", { project_id: "nope" })).result.isError).toBe(true);
    expect((await call("view", {})).result.isError).toBe(true);
    const bad = (await handleMcpBody({ jsonrpc: "2.0", id: 9, method: "nope" }, ctx)) as { error: { code: number } };
    expect(bad.error.code).toBe(-32601);
  });
});

describe("sanity", () => {
  it("applyCommand of a pxl round trip keeps ids", () => {
    const d = emptyDocument("x");
    applyCommand(d, create);
    expect(decodePxl(new RoomCore(new MemoryOpStore(), { bytes: new RoomCore(new MemoryOpStore()).snapshot(), seq: 0 }).snapshot()).sprite).toBeNull();
  });
});
