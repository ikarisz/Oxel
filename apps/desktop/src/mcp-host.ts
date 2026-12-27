import { allTools, executeTool, type ToolResult } from "@oxel/agent-tools";
import { handleMcp, type McpExtraTool, type McpHost } from "@oxel/agent-runner";
import pkg from "../package.json";
import { audioMcpTools } from "./features/audio/mcp-tools";
import { brushMcpTools } from "./features/brushes/mcp-tools";
import { convert3dMcpTools } from "./features/convert3d/mcp-tools";
import { pipelineMcpTools } from "./features/pipeline/mcp-tools";
import { pluginMcpTools } from "./features/plugins/mcp-tools";
import { studio3dMcpTools } from "./features/studio3d/mcp-tools";
import { vaultMcpTools } from "./features/vault/mcp-tools";
import { EXPORTS, exportAs, newDocument, openPath, save, type ExportKind } from "./files";
import { listRecentWorks, onMcpRequest } from "./native";
import { useStore } from "./store";

const text = (t: string, isError = false): ToolResult => ({
  content: [{ type: "text", text: t }],
  ...(isError ? { isError: true } : {}),
});

const VALID_EXPORT_KINDS = new Set<string>(EXPORTS.map((e) => e.kind));

function asOptionalBool(v: unknown, field: string): boolean | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") throw new Error(`"${field}" must be a boolean`);
  return v;
}

function asOptionalString(v: unknown, field: string): string | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "string") throw new Error(`"${field}" must be a string`);
  return v;
}

function asRequiredString(v: unknown, field: string): string {
  if (typeof v !== "string" || !v.trim()) throw new Error(`"${field}" must be a non-empty string`);
  return v;
}

function asOptionalNumber(v: unknown, field: string, min: number, max: number): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) {
    throw new Error(`"${field}" must be a number between ${min} and ${max}`);
  }
  return v;
}

const desktopTools: McpExtraTool[] = [
  {
    name: "document_status",
    description: "Inspect what is open in the Oxel window: file path, unsaved state, dimensions, color mode, layers, frames, and active selection.",
    inputSchema: { type: "object", properties: {} },
    run: async () => {
      const st = useStore.getState();
      const s = st.session;
      if (!s) return text("No document is open. Call new_document or open_document.");
      const sp = s.doc.sprite;
      const selText = st.selection ? ` · selection ${st.selection.bounds.w}x${st.selection.bounds.h}@(${st.selection.bounds.x},${st.selection.bounds.y})` : "";
      return text(
        `${s.path ?? "Untitled (not saved yet)"}${s.dirty ? " · unsaved changes" : ""}${
          sp
            ? ` · ${sp.width}x${sp.height} ${sp.colorMode} · ${sp.layers.length} layers · ${sp.frames.length} frames · frame ${st.frame + 1}${selText}`
            : " · empty (call create_sprite)"
        }`,
      );
    },
  },
  {
    name: "list_recent_works",
    description: "List recent .pxl sprite documents saved or opened on this workstation.",
    inputSchema: { type: "object", properties: {} },
    run: async () => {
      const works = await listRecentWorks();
      if (!works.length) return text("No recent documents.");
      const lines = works.map(
        (w, i) =>
          `${i + 1}. ${w.name} (${w.width && w.height ? `${w.width}x${w.height}` : "pxl"}${w.frameCount ? `, ${w.frameCount}f` : ""}) — ${w.path}`,
      );
      return text(lines.join("\n"));
    },
  },
  {
    name: "new_document",
    description:
      "Open a new empty document in the Oxel window, then call create_sprite. Fails when the open document has unsaved changes unless discard_unsaved is true.",
    inputSchema: {
      type: "object",
      properties: { discard_unsaved: { type: "boolean" } },
    },
    run: async (a) => {
      try {
        const discard = asOptionalBool(a.discard_unsaved, "discard_unsaved");
        const s = useStore.getState().session;
        if (s?.dirty && discard !== true) {
          return text("The open document has unsaved changes. Ask the user, then save_document or pass discard_unsaved: true.", true);
        }
        newDocument();
        return text("New empty document open. Next: create_sprite.");
      } catch (e) {
        return text(String(e), true);
      }
    },
  },
  {
    name: "open_document",
    description: "Open a .pxl file from disk (absolute path). Refuses to discard unsaved edits unless discard_unsaved is true.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute path to a .pxl file" },
        discard_unsaved: { type: "boolean" },
      },
      required: ["path"],
    },
    run: async (a) => {
      try {
        const p = asRequiredString(a.path, "path");
        const discard = asOptionalBool(a.discard_unsaved, "discard_unsaved");
        const s = useStore.getState().session;
        if (s?.dirty && discard !== true) {
          return text("The open document has unsaved changes. Save first or pass discard_unsaved: true.", true);
        }
        await openPath(p, { skipConfirm: true });
        return text(`Opened ${p}`);
      } catch (e) {
        return text(`Failed to open document: ${String(e)}`, true);
      }
    },
  },
  {
    name: "save_document",
    description: "Save the open document as .pxl. Without a path it saves to its current file (or prompts the user).",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Absolute path ending in .pxl" } },
    },
    run: async (a) => {
      try {
        const path = asOptionalString(a.path, "path");
        const p = await save(false, path, true);
        return p ? text(`Saved ${p}`) : text("Not saved (no open document or cancelled).", true);
      } catch (e) {
        return text(`Failed to save: ${String(e)}`, true);
      }
    },
  },
  {
    name: "export_file",
    description: `Export the open sprite. kind: ${EXPORTS.map((e) => `${e.kind} (${e.label})`).join(", ")}. Multi-file kinds write the PNG plus its data file next to it.`,
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: EXPORTS.map((e) => e.kind) },
        path: { type: "string", description: "Absolute path of the main output file" },
        tag: { type: "string", description: "Optional animation tag name (does not alter UI preview)" },
        scale: { type: "number", minimum: 1, maximum: 8, description: "Optional integer scale (1..8)" },
        padding: { type: "number", minimum: 0, maximum: 32, description: "Optional sprite sheet padding in px" },
        include_normal_sheet: { type: "boolean", description: "Also emit a companion _n.png normal map sheet" },
      },
      required: ["kind", "path"],
    },
    run: async (a) => {
      try {
        const kind = asRequiredString(a.kind, "kind");
        if (!VALID_EXPORT_KINDS.has(kind)) {
          return text(`Invalid export kind "${kind}". Valid kinds: ${[...VALID_EXPORT_KINDS].join(", ")}`, true);
        }
        const path = asRequiredString(a.path, "path");
        const tag = asOptionalString(a.tag, "tag");
        const scale = asOptionalNumber(a.scale, "scale", 1, 8);
        const padding = asOptionalNumber(a.padding, "padding", 0, 32);
        const includeNormalSheet = asOptionalBool(a.include_normal_sheet, "include_normal_sheet");
        const out = await exportAs(
          kind as ExportKind,
          path,
          {
            ...(tag !== undefined ? { tag } : {}),
            ...(scale !== undefined ? { scale } : {}),
            ...(padding !== undefined ? { padding } : {}),
            ...(includeNormalSheet !== undefined ? { includeNormalSheet } : {}),
          },
          true,
        );
        return out.length ? text(`Wrote ${out.join(", ")}`) : text("Nothing exported (no sprite open).", true);
      } catch (e) {
        return text(`Export failed: ${String(e)}`, true);
      }
    },
  },
];

const extra: McpExtraTool[] = [
  ...desktopTools,
  ...convert3dMcpTools,
  ...studio3dMcpTools,
  ...brushMcpTools,
  ...pluginMcpTools,
  ...audioMcpTools,
  ...vaultMcpTools,
  ...pipelineMcpTools,
];

let cursorClearTimer: ReturnType<typeof setTimeout> | null = null;

/** Serialize all incoming MCP requests so concurrent calls never race on Session.doc. */
let mcpQueue: Promise<void> = Promise.resolve();

function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = mcpQueue.then(fn, fn);
  mcpQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

const host: McpHost = {
  version: pkg.version,
  extra,
  async callTool(name, input) {
    const st = useStore.getState();
    const session = st.session ?? newDocument();
    st.set({ mcpClients: Math.max(1, st.mcpClients), mcpBusy: true });
    if (cursorClearTimer) {
      clearTimeout(cursorClearTimer);
      cursorClearTimer = null;
    }
    try {
      return await executeTool(allTools, session.host(true), name, input);
    } finally {
      useStore.getState().set({ mcpBusy: false });
      cursorClearTimer = setTimeout(() => {
        cursorClearTimer = null;
        if (useStore.getState().agent.status !== "running") {
          useStore.getState().set({ agentCursor: null });
        }
      }, 1500);
    }
  },
};

export function startMcp() {
  return onMcpRequest((body) =>
    serialized(async () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch (err) {
        return JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: `Parse error: ${String(err)}` },
        });
      }
      const out = await handleMcp(parsed, host);
      return out === null ? "" : JSON.stringify(out);
    }),
  );
}
