import { ASK_USER, executeTool, SYSTEM_PROMPT, toAnthropicContent, toAnthropicTools, type ToolDef, type ToolHost } from "@oxel/agent-tools";
import type { AgentEvent, UiContext } from "@oxel/protocol";
import { costUsd } from "./pricing";

import type * as B from "@anthropic-ai/sdk/resources/beta/messages/messages";
export type MessageParam = B.BetaMessageParam;
export type StreamParams = B.MessageCreateParamsNonStreaming;

export const MODEL = "claude-opus-5-5";
export const BETAS = ["context-management-2025-06-27", "server-side-fallback-2026-07-01", "thinking-display-updates-2026-08-18"];

/** The one call the runner makes. Real implementation: anthropic-client.ts; tests pass a fake. */
export interface AgentClient {
  stream(params: StreamParams, on: { text(delta: string): void; thinking(delta: string): void }): Promise<B.BetaMessage>;
}

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  costUsd: number;
}

export type RunStatus = "running" | "waiting" | "done" | "stopped" | "error";

export interface RunState {
  id: string;
  userId: string;
  source: "app" | "mcp";
  prompt: string;
  status: RunStatus;
  step: number;
  startedAt: number;
  usage: Usage;
  stopRequested: boolean;
  /** Tool results waiting for the user's answer to ask_user. */
  pendingAsk?: { toolUseId: string; question: string; results: B.BetaToolResultBlockParam[] };
  /** User messages that arrived while the model was working; appended to the next user turn. */
  queued: string[];
  retries: number;
  error?: string;
}

export interface RunDeps {
  client: AgentClient;
  host: ToolHost;
  tools: ToolDef[];
  emit(ev: AgentEvent): void;
  /** Conversation history for the project, append-only. */
  messages: MessageParam[];
  limits: { maxSteps: number; maxCostUsd: number; maxMs: number };
  isApiError(e: unknown): boolean;
  model?: string;
  now?: () => number;
}

export function buildParams(messages: MessageParam[], tools: ToolDef[], model = MODEL): StreamParams {
  return {
    model,
    max_tokens: 64000,
    thinking: { type: "adaptive", display: "updates" },
    output_config: { effort: "high" },
    system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    // Tools precede the system prompt in the cached prefix, so the system marker covers them.
    tools: toAnthropicTools(tools).map((t) => ({ ...t, input_schema: t.input_schema as B.BetaTool.InputSchema, eager_input_streaming: true })),
    tool_choice: { type: "auto" },
    messages,
    cache_control: { type: "ephemeral" }, // automatic breakpoint on the growing conversation tail
    context_management: { edits: [{ type: "clear_tool_uses_20250919" }] },
    fallbacks: "default",
    betas: BETAS,
  } as StreamParams;
}

/** Build the user turn for a new prompt (UI context + optional reference images first). */
export function userTurn(text: string, context?: UiContext, images: { png: string }[] = []): MessageParam {
  const content: B.BetaContentBlockParam[] = images.map((im) => ({ type: "image", source: { type: "base64", media_type: "image/png", data: im.png } }));
  const ctx = context && Object.keys(context).length ? `\n\n[editor context: ${JSON.stringify(context)}]` : "";
  content.push({ type: "text", text: text + ctx });
  return { role: "user", content };
}

export function newRun(id: string, userId: string, prompt: string, source: "app" | "mcp" = "app", now = Date.now()): RunState {
  return { id, userId, source, prompt, status: "running", step: 0, startedAt: now, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 }, stopRequested: false, queued: [], retries: 0 };
}

/** The user answered ask_user: complete the pending tool results and resume. */
export function answerAsk(state: RunState, messages: MessageParam[], answer: string) {
  const p = state.pendingAsk;
  if (!p) return false;
  const content: B.BetaContentBlockParam[] = [...p.results, { type: "tool_result", tool_use_id: p.toolUseId, content: [{ type: "text", text: answer }] }];
  messages.push({ role: "user", content });
  delete state.pendingAsk;
  state.status = "running";
  return true;
}

const summarize = (input: unknown) => {
  const s = JSON.stringify(input) ?? "";
  return s.length > 120 ? `${s.slice(0, 117)}...` : s;
};

/**
 * One model call + its tool calls (docs/PLAN.md §10.1). Mutates `state` and appends to `deps.messages`.
 * The caller persists both and schedules another step while status === "running".
 */
export async function runStep(state: RunState, deps: RunDeps): Promise<void> {
  const now = deps.now ?? Date.now;
  const { emit, messages } = deps;
  const finish = (status: RunStatus, message?: string) => {
    state.status = status;
    if (message && status === "error") state.error = message;
    emit({ k: "status", status, ...(message ? { message } : {}) });
  };
  if (state.status !== "running") return;
  if (state.stopRequested) return finish("stopped", "stopped by user");
  if (state.step >= deps.limits.maxSteps) return finish("stopped", `step limit (${deps.limits.maxSteps}) reached`);
  if (state.usage.costUsd >= deps.limits.maxCostUsd) return finish("stopped", `budget $${deps.limits.maxCostUsd} reached`);
  if (now() - state.startedAt > deps.limits.maxMs) return finish("stopped", "time limit reached");

  // Messages typed while we were working go into the (not yet sent) last user turn.
  if (state.queued.length) {
    const last = messages.at(-1);
    const extra = state.queued.map((t) => ({ type: "text" as const, text: `The user says: ${t}` }));
    if (last?.role === "user" && Array.isArray(last.content)) last.content.push(...extra);
    else messages.push({ role: "user", content: extra });
    state.queued = [];
  }

  state.step++;
  let msg: B.BetaMessage;
  try {
    msg = await deps.client.stream(buildParams(messages, deps.tools, deps.model), {
      text: (d) => emit({ k: "text", delta: d }),
      thinking: (d) => d.trim() && emit({ k: "progress", text: d }),
    });
    state.retries = 0;
  } catch (e) {
    // Unparseable streamed tool input or a dropped connection: re-issue the same turn (bounded).
    if (!deps.isApiError(e) && state.retries++ < 2) return;
    return finish("error", e instanceof Error ? e.message : String(e));
  }

  const u = msg.usage;
  state.usage.input += u.input_tokens;
  state.usage.output += u.output_tokens;
  state.usage.cacheRead += u.cache_read_input_tokens ?? 0;
  state.usage.cacheWrite += u.cache_creation_input_tokens ?? 0;
  state.usage.costUsd = costUsd(state.usage);
  emit({ k: "usage", inputTokens: state.usage.input, outputTokens: state.usage.output, cacheRead: state.usage.cacheRead, costUsd: state.usage.costUsd });

  // Append the assistant turn exactly as received (thinking blocks included) — never edit history.
  messages.push({ role: "assistant", content: msg.content as B.BetaContentBlockParam[] });

  const toolUses = msg.content.filter((b): b is B.BetaToolUseBlock => b.type === "tool_use");
  switch (msg.stop_reason) {
    case "end_turn":
    case "stop_sequence":
      return finish("done");
    case "pause_turn":
      return; // re-send to continue
    case "refusal":
      return finish("error", "The model declined this request.");
    case "model_context_window_exceeded":
      return finish("error", "Context window exceeded.");
    case "max_tokens":
      if (!toolUses.length) return finish("done", "Output limit reached.");
      // A cut-off tool input may still validate — never run it; answer every call with an error.
      messages.push({ role: "user", content: toolUses.map((t) => ({ type: "tool_result", tool_use_id: t.id, is_error: true, content: [{ type: "text", text: "Your output was cut off before this call finished, so it was not run. Re-issue it with a smaller input." }] })) });
      return;
    case "tool_use":
      break;
    default:
      return finish("done");
  }

  const results: B.BetaToolResultBlockParam[] = [];
  let ask: { id: string; question: string } | null = null;
  for (const t of toolUses) {
    if (t.name === ASK_USER) {
      const q = String((t.input as { question?: unknown })?.question ?? "");
      ask = { id: t.id, question: q };
      continue;
    }
    emit({ k: "tool", id: t.id, name: t.name, summary: summarize(t.input), phase: "start" });
    let r;
    try {
      r = await executeTool(deps.tools, deps.host, t.name, t.input);
    } catch (e) {
      r = { isError: true, content: [{ type: "text" as const, text: `Internal error: ${e instanceof Error ? e.message : String(e)}` }] };
    }
    emit({ k: "tool", id: t.id, name: t.name, summary: summarize(t.input), phase: "end", ok: !r.isError });
    results.push({ type: "tool_result", tool_use_id: t.id, content: toAnthropicContent(r) as B.BetaToolResultBlockParam["content"], ...(r.isError ? { is_error: true } : {}) });
  }
  if (ask) {
    state.pendingAsk = { toolUseId: ask.id, question: ask.question, results };
    emit({ k: "text", delta: `\n\n${ask.question}` });
    return finish("waiting");
  }
  messages.push({ role: "user", content: results });
}
