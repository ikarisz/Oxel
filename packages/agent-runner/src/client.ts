import Anthropic from "@anthropic-ai/sdk";
import type * as B from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { AgentClient } from "./runner";

export interface ClientOptions {
  apiKey: string;
  /** Custom transport. The desktop app routes requests through Rust, which injects the real key. */
  fetch?: typeof fetch;
  baseURL?: string;
}

/** Real client: streams the request and resolves with the final message. */
export function anthropicClient(opts: ClientOptions): AgentClient {
  const client = new Anthropic({
    apiKey: opts.apiKey,
    ...(opts.fetch ? { fetch: opts.fetch, dangerouslyAllowBrowser: true } : {}),
    ...(opts.baseURL ? { baseURL: opts.baseURL } : {}),
  });
  return {
    async stream(params, on) {
      const s = client.beta.messages.stream(params);
      s.on("text", (d) => on.text(d));
      s.on("thinking", (d) => on.thinking(d));
      return s.finalMessage();
    },
  };
}

type OaiMsg = { role: "system" | "user" | "assistant" | "tool"; content?: unknown; tool_call_id?: string; tool_calls?: unknown[] };

function toOpenAiMessages(system: unknown, messages: B.BetaMessageParam[]): OaiMsg[] {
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
      const parts: unknown[] = [];
      for (const b of blocks) {
        if (b.type === "text") parts.push({ type: "text", text: b.text });
        else if (b.type === "image" && b.source.type === "base64") {
          parts.push({ type: "image_url", image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } });
        } else if (b.type === "tool_result") {
          if (parts.length) { out.push({ role: "user", content: parts.splice(0) }); }
          const textParts: string[] = [];
          const imgParts: unknown[] = [];
          const raw = Array.isArray(b.content) ? b.content : typeof b.content === "string" ? [{ type: "text" as const, text: b.content }] : [];
          for (const rc of raw) {
            if (rc.type === "text") textParts.push(rc.text);
            else if (rc.type === "image" && rc.source.type === "base64") {
              imgParts.push({ type: "image_url", image_url: { url: `data:${rc.source.media_type};base64,${rc.source.data}` } });
            }
          }
          out.push({ role: "tool", tool_call_id: b.tool_use_id, content: textParts.join("\n") || (imgParts.length ? "[image]" : "ok") });
          if (imgParts.length) out.push({ role: "user", content: imgParts });
        }
      }
      if (parts.length) out.push({ role: "user", content: parts });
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

/** OpenAI-compatible client (OpenAI, Google Gemini OpenAI-compat, OpenRouter) routed via Rust fetch. */
export function openAiCompatClient(opts: ClientOptions & { baseURL: string }): AgentClient {
  const f = opts.fetch ?? fetch;
  const endpoint = `${opts.baseURL.replace(/\/$/, "")}/chat/completions`;
  return {
    async stream(params, on) {
      const tools = (params.tools ?? []).map((t) => {
        const bt = t as B.BetaTool;
        return { type: "function", function: { name: bt.name, description: bt.description ?? "", parameters: bt.input_schema } };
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
      });
      if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
      if (!res.body) throw new Error("Empty response body");

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let text = "";
      let finish = "stop";
      let inputTokens = 0;
      let outputTokens = 0;
      const calls = new Map<number, { id: string; name: string; args: string }>();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (payload === "[DONE]") continue;
          let chunk: {
            usage?: { prompt_tokens?: number; completion_tokens?: number };
            choices?: { finish_reason?: string | null; delta?: { content?: string; reasoning_content?: string; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[];
          };
          try { chunk = JSON.parse(payload); } catch { continue; }
          if (chunk.usage) {
            inputTokens = chunk.usage.prompt_tokens ?? inputTokens;
            outputTokens = chunk.usage.completion_tokens ?? outputTokens;
          }
          const ch = chunk.choices?.[0];
          if (!ch) continue;
          if (ch.finish_reason) finish = ch.finish_reason;
          const d = ch.delta;
          if (!d) continue;
          if (d.reasoning_content) on.thinking(d.reasoning_content);
          if (d.content) { text += d.content; on.text(d.content); }
          for (const tc of d.tool_calls ?? []) {
            const idx = tc.index ?? 0;
            const cur = calls.get(idx) ?? { id: tc.id || `call_${idx}_${Date.now()}`, name: "", args: "" };
            if (tc.id) cur.id = tc.id;
            if (tc.function?.name) cur.name += tc.function.name;
            if (tc.function?.arguments) cur.args += tc.function.arguments;
            calls.set(idx, cur);
          }
        }
      }

      const content: B.BetaContentBlock[] = [];
      if (text) content.push({ type: "text", text, citations: null });
      for (const [, c] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
        let input: Record<string, unknown> = {};
        try { input = JSON.parse(c.args || "{}"); } catch { input = {}; }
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
        usage: { input_tokens: inputTokens, output_tokens: outputTokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      } as unknown as B.BetaMessage;
    },
  };
}

export const isApiError = (e: unknown) => e instanceof Anthropic.APIError;
