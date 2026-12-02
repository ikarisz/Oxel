import { allTools, ASK_USER, toMcpTools, type ToolResult } from "@oxel/agent-tools";
import { toBase64 } from "@oxel/core";
import type { ProjectInfo } from "../directory";

/**
 * MCP over streamable HTTP, stateless JSON responses (docs/PLAN.md §11).
 * Every document tool gets a required `project_id` argument; the call is forwarded to that
 * project's room, so people with the editor open watch the external agent draw live.
 */
export interface McpContext {
  userId: string;
  listProjects(): Promise<ProjectInfo[]>;
  createProject(name: string): Promise<ProjectInfo>;
  /** Throws an Error with a user-facing message when the project is missing or not writable. */
  callTool(projectId: string, name: string, input: unknown): Promise<ToolResult>;
}

export const MCP_PROTOCOL = "2025-06-18";
const HIDDEN = new Set([ASK_USER, "set_status"]);

type Rpc = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> };

const projectTools = [
  { name: "list_projects", description: "List your Pixel projects (id, name, size).", inputSchema: { type: "object", properties: {} } },
  { name: "create_project", description: "Create an empty project; then call create_sprite with its project_id.", inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } },
];

export function mcpToolList() {
  const docTools = toMcpTools(allTools.filter((t) => !HIDDEN.has(t.name))).map((t) => {
    const s = t.inputSchema as { properties?: Record<string, unknown>; required?: string[] };
    return {
      ...t,
      inputSchema: { ...s, properties: { project_id: { type: "string", description: "Project id from list_projects" }, ...(s.properties ?? {}) }, required: ["project_id", ...(s.required ?? [])] },
    };
  });
  return [...projectTools, ...docTools];
}

const toContent = (r: ToolResult) => r.content.map((c) => (c.type === "text" ? { type: "text", text: c.text } : { type: "image", data: toBase64(c.png), mimeType: "image/png" }));

async function handle(msg: Rpc, ctx: McpContext): Promise<unknown> {
  switch (msg.method) {
    case "initialize":
      return { protocolVersion: MCP_PROTOCOL, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "pixel", version: "0.1.0" }, instructions: "Pixel: a pixel-art and sprite-animation workstation. Call list_projects or create_project first, then get_document. All coordinates are sprite pixels from the top-left." };
    case "ping":
      return {};
    case "tools/list":
      return { tools: mcpToolList() };
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      if (name === "list_projects") {
        const ps = await ctx.listProjects();
        return { content: [{ type: "text", text: ps.length ? ps.map((p) => `${p.id}  ${p.name}${p.width ? ` (${p.width}x${p.height})` : ""}`).join("\n") : "No projects yet." }] };
      }
      if (name === "create_project") {
        const p = await ctx.createProject(String(args.name ?? "Untitled"));
        return { content: [{ type: "text", text: `Created project ${p.id} "${p.name}".` }] };
      }
      if (HIDDEN.has(name) || !allTools.some((t) => t.name === name)) return { isError: true, content: [{ type: "text", text: `Unknown tool ${name}` }] };
      const { project_id, ...rest } = args;
      if (typeof project_id !== "string") return { isError: true, content: [{ type: "text", text: "project_id is required (see list_projects)." }] };
      try {
        const r = await ctx.callTool(project_id, name, rest);
        return { content: toContent(r), ...(r.isError ? { isError: true } : {}) };
      } catch (e) {
        return { isError: true, content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }] };
      }
    }
    default:
      throw Object.assign(new Error(`Method not found: ${msg.method}`), { code: -32601 });
  }
}

/** Handle one HTTP POST body (single message or batch). Returns null for notifications-only (→ 202). */
export async function handleMcpBody(body: unknown, ctx: McpContext): Promise<unknown | null> {
  const msgs = (Array.isArray(body) ? body : [body]) as Rpc[];
  const out: unknown[] = [];
  for (const m of msgs) {
    if (!m || m.jsonrpc !== "2.0" || typeof m.method !== "string") {
      out.push({ jsonrpc: "2.0", id: m?.id ?? null, error: { code: -32600, message: "Invalid Request" } });
      continue;
    }
    if (m.id === undefined) continue; // notification (e.g. notifications/initialized)
    try {
      out.push({ jsonrpc: "2.0", id: m.id, result: await handle(m, ctx) });
    } catch (e) {
      out.push({ jsonrpc: "2.0", id: m.id, error: { code: (e as { code?: number }).code ?? -32603, message: e instanceof Error ? e.message : String(e) } });
    }
  }
  if (!out.length) return null;
  return Array.isArray(body) ? out : out[0];
}
