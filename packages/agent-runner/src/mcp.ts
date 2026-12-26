import { allTools, ASK_USER, executeTool, guide, toMcpTools, type ToolDef, type ToolResult } from "@oxel/agent-tools";
import { toBase64 } from "@oxel/core";

/**
 * MCP JSON-RPC for the desktop app: tools act on the document open in the Oxel window,
 * so the person watching sees an external agent (Claude Code, Claude Desktop…) draw live.
 * Transport-agnostic: the Rust side receives HTTP or stdio and hands the body here.
 */
export const MCP_PROTOCOL = "2025-06-18";
const SUPPORTED_PROTOCOLS = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);
const HIDDEN = new Set([ASK_USER, "set_status"]);
/** MCP clients never see the in-app system prompt, so they get it as a tool. */
const MCP_ONLY = [guide] as unknown as ToolDef[];
const mcpTools = () => [...MCP_ONLY, ...allTools.filter((t) => !HIDDEN.has(t.name))];

export interface McpExtraTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(args: Record<string, unknown>): Promise<ToolResult>;
}

export interface McpHost {
  /** Run a document tool on the open document. */
  callTool(name: string, input: unknown): Promise<ToolResult>;
  /** App-level tools (open/save/export…). */
  extra: McpExtraTool[];
  version: string;
}

type Rpc = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> };

export function mcpToolList(host: Pick<McpHost, "extra">) {
  const extra = host.extra.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
  return [...extra, ...toMcpTools(mcpTools())];
}

export const mcpContent = (r: ToolResult) => r.content.map((c) => (c.type === "text" ? { type: "text", text: c.text } : { type: "image", data: toBase64(c.png), mimeType: "image/png" }));
const err = (text: string) => ({ isError: true, content: [{ type: "text", text }] });

async function handle(msg: Rpc, host: McpHost): Promise<unknown> {
  if (msg.params !== undefined && (typeof msg.params !== "object" || msg.params === null || Array.isArray(msg.params))) {
    throw Object.assign(new Error("Invalid params: expected an object"), { code: -32602 });
  }
  switch (msg.method) {
    case "initialize": {
      const reqVer = typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : "";
      return {
        protocolVersion: SUPPORTED_PROTOCOLS.has(reqVer) ? reqVer : MCP_PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "oxel", version: host.version },
        instructions:
          "Oxel is a local pixel-art and sprite-animation workstation. Tools act live on the document open in the Oxel window. FIRST call guide once (Oxel Artist Skill, vague-prompt defaults, playbooks, checklist). Use run_pixel_script to build palettes, layers, base shapes, shading, selout, rigs, and baked animations in 1–2 atomic calls (70–90% fewer tokens), then inspect with view/contact_sheet/analyze/motion_report and hand-refine surgically with paint_grid/draw. Keep frame 0 as the rest model. Coordinates are sprite pixels from top-left; palette index 0 is transparent.",
      };
    }
    case "ping":
      return {};
    case "tools/list":
      return { tools: mcpToolList(host) };
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      const rawArgs = msg.params?.arguments;
      if (rawArgs !== undefined && (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs))) {
        throw Object.assign(new Error("Invalid params: arguments must be an object"), { code: -32602 });
      }
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      const extra = host.extra.find((t) => t.name === name);
      try {
        if (extra) {
          const r = await extra.run(args);
          return { content: mcpContent(r), ...(r.isError ? { isError: true } : {}) };
        }
        if (name === guide.name) {
          const r = await executeTool([guide as unknown as ToolDef], undefined as never, guide.name, args);
          return { content: mcpContent(r), ...(r.isError ? { isError: true } : {}) };
        }
        if (!mcpTools().some((t) => t.name === name)) return err(`Unknown tool ${name}`);
        const r = await host.callTool(name, args);
        return { content: mcpContent(r), ...(r.isError ? { isError: true } : {}) };
      } catch (e) {
        return err(e instanceof Error ? e.message : String(e));
      }
    }
    default:
      throw Object.assign(new Error(`Method not found: ${msg.method}`), { code: -32601 });
  }
}

/** Handle one JSON-RPC body (single message or batch). Returns null for notifications only. */
export async function handleMcp(body: unknown, host: McpHost): Promise<unknown | null> {
  if (Array.isArray(body) && body.length === 0) {
    return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
  }
  const msgs = (Array.isArray(body) ? body : [body]) as Rpc[];
  const out: unknown[] = [];
  for (const m of msgs) {
    if (!m || typeof m !== "object" || m.jsonrpc !== "2.0" || typeof m.method !== "string") {
      out.push({ jsonrpc: "2.0", id: (m as { id?: unknown })?.id ?? null, error: { code: -32600, message: "Invalid Request" } });
      continue;
    }
    if (m.id === undefined) continue; // notifications (including notifications/initialized, notifications/cancelled)
    try {
      out.push({ jsonrpc: "2.0", id: m.id, result: await handle(m, host) });
    } catch (e) {
      out.push({ jsonrpc: "2.0", id: m.id, error: { code: (e as { code?: number }).code ?? -32603, message: e instanceof Error ? e.message : String(e) } });
    }
  }
  if (!out.length) return null;
  return Array.isArray(body) ? out : out[0];
}
