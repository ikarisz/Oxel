import Anthropic from "@anthropic-ai/sdk";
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

export const isApiError = (e: unknown) => e instanceof Anthropic.APIError;
