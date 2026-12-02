import { allTools } from "@oxel/agent-tools";
import { anthropicClient, answerAsk, isApiError, newRun, runStep, userTurn, type AgentClient, type MessageParam, type RunState } from "@oxel/agent-runner";
import type { UiContext } from "@oxel/protocol";
import { claudeFetch, native } from "./native";
import type { Session } from "./session";
import { useStore } from "./store";

const LIMITS = { maxSteps: 150, maxCostUsd: 5, maxMs: 45 * 60_000 };

/**
 * The in-app agent. Runs the same runner as before, now in the app: history is append-only
 * per document (AGENTS.md rule 5), requests go through Rust which holds the API key.
 */
class AgentController {
  private messages: MessageParam[] = [];
  private state: RunState | null = null;
  private session: Session | null = null;
  private client: AgentClient | null = null;

  /** Fresh conversation for a newly opened document. */
  reset(session: Session | null) {
    if (this.state?.status === "running") this.state.stopRequested = true;
    this.session = session;
    this.messages = [];
    this.state = null;
  }

  get busy() {
    return this.state?.status === "running";
  }

  async prompt(text: string, context: UiContext) {
    const store = useStore.getState();
    const session = store.session;
    if (!session) return;
    if (session !== this.session) this.reset(session);
    if (!native) return store.pushChat({ kind: "status", tone: "error", text: "Claude runs inside the Oxel desktop app (pnpm app)" });
    if (!store.hasKey) return store.set({ settingsOpen: true, status: "Add your Anthropic API key to use Claude" });

    const refs = session.refs.splice(0);
    store.pushChat({ kind: "user", text, ...(refs.length ? { refs: refs.length } : {}) });
    if (this.state?.status === "running") {
      this.state.queued.push(text);
      return;
    }
    if (this.state?.status === "waiting" && answerAsk(this.state, this.messages, text)) return this.loop();

    const ctx = refs.length ? `${text}\n\n[attached references: ${refs.map((r) => `${r.id} "${r.name}" ${r.image.width}x${r.image.height}`).join(", ")}]` : text;
    session.refs.push(...refs); // keep them available to list_references / pixelize_reference
    this.messages.push(userTurn(ctx, context, refs.map((r) => ({ png: r.png }))));
    this.state = newRun(`run_${Date.now().toString(36)}`, "local", text);
    useStore.setState((s) => ({ agent: { ...s.agent, startDepth: session.undoDepth } }));
    store.agentEvent({ k: "status", status: "running" });
    return this.loop();
  }

  stop() {
    if (this.state) this.state.stopRequested = true;
  }

  private async loop() {
    const state = this.state!;
    const session = this.session!;
    this.client ??= anthropicClient({ apiKey: "keychain", fetch: claudeFetch });
    const deps = {
      client: this.client,
      host: session.host(true),
      tools: allTools,
      emit: (ev: Parameters<ReturnType<typeof useStore.getState>["agentEvent"]>[0]) => useStore.getState().agentEvent(ev),
      messages: this.messages,
      limits: LIMITS,
      isApiError,
    };
    while (state.status === "running" && this.state === state) await runStep(state, deps);
  }
}

export const agent = new AgentController();
