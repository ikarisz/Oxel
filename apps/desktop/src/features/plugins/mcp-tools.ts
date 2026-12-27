import type { McpExtraTool } from "@oxel/agent-runner";
import type { ToolResult } from "@oxel/agent-tools";
import { encodePng, type Command } from "@oxel/core";
import { native, readFile, writeFile } from "../../native";
import { useStore } from "../../store";
import { useBrushStore } from "../brushes/brush-store";
import { decodeOxcel, oxcelContainsCode } from "../brushes/oxcel-format";
import { runPlugin, usePluginStore } from "./runtime";

const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const err = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

export const pluginMcpTools: McpExtraTool[] = [
  {
    name: "plugin_list",
    description:
      "List all built-in art-enhancing plugins and installed user plugins with their exact ids, kinds, enabled states, and parameter schemas.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["filter", "generator", "palette", "brush-pack", "panel"] },
      },
    },
    run: async (args) => {
      const { plugins } = usePluginStore.getState();
      const filterKind = typeof args.kind === "string" ? args.kind : null;
      const list = filterKind ? plugins.filter((p) => p.kind === filterKind) : plugins;
      return ok(
        JSON.stringify(
          list.map((p) => ({
            id: p.id,
            name: p.name,
            version: p.version,
            author: p.author,
            kind: p.kind,
            builtin: Boolean(p.builtin),
            enabled: p.enabled,
            description: p.description,
            params: p.params,
          })),
          null,
          2,
        ),
      );
    },
  },
  {
    name: "plugin_run",
    description:
      "Execute any built-in or installed user plugin by id on the open Oxel document. Commits all generated @oxel/core Commands atomically as one undo step (or returns a preview PNG when dryRun is true).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Plugin id from plugin_list (e.g. 'smart-rim-light', 'palette-harmonizer', 'auto-outline-polish', 'seamless-iso-helper', 'cast-ground-shadow')." },
        params: { type: "object", description: "Key-value parameter overrides matching the plugin's params schema." },
        layer: { type: "string", description: "Target layer id or name (defaults to active layer)." },
        frame: { type: "number", description: "0-based frame index (defaults to active frame)." },
        dryRun: { type: "boolean", description: "When true, previews without mutating the open document." },
        preview: { type: "boolean", description: "When true, attaches a PNG render of the result." },
      },
      required: ["id"],
    },
    run: async (args) => {
      const st = useStore.getState();
      const session = st.session;
      const sprite = session?.doc.sprite;
      if (!session || !sprite) return err("No open sprite. Call create_sprite first.");

      const id = String(args.id ?? "");
      const plugin = usePluginStore.getState().plugins.find((p) => p.id === id);
      if (!plugin) return err(`Plugin "${id}" not found. Call plugin_list to see available plugins.`);

      const params = args.params && typeof args.params === "object" && !Array.isArray(args.params)
        ? (args.params as Record<string, unknown>)
        : {};
      const dryRun = args.dryRun === true;
      const wantPreview = args.preview === true || dryRun;

      const frameIdx = typeof args.frame === "number" && Number.isInteger(args.frame) ? args.frame : st.frame;
      const outcome = runPlugin(
        plugin,
        sprite,
        {
          params,
          layerId: typeof args.layer === "string" ? args.layer : st.layerId,
          frameIndex: frameIdx,
          activeColor: st.color,
        },
        wantPreview,
      );

      if (!outcome.ok) return err(outcome.error ?? outcome.message);

      if (!dryRun && outcome.commands.length > 0) {
        const batch: Command =
          outcome.commands.length === 1
            ? outcome.commands[0]!
            : { t: "batch", label: `Plugin: ${plugin.name}`, cmds: outcome.commands };
        const applied = session.dispatch(batch);
        if (!applied) return err(`Failed to commit commands from plugin "${plugin.name}".`);
      }

      if (!dryRun && outcome.brushes?.length) {
        const bs = useBrushStore.getState();
        for (const b of outcome.brushes) bs.addBrush(b);
      }

      const brushNote = !dryRun && outcome.brushes?.length ? `, ${outcome.brushes.length} brush(es) added` : "";
      const content: ToolResult["content"] = [
        { type: "text", text: `${dryRun ? "[Dry run] " : ""}${outcome.message} (${outcome.commands.length} command(s)${brushNote})` },
      ];
      if (wantPreview && outcome.previewImage) {
        content.push({ type: "image", png: encodePng(outcome.previewImage) });
      }
      return { content };
    },
  },
  {
    name: "plugin_install_oxcel",
    description:
      "Install a user plugin (and any bundled brushes) from a .oxcel file path or inline .oxcel string. Packages containing executable plugin code require allowCode: true.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute path to a .oxcel file." },
        content: { type: "string", description: "Inline .oxcel content string." },
        allowCode: {
          type: "boolean",
          description: "Must be true to install .oxcel packages containing sandboxed plugin scripts.",
        },
      },
    },
    run: async (args) => {
      try {
        let input: Uint8Array | string;
        if (typeof args.path === "string" && args.path.trim()) {
          if (!native) return err("Reading .oxcel from disk requires the desktop Tauri runtime.");
          input = await readFile(args.path);
        } else if (typeof args.content === "string" && args.content.trim()) {
          input = args.content;
        } else {
          return err("Provide either path or content.");
        }

        const pkg = decodeOxcel(input);
        if (oxcelContainsCode(pkg) && args.allowCode !== true) {
          return err(
            `Package "${pkg.name}" contains ${pkg.plugins?.length ?? 0} plugin script(s). Re-call with allowCode: true after user confirmation.`,
          );
        }

        const { installedPlugins, brushCount } = usePluginStore.getState().installOxcel(input);
        let importedBrushes = 0;
        if (brushCount > 0) {
          importedBrushes = useBrushStore.getState().importOxcel(input).imported.length;
        }
        return ok(
          `Installed "${pkg.name}" (${pkg.kind}): ${installedPlugins.length} plugin(s) [${installedPlugins.map((p) => p.id).join(", ")}], ${importedBrushes} brush(es).`,
        );
      } catch (e) {
        return err(e instanceof Error ? e.message : String(e));
      }
    },
  },
  {
    name: "plugin_export_oxcel",
    description:
      "Export an installed user plugin as a shareable .oxcel file (writes to path on disk if given, or returns .oxcel text).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "User plugin id to export." },
        path: { type: "string", description: "Optional absolute path ending in .oxcel." },
      },
      required: ["id"],
    },
    run: async (args) => {
      try {
        const id = String(args.id ?? "");
        const { text, bytes } = usePluginStore.getState().exportPluginOxcel(id);
        if (typeof args.path === "string" && args.path.trim()) {
          if (!native) return err("Writing .oxcel to disk requires the desktop Tauri runtime.");
          await writeFile(args.path, bytes);
          return ok(`Exported plugin "${id}" to ${args.path}`);
        }
        return ok(text);
      } catch (e) {
        return err(e instanceof Error ? e.message : String(e));
      }
    },
  },
];
