import { allTools, executeTool, type ToolResult } from "@oxel/agent-tools";
import { handleMcp, type McpExtraTool, type McpHost } from "@oxel/agent-runner";
import { EXPORTS, exportAs, newDocument, openPath, save, type ExportKind } from "./files";
import { onMcpRequest } from "./native";
import { useStore } from "./store";

const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });

const extra: McpExtraTool[] = [
  {
    name: "document_status",
    description: "What is open in the Oxel window: file path, unsaved changes, size, layers, frames.",
    inputSchema: { type: "object", properties: {} },
    run: async () => {
      const s = useStore.getState().session;
      if (!s) return text("No document is open. Call new_document or open_document.");
      const sp = s.doc.sprite;
      return text(`${s.path ?? "Untitled (not saved yet)"}${s.dirty ? " · unsaved changes" : ""}${sp ? ` · ${sp.width}x${sp.height} ${sp.colorMode} · ${sp.layers.length} layers · ${sp.frames.length} frames` : " · empty (call create_sprite)"}`);
    },
  },
  {
    name: "new_document",
    description: "Open a new empty document in the Oxel window, then call create_sprite. Fails when the open document has unsaved changes unless discard_unsaved is true.",
    inputSchema: { type: "object", properties: { discard_unsaved: { type: "boolean" } } },
    run: async (a) => {
      const s = useStore.getState().session;
      if (s?.dirty && a.discard_unsaved !== true) return text("The open document has unsaved changes. Ask the user, then save_document or pass discard_unsaved: true.", true);
      newDocument();
      return text("New empty document open. Next: create_sprite.");
    },
  },
  {
    name: "open_document",
    description: "Open a .pxl file from disk (absolute path).",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    run: async (a) => {
      await openPath(String(a.path));
      return text(`Opened ${String(a.path)}`);
    },
  },
  {
    name: "save_document",
    description: "Save the open document as .pxl. Without a path it saves to its current file (or asks the user where).",
    inputSchema: { type: "object", properties: { path: { type: "string", description: "Absolute path ending in .pxl" } } },
    run: async (a) => {
      const p = await save(false, typeof a.path === "string" ? a.path : undefined);
      return p ? text(`Saved ${p}`) : text("Not saved (the user cancelled).", true);
    },
  },
  {
    name: "export_file",
    description: `Export the open sprite. kind: ${EXPORTS.map((e) => `${e.kind} (${e.label})`).join(", ")}. Uses the preview tag selected in the app unless tag is given. Multi-file kinds write the PNG plus its data file next to it.`,
    inputSchema: {
      type: "object",
      properties: { kind: { type: "string", enum: EXPORTS.map((e) => e.kind) }, path: { type: "string", description: "Absolute path of the main file" }, tag: { type: "string" } },
      required: ["kind", "path"],
    },
    run: async (a) => {
      if (typeof a.tag === "string") useStore.getState().set({ previewTag: a.tag });
      const out = await exportAs(String(a.kind) as ExportKind, String(a.path));
      return out.length ? text(`Wrote ${out.join(", ")}`) : text("Nothing exported (no sprite yet).", true);
    },
  },
];

const host: McpHost = {
  version: "0.1.0",
  extra,
  async callTool(name, input) {
    const st = useStore.getState();
    const session = st.session ?? newDocument();
    st.set({ mcpClients: 1 });
    const r = await executeTool(allTools, session.host(true), name, input);
    setTimeout(() => useStore.getState().set({ agentCursor: null }), 1500);
    return r;
  },
};

export function startMcp() {
  return onMcpRequest(async (body) => {
    const out = await handleMcp(JSON.parse(body), host);
    return out === null ? "" : JSON.stringify(out);
  });
}
