import Anthropic from "@anthropic-ai/sdk";
import type * as B from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { AgentClient } from "./runner";

export interface ClientOptions {
  apiKey: string;
  /** Custom transport. The desktop app routes requests through Rust, which injects the real key. */
  fetch?: typeof fetch;
  baseURL?: string;
}

/** HTTP API error returned by non-Anthropic providers (OpenAI / Gemini / OpenRouter). */
export class HttpApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpApiError";
  }
}

/** Sentinel key injected when an OpenAI-compatible stream emits malformed tool JSON arguments. */
export const MALFORMED_TOOL_KEY = "__oxelMalformedJson" as const;

export interface MalformedToolInput {
  [MALFORMED_TOOL_KEY]: true;
  error: string;
  raw: string;
}

export function isMalformedToolInput(v: unknown): v is MalformedToolInput {
  return Boolean(v && typeof v === "object" && (v as Record<string, unknown>)[MALFORMED_TOOL_KEY] === true);
}

/** Real client: streams the request and resolves with the final message. */
export function anthropicClient(opts: ClientOptions): AgentClient {
  const client = new Anthropic({
    apiKey: opts.apiKey,
    ...(opts.fetch ? { fetch: opts.fetch, dangerouslyAllowBrowser: true } : {}),
    ...(opts.baseURL ? { baseURL: opts.baseURL } : {}),
  });
  return {
    async stream(params, on, signal) {
      const s = client.beta.messages.stream(params, signal ? { signal } : undefined);
      s.on("text", (d) => on.text(d));
      s.on("thinking", (d) => on.thinking(d));
      return s.finalMessage();
    },
  };
}

export type OaiMsg = { role: "system" | "user" | "assistant" | "tool"; content?: unknown; tool_call_id?: string; tool_calls?: unknown[] };

/**
 * Convert Anthropic-format conversation messages into valid OpenAI/Gemini chat-completions messages.
 * All consecutive `tool_result` blocks are emitted as contiguous `role: "tool"` messages FIRST,
 * and any attached images are batched into a single `role: "user"` message AFTER all tool results
 * (preventing HTTP 400 invalid message sequence on parallel tool calls).
 */
export function toOpenAiMessages(system: unknown, messages: B.BetaMessageParam[]): OaiMsg[] {
  const out: OaiMsg[] = [];
  if (typeof system === "string") out.push({ role: "system", content: system });
  else if (Array.isArray(system)) {
    const text = system.map((b) => (b && typeof b === "object" && "text" in b ? String((b as { text: unknown }).text) : "")).filter(Boolean).join("\n\n");
    if (text) out.push({ role: "system", content: text });
  }
  for (const m of messages) {
    if (typeof m.content === "string") {
      out.push({ role: m.role, content: m.content });
      continue;
    }
    const blocks = m.content ?? [];
    if (m.role === "user") {
      const preParts: unknown[] = [];
      const postParts: unknown[] = [];
      const toolMsgs: OaiMsg[] = [];
      let sawTool = false;

      for (const b of blocks) {
        if (b.type === "tool_result") {
          if (!sawTool && preParts.length) {
            out.push({ role: "user", content: preParts.splice(0) });
          }
          sawTool = true;
          const textParts: string[] = [];
          const raw = Array.isArray(b.content) ? b.content : typeof b.content === "string" ? [{ type: "text" as const, text: b.content }] : [];
          let imgCount = 0;
          for (const rc of raw) {
            if (rc.type === "text") textParts.push(rc.text);
            else if (rc.type === "image" && rc.source.type === "base64") {
              imgCount++;
              postParts.push({ type: "image_url", image_url: { url: `data:${rc.source.media_type};base64,${rc.source.data}` } });
            }
          }
          toolMsgs.push({
            role: "tool",
            tool_call_id: b.tool_use_id,
            content: textParts.join("\n") || (imgCount ? `[${imgCount} image(s) attached below]` : "ok"),
          });
        } else if (b.type === "text") {
          (sawTool ? postParts : preParts).push({ type: "text", text: b.text });
        } else if (b.type === "image" && b.source.type === "base64") {
          (sawTool ? postParts : preParts).push({ type: "image_url", image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } });
        }
      }
      if (preParts.length) out.push({ role: "user", content: preParts });
      if (toolMsgs.length) out.push(...toolMsgs);
      if (postParts.length) out.push({ role: "user", content: postParts });
    } else {
      let text = "";
      const tool_calls: unknown[] = [];
      for (const b of blocks) {
        if (b.type === "text") text += b.text;
        else if (b.type === "tool_use") {
          tool_calls.push({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } });
        }
      }
      out.push({ role: "assistant", content: text || null, ...(tool_calls.length ? { tool_calls } : {}) });
    }
  }
  return out;
}

/**
 * Sanitize Zod v4 JSON Schema for OpenAI, Gemini OpenAI-compat, and OpenRouter endpoints:
 * - Converts `prefixItems` + `items: false` tuples into standard `items` + `minItems`/`maxItems`
 * - Removes `propertyNames` (rejected by Gemini with HTTP 400) and `$schema`
 * - Converts `oneOf` to `anyOf`
 */
export function sanitizeSchemaForOpenAi(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(sanitizeSchemaForOpenAi);
  if (!node || typeof node !== "object") return node;
  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === "$schema" || k === "propertyNames") continue;
    if (k === "prefixItems" && Array.isArray(v)) {
      const sanitized = v.map(sanitizeSchemaForOpenAi);
      const types = new Set(sanitized.map((x) => (x && typeof x === "object" ? (x as { type?: unknown }).type : undefined)));
      out.items = types.size === 1 && sanitized[0] ? sanitized[0] : { anyOf: sanitized };
      if (out.minItems === undefined) out.minItems = v.length;
      if (out.maxItems === undefined) out.maxItems = v.length;
      continue;
    }
    if (k === "items" && v === false && Array.isArray(src.prefixItems)) continue;
    if (k === "oneOf" && Array.isArray(v)) {
      out.anyOf = v.map(sanitizeSchemaForOpenAi);
      continue;
    }
    out[k] = sanitizeSchemaForOpenAi(v);
  }
  return out;
}

/** OpenAI-compatible client (OpenAI, Google Gemini OpenAI-compat, OpenRouter) routed via Rust fetch. */
export function openAiCompatClient(opts: ClientOptions & { baseURL: string }): AgentClient {
  const f = opts.fetch ?? fetch;
  const endpoint = `${opts.baseURL.replace(/\/$/, "")}/chat/completions`;
  return {
    async stream(params, on, signal) {
      const tools = (params.tools ?? []).map((t) => {
        const bt = t as B.BetaTool;
        return {
          type: "function",
          function: {
            name: bt.name,
            description: bt.description ?? "",
            parameters: sanitizeSchemaForOpenAi(bt.input_schema),
          },
        };
      });
      const res = await f(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${opts.apiKey}` },
        body: JSON.stringify({
          model: params.model,
          messages: toOpenAiMessages(params.system, params.messages),
          ...(tools.length ? { tools, tool_choice: "auto" } : {}),
          stream: true,
          stream_options: { include_usage: true },
        }),
        ...(signal ? { signal } : {}),
      });
      if (!res.ok) throw new HttpApiError(res.status, `${res.status} ${await res.text()}`);
      if (!res.body) throw new Error("Empty response body");

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let text = "";
      let finish = "stop";
      let inputTokens = 0;
      let outputTokens = 0;
      let cachedTokens = 0;
      const calls = new Map<number, { id: string; name: string; args: string }>();

      const processLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) return;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") return;
        let chunk: {
          usage?: {
            prompt_tokens?: number;
            completion_tokens?: number;
            cached_tokens?: number;
            prompt_tokens_details?: { cached_tokens?: number };
          };
          choices?: {
            finish_reason?: string | null;
            delta?: {
              content?: string;
              reasoning_content?: string;
              tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[];
            };
          }[];
        };
        try {
          chunk = JSON.parse(payload);
        } catch {
          return;
        }
        if (chunk.usage) {
          inputTokens = chunk.usage.prompt_tokens ?? inputTokens;
          outputTokens = chunk.usage.completion_tokens ?? outputTokens;
          cachedTokens = chunk.usage.prompt_tokens_details?.cached_tokens ?? chunk.usage.cached_tokens ?? cachedTokens;
        }
        const ch = chunk.choices?.[0];
        if (!ch) return;
        if (ch.finish_reason) finish = ch.finish_reason;
        const d = ch.delta;
        if (!d) return;
        if (d.reasoning_content) on.thinking(d.reasoning_content);
        if (d.content) {
          text += d.content;
          on.text(d.content);
        }
        for (const tc of d.tool_calls ?? []) {
          const idx = tc.index ?? 0;
          const cur = calls.get(idx) ?? { id: tc.id || `call_${idx}_${Date.now()}`, name: "", args: "" };
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.name += tc.function.name;
          if (tc.function?.arguments) cur.args += tc.function.arguments;
          calls.set(idx, cur);
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
          processLine(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
        }
      }
      buf += dec.decode();
      if (buf.trim()) processLine(buf);

      const content: B.BetaContentBlock[] = [];
      if (text) content.push({ type: "text", text, citations: null });
      for (const [, c] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
        let input: Record<string, unknown>;
        if (!c.args.trim()) {
          input = {};
        } else {
          try {
            const parsed = JSON.parse(c.args);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              input = parsed as Record<string, unknown>;
            } else {
              input = { [MALFORMED_TOOL_KEY]: true, error: "Tool arguments must be a JSON object.", raw: c.args.slice(0, 400) };
            }
          } catch (err) {
            input = {
              [MALFORMED_TOOL_KEY]: true,
              error: err instanceof Error ? err.message : String(err),
              raw: c.args.slice(0, 400),
            };
          }
        }
        content.push({ type: "tool_use", id: c.id, name: c.name, input } as B.BetaToolUseBlock);
      }
      const stop_reason = calls.size > 0 || finish === "tool_calls" ? "tool_use" : finish === "length" ? "max_tokens" : "end_turn";
      return {
        id: `msg_${Date.now()}`,
        type: "message",
        role: "assistant",
        model: params.model,
        content,
        stop_reason,
        stop_sequence: null,
        usage: {
          input_tokens: inputTokens,
          output_tokens: outputTokens,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: cachedTokens,
        },
      } as unknown as B.BetaMessage;
    },
  };
}

/** True for non-retryable API errors (Anthropic APIError or non-retryable 4xx HTTP errors like 400/401/403/404/422). */
export const isApiError = (e: unknown): boolean =>
  e instanceof Anthropic.APIError || (e instanceof HttpApiError && e.status >= 400 && e.status < 500 && e.status !== 429);
