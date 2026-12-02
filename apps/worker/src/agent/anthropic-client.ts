import Anthropic from "@anthropic-ai/sdk";
import type { AgentClient } from "./runner";

/** Real client: streams the request and resolves with the final message. Worker-side only (API key). */
export function anthropicClient(apiKey: string): AgentClient {
  const client = new Anthropic({ apiKey });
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
