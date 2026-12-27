import type { McpExtraTool } from "@oxel/agent-runner";
import type { ToolResult } from "@oxel/agent-tools";
import { composite, decodePng, decodePxl, encodePng, newId, toBase64 } from "@oxel/core";
import { newDocument } from "../../files";
import { native } from "../../native";
import { useStore } from "../../store";
import { decodeAudioBytes, useAudioStudioStore } from "../audio/audio-store";
import { useBrushStore } from "../brushes/brush-store";
import { usePluginStore } from "../plugins/runtime";
import { useVaultStore, type VaultCategory } from "./vault-store";

const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const err = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

const CATEGORIES: VaultCategory[] = [
  "sprite-pxl", "image", "audio", "model-3d", "brush-plugin", "tilemap-data", "font", "shader-script", "other",
];

export const vaultMcpTools: McpExtraTool[] = [
  {
    name: "vault_list",
    description:
      "List raw files stored in the user's Raw Asset Vault, optionally filtered by category, tag, or search query. Use this to discover reference images, 3D models, audio samples, .pxl sprites, or brushes dropped by the user.",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", enum: CATEGORIES },
        query: { type: "string", description: "Case-insensitive substring filter on filename, summary, or tags" },
      },
    },
    run: async (a) => {
      const vs = useVaultStore.getState();
      if (!vs.loaded) await vs.loadFromDisk();
      let list = vs.items;
      if (typeof a.category === "string") {
        list = list.filter((it) => it.category === a.category);
      }
      if (typeof a.query === "string" && a.query.trim()) {
        const q = a.query.trim().toLowerCase();
        list = list.filter(
          (it) =>
            it.name.toLowerCase().includes(q) ||
            it.summary.toLowerCase().includes(q) ||
            it.tags.some((t) => t.toLowerCase().includes(q)),
        );
      }
      const compact = list.map(({ thumbDataUrl: _t, ...rest }) => rest);
      return ok(JSON.stringify({ count: compact.length, items: compact }, null, 2));
    },
  },
  {
    name: "vault_ingest_path",
    description: "Ingest a local file from disk into the Raw Asset Vault and auto-classify its type and metadata.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute file path to ingest" },
      },
      required: ["path"],
    },
    run: async (a) => {
      if (!native) return err("vault_ingest_path requires Oxel desktop app.");
      try {
        const meta = await useVaultStore.getState().ingestPath(String(a.path));
        return ok(`Ingested "${meta.name}" -> [${meta.category}] ${meta.summary} (id: ${meta.id})`);
      } catch (e) {
        return err(e instanceof Error ? e.message : String(e));
      }
    },
  },
  {
    name: "vault_use_asset",
    description:
      "Load an asset from the Raw Asset Vault directly into an active Oxel workflow: 'reference' attaches an image/sprite to the current session so AI tools (analyze_reference, pixelize_reference, paint_reference_soft) can use it; 'open_document' opens a .pxl sprite; 'audio_track' adds an audio file to the Pro Audio Mixer; 'oxcel' imports brushes.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Vault item id or exact filename" },
        as: {
          type: "string",
          enum: ["reference", "open_document", "audio_track", "oxcel"],
        },
      },
      required: ["id", "as"],
    },
    run: async (a) => {
      try {
        const vs = useVaultStore.getState();
        if (!vs.loaded) await vs.loadFromDisk();
        const item = vs.items.find((x) => x.id === a.id || x.name === a.id);
        if (!item) return err(`Vault item "${String(a.id)}" not found.`);
        const bytes = await vs.readBytes(item.id);
        const mode = String(a.as);

        if (mode === "open_document") {
          const doc = decodePxl(bytes);
          useStore.getState().open(doc, null);
          return ok(`Opened vault .pxl "${item.name}" in editor.`);
        }

        if (mode === "reference") {
          const st = useStore.getState();
          const session = st.session ?? newDocument();
          let img;
          let pngBytes: Uint8Array;
          if (item.category === "sprite-pxl") {
            const doc = decodePxl(bytes);
            if (!doc.sprite?.frames[0]) return err("Vault .pxl has no sprite frames.");
            img = composite(doc.sprite, doc.sprite.frames[0].id);
            pngBytes = encodePng(img);
          } else {
            img = decodePng(bytes);
            pngBytes = bytes;
          }
          const refId = newId("ref");
          session.refs.push({ id: refId, name: item.name, image: img, png: toBase64(pngBytes) });
          return ok(`Attached "${item.name}" (${img.width}×${img.height}) as session reference id="${refId}".`);
        }

        if (mode === "audio_track") {
          const sample = await decodeAudioBytes(bytes, item.name, item.id);
          const trk = useAudioStudioStore.getState().addSampleTrack(sample);
          return ok(`Added vault audio "${item.name}" to Audio Mixer as track "${trk.name}" (id: ${trk.id}).`);
        }

        if (mode === "oxcel") {
          const raw = new TextDecoder("utf-8").decode(bytes);
          const bRes = useBrushStore.getState().importOxcel(raw);
          return ok(`Imported ${bRes.imported.length} brush(es) from vault "${item.name}".`);
        }

        void usePluginStore;
        return err(`Unsupported mode "${mode}".`);
      } catch (e) {
        return err(e instanceof Error ? e.message : String(e));
      }
    },
  },
];
