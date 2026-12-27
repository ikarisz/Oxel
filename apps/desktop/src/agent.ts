import { allTools } from "@oxel/agent-tools";
import {
  anthropicClient,
  answerAsk,
  isApiError,
  newRun,
  openAiCompatClient,
  runStep,
  userTurn,
  type AgentClient,
  type MessageParam,
  type RunState,
} from "@oxel/agent-runner";
import type { UiContext } from "@oxel/protocol";
import { claudeFetch, native, type Provider } from "./native";
import type { Session } from "./session";
import { useStore } from "./store";

const LIMITS = { maxSteps: 150, maxCostUsd: 5, maxMs: 45 * 60_000 };

const PROVIDER_BASE: Record<Exclude<Provider, "anthropic">, string> = {
  openai: "https://api.openai.com/v1",
  google: "https://generativelanguage.googleapis.com/v1beta/openai",
  openrouter: "https://openrouter.ai/api/v1",
};

/**
 * The in-app agent. History is append-only per document (AGENTS.md rule 5); requests go
 * through Rust which holds the API key and supports AbortSignal cancellation.
 */
class AgentController {
  private messages: MessageParam[] = [];
  private state: RunState | null = null;
  private session: Session | null = null;
  private client: AgentClient | null = null;
  private clientProvider: Provider | null = null;
  private abortCtrl: AbortController | null = null;

  /** Fresh conversation for a newly opened document. */
  reset(session: Session | null) {
    if (this.state?.status === "running") this.state.stopRequested = true;
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.session = session;
    this.messages = [];
    this.state = null;
  }

  get busy() {
    return this.state?.status === "running";
  }

  async prompt(text: string, context: UiContext): Promise<boolean> {
    const store = useStore.getState();
    const session = store.session;
    if (!session) return false;
    if (session !== this.session) this.reset(session);
    if (!native) {
      store.pushChat({ kind: "status", tone: "error", text: "In-app AI runs inside the Oxel desktop app (pnpm app)" });
      return false;
    }
    if (!store.hasKey) {
      store.set({ byokOpen: true, status: "Add your BYOK API key to run AI in-app" });
      return false;
    }

    // Only collect newly attached refs that haven't been sent to the model yet.
    // Never splice session.refs so list_references / pixelize_reference always keep access
    // and queued/waiting messages never lose newly attached references.
    const unsentRefs = session.refs.filter((r) => !session.sentRefIds.has(r.id));

    store.pushChat({ kind: "user", text, ...(unsentRefs.length ? { refs: unsentRefs.length } : {}) });

    const refNote = unsentRefs.length
      ? `\n[attached references: ${unsentRefs.map((r) => `${r.id} "${r.name}" ${r.image.width}x${r.image.height}`).join(", ")}]`
      : "";

    if (this.state?.status === "running") {
      for (const r of unsentRefs) session.sentRefIds.add(r.id);
      this.state.queued.push(text + refNote);
      return true;
    }

    if (this.state?.status === "waiting" && answerAsk(this.state, this.messages, text + refNote)) {
      for (const r of unsentRefs) session.sentRefIds.add(r.id);
      void this.loop();
      return true;
    }

    const ctx = unsentRefs.length
      ? `${text}\n\n[attached references: ${unsentRefs.map((r) => `${r.id} "${r.name}" ${r.image.width}x${r.image.height}`).join(", ")}]`
      : text;
    for (const r of unsentRefs) session.sentRefIds.add(r.id);

    this.messages.push(userTurn(ctx, context, unsentRefs.map((r) => ({ png: r.png }))));
    this.state = newRun(`run_${Date.now().toString(36)}`, "local", text);
    useStore.setState((s) => ({ agent: { ...s.agent, startDepth: session.currentSeq } }));
    store.agentEvent({ k: "status", status: "running" });
    void this.loop();
    return true;
  }

  stop() {
    if (this.state) this.state.stopRequested = true;
    this.abortCtrl?.abort();
  }

  private async loop() {
    const state = this.state!;
    const session = this.session!;
    const { provider, model } = useStore.getState();
    const p: Provider = provider ?? "anthropic";

    this.abortCtrl?.abort();
    const ac = new AbortController();
    this.abortCtrl = ac;

    const boundFetch: typeof fetch = (input, init) => {
      const mergedSignal = init?.signal
        ? AbortSignal.any([init.signal, ac.signal])
        : ac.signal;
      return claudeFetch(input, { ...init, signal: mergedSignal });
    };

    // Rebuild client with the current run's AbortController bound to fetch.
    this.clientProvider = p;
    this.client =
      p === "anthropic"
        ? anthropicClient({ apiKey: "keychain", fetch: boundFetch })
        : openAiCompatClient({ apiKey: "keychain", fetch: boundFetch, baseURL: PROVIDER_BASE[p] });

    const deps = {
      client: this.client,
      host: session.host(true),
      tools: allTools,
      emit: (ev: Parameters<ReturnType<typeof useStore.getState>["agentEvent"]>[0]) => useStore.getState().agentEvent(ev),
      messages: this.messages,
      limits: LIMITS,
      isApiError: (e: unknown) => {
        if (isApiError(e)) return true;
        if (e instanceof Error && (e.name === "AbortError" || /\b40[0134]\b/.test(e.message))) return true;
        return false;
      },
      model,
    };

    try {
      while (state.status === "running" && this.state === state && !ac.signal.aborted) {
        await runStep(state, deps);
      }
      if (ac.signal.aborted && state.status === "running") {
        state.status = "stopped";
        useStore.getState().agentEvent({ k: "status", status: "stopped", message: "Stopped" });
      }
    } catch (err) {
      if (ac.signal.aborted) {
        state.status = "stopped";
        useStore.getState().agentEvent({ k: "status", status: "stopped", message: "Stopped" });
      } else {
        state.status = "error";
        useStore.getState().agentEvent({ k: "status", status: "error", message: String(err) });
      }
    } finally {
      if (this.abortCtrl === ac) this.abortCtrl = null;
    }
  }
}

export const agent = new AgentController();
