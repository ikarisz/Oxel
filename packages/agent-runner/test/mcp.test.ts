import { allTools, executeTool, LocalHost } from "@oxel/agent-tools";
import { emptyDocument } from "@oxel/core";
import { describe, expect, it } from "vitest";
import { handleMcp, mcpToolList, type McpHost } from "../src/mcp";

function host() {
  const local = new LocalHost(emptyDocument("t"));
  const h: McpHost = {
    version: "test",
    callTool: (name, input) => executeTool(allTools, local, name, input),
    extra: [{ name: "document_status", description: "status", inputSchema: { type: "object", properties: {} }, run: async () => ({ content: [{ type: "text", text: "ok" }] }) }],
  };
  return { h, local };
}
const rpc = (id: number, method: string, params?: unknown) => ({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });

describe("desktop MCP", () => {
  it("initializes and lists document + app tools without project_id", async () => {
    const { h } = host();
    const init = (await handleMcp(rpc(1, "initialize", {}), h)) as { result: { serverInfo: { name: string } } };
    expect(init.result.serverInfo.name).toBe("oxel");
    const list = mcpToolList(h);
    expect(list[0]!.name).toBe("document_status");
    expect(list.some((t) => t.name === "draw")).toBe(true);
    expect(list.some((t) => t.name === "ask_user" || t.name === "set_status")).toBe(false);
    const draw = list.find((t) => t.name === "draw")!.inputSchema as { properties: Record<string, unknown> };
    expect(draw.properties.project_id).toBeUndefined();
  });

  it("runs tools on the open document", async () => {
    const { h, local } = host();
    const r = (await handleMcp(rpc(2, "tools/call", { name: "create_sprite", arguments: { width: 16, height: 16 } }), h)) as { result: { isError?: boolean } };
    expect(r.result.isError).toBeUndefined();
    expect(local.doc.sprite?.width).toBe(16);
    const ex = (await handleMcp(rpc(3, "tools/call", { name: "document_status", arguments: {} }), h)) as { result: { content: { text: string }[] } };
    expect(ex.result.content[0]!.text).toBe("ok");
  });

  it("reports unknown tools, invalid input and notifications", async () => {
    const { h } = host();
    const u = (await handleMcp(rpc(4, "tools/call", { name: "nope" }), h)) as { result: { isError: boolean } };
    expect(u.result.isError).toBe(true);
    const bad = (await handleMcp(rpc(5, "tools/call", { name: "create_sprite", arguments: { width: "big" } }), h)) as { result: { isError: boolean } };
    expect(bad.result.isError).toBe(true);
    expect(await handleMcp({ jsonrpc: "2.0", method: "notifications/initialized" }, h)).toBeNull();
    const m = (await handleMcp(rpc(6, "bogus/method"), h)) as { error: { code: number } };
    expect(m.error.code).toBe(-32601);
    const batch = (await handleMcp([rpc(7, "ping"), rpc(8, "ping")], h)) as unknown[];
    expect(batch).toHaveLength(2);
  });

  it("serves the working guide to MCP clients", async () => {
    const { h } = host();
    expect(mcpToolList(h).some((t) => t.name === "guide")).toBe(true);
    const g = (await handleMcp(rpc(9, "tools/call", { name: "guide", arguments: {} }), h)) as { result: { content: { text: string }[] } };
    const t = g.result.content[0]!.text;
    expect(t).toContain("## Playbooks");
    expect(t).toContain("split_layer");
    expect(t).toContain("## Quality checklist");
  });
});
