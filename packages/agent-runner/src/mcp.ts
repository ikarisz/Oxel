import { allTools, ASK_USER, guide, toMcpTools, type ToolDef, type ToolResult } from "@oxel/agent-tools";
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
  switch (msg.method) {
    case "initialize": {
      const reqVer = typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : "";
      return {
        protocolVersion: SUPPORTED_PROTOCOLS.has(reqVer) ? reqVer : MCP_PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "oxel", version: host.version },
        instructions:
          "Oxel is a local pixel-art and sprite-animation workstation. Tools act live on the document open in the Oxel window. FIRST call guide once: it is Oxel's working method and playbooks, and following it is what keeps results on-model. Then document_status (or new_document / create_sprite when nothing is open). References: analyze_reference. Editing existing art: analyze_style + view + read_pixels first. Animation: build and verify one rest drawing on frame 0, cut parts with split_layer, rig, motion_template, rig_bake; never redraw frames freehand; gate with contact_sheet + motion_report until it reports no identity warnings. Coordinates are sprite pixels from top-left; palette index 0 is transparent. Save with save_document and export with export_file when asked.",
      };
    }
    case "ping":
      return {};
    case "tools/list":
      return { tools: mcpToolList(host) };
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      const extra = host.extra.find((t) => t.name === name);
      try {
        if (extra) {
          const r = await extra.run(args);
          return { content: mcpContent(r), ...(r.isError ? { isError: true } : {}) };
        }
        if (name === guide.name) {
          const r = await guide.run(undefined as never, guide.input.parse(args));
          return { content: mcpContent(r) };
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
  const msgs = (Array.isArray(body) ? body : [body]) as Rpc[];
  const out: unknown[] = [];
  for (const m of msgs) {
    if (!m || m.jsonrpc !== "2.0" || typeof m.method !== "string") {
      out.push({ jsonrpc: "2.0", id: m?.id ?? null, error: { code: -32600, message: "Invalid Request" } });
      continue;
    }
    if (m.id === undefined) continue;
    try {
      out.push({ jsonrpc: "2.0", id: m.id, result: await handle(m, host) });
    } catch (e) {
      out.push({ jsonrpc: "2.0", id: m.id, error: { code: (e as { code?: number }).code ?? -32603, message: e instanceof Error ? e.message : String(e) } });
    }
  }
  if (!out.length) return null;
  return Array.isArray(body) ? out : out[0];
}
