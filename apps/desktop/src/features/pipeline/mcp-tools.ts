import type { McpExtraTool } from "@oxel/agent-runner";
import type { ToolResult } from "@oxel/agent-tools";
import {
  decodePng,
  decodePxl,
  encodePng,
  formatAtlasGodotTres,
  formatAtlasPhaserJson,
  formatAtlasUnityJson,
  packSpriteAtlas,
  type AtlasFrameInput,
  type AtlasSpriteSource,
} from "@oxel/core";
import { EXPORTS, type ExportKind } from "../../files";
import { basename, dirname, joinPath, native, readFile, writeFile } from "../../native";
import { useStore } from "../../store";
import { useVaultStore } from "../vault/vault-store";
import { usePipelineStore } from "./pipeline-store";

const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const err = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

export const pipelineMcpTools: McpExtraTool[] = [
  {
    name: "atlas_pack",
    description:
      "Pack multiple sprites (.pxl documents and PNG images from the active session, Raw Asset Vault, or disk paths) into a single Texture Atlas with MaxRects bin-packing, whitespace trimming, frame deduplication, 1px extrusion, and Phaser/Godot/Unity metadata export.",
    inputSchema: {
      type: "object",
      properties: {
        includeOpenSprite: { type: "boolean", description: "Include currently open sprite (default true)" },
        vaultIds: {
          type: "array",
          items: { type: "string" },
          description: "Vault asset IDs or filenames (.pxl or .png) from vault_list to pack together",
        },
        paths: {
          type: "array",
          items: { type: "string" },
          description: "Optional local disk paths to .pxl or .png files",
        },
        engine: {
          type: "string",
          enum: ["phaser", "godot", "unity", "png-only"],
          description: "Target game engine metadata format (default 'phaser')",
        },
        trim: { type: "boolean", description: "Trim transparent outer margins (default true)" },
        dedupe: { type: "boolean", description: "Deduplicate identical frames (default true)" },
        padding: { type: "number", minimum: 0, maximum: 16, description: "Pixel spacing (default 2)" },
        extrude: { type: "boolean", description: "Extrude 1px edge border to stop UV bleeding (default false)" },
        powerOfTwo: { type: "boolean", description: "Round atlas dimensions to powers of two (default false)" },
        outputPath: { type: "string", description: "Optional absolute path for output .png (metadata written alongside)" },
        saveToVault: { type: "boolean", description: "Also store packed atlas PNG + metadata in Raw Asset Vault" },
      },
    },
    run: async (a) => {
      try {
        const includeOpen = a.includeOpenSprite !== false;
        const spriteSources: AtlasSpriteSource[] = [];
        const extraFrames: AtlasFrameInput[] = [];

        if (includeOpen) {
          const s = useStore.getState().session;
          if (s?.doc.sprite) {
            spriteSources.push({ name: s.name || "active", sprite: s.doc.sprite });
          }
        }

        if (Array.isArray(a.vaultIds) && a.vaultIds.length > 0) {
          const vs = useVaultStore.getState();
          if (!vs.loaded) await vs.loadFromDisk();
          for (const rawId of a.vaultIds) {
            const meta = vs.items.find((x) => x.id === rawId || x.name === rawId);
            if (!meta) return err(`Vault item "${String(rawId)}" not found.`);
            const bytes = await vs.readBytes(meta.id);
            const stem = meta.name.replace(/\.[^.]+$/, "");
            if (meta.category === "sprite-pxl") {
              const doc = decodePxl(bytes);
              if (doc.sprite) spriteSources.push({ name: stem, sprite: doc.sprite });
            } else if (meta.category === "image") {
              const img = decodePng(bytes);
              extraFrames.push({ spriteName: stem, frameIndex: 0, durationMs: 100, image: img });
            }
          }
        }

        if (Array.isArray(a.paths) && a.paths.length > 0) {
          if (!native) return err("Packing disk paths requires Oxel desktop app.");
          for (const rawP of a.paths) {
            const p = String(rawP);
            const bytes = await readFile(p);
            const stem = basename(p).replace(/\.[^.]+$/, "");
            if (/\.pxl$/i.test(p)) {
              const doc = decodePxl(bytes);
              if (doc.sprite) spriteSources.push({ name: stem, sprite: doc.sprite });
            } else {
              const img = decodePng(bytes);
              extraFrames.push({ spriteName: stem, frameIndex: 0, durationMs: 100, image: img });
            }
          }
        }

        const collected = (await import("@oxel/core")).collectSpritesForAtlas(spriteSources);
        const allFrames = [...collected.frames, ...extraFrames];
        if (allFrames.length === 0) {
          return err("No sprite frames found to pack (open a sprite or pass vaultIds/paths).");
        }

        const atlas = packSpriteAtlas(
          { frames: allFrames, tags: collected.tags },
          {
            trim: a.trim !== false,
            dedupe: a.dedupe !== false,
            padding: typeof a.padding === "number" ? a.padding : 2,
            extrude: Boolean(a.extrude),
            powerOfTwo: Boolean(a.powerOfTwo),
          },
        );

        const pngBytes = encodePng(atlas.image);
        const engine = typeof a.engine === "string" ? a.engine : "phaser";
        const notes: string[] = [];

        const makeMetaFile = (pngName: string): { ext: string; text: string } | null => {
          if (engine === "phaser") return { ext: "json", text: formatAtlasPhaserJson(atlas, pngName) };
          if (engine === "godot") return { ext: "tres", text: formatAtlasGodotTres(atlas, `res://${pngName}`) };
          if (engine === "unity") return { ext: "tpsheet", text: formatAtlasUnityJson(atlas, pngName) };
          return null;
        };

        if (typeof a.outputPath === "string" && a.outputPath) {
          if (!native) return err("Writing outputPath requires Oxel desktop app.");
          const pngPath = /\.png$/i.test(a.outputPath) ? a.outputPath : `${a.outputPath}.png`;
          const dir = dirname(pngPath);
          const stem = basename(pngPath).replace(/\.png$/i, "");
          await writeFile(pngPath, pngBytes);
          notes.push(pngPath);
          const mf = makeMetaFile(`${stem}.png`);
          if (mf) {
            const metaPath = joinPath(dir, `${stem}.${mf.ext}`);
            await writeFile(metaPath, mf.text);
            notes.push(metaPath);
          }
        }

        if (a.saveToVault || !a.outputPath) {
          const vs = useVaultStore.getState();
          const pngMeta = await vs.ingestBytes("packed-atlas.png", pngBytes, ["atlas"]);
          notes.push(`vault:${pngMeta.id}`);
          const mf = makeMetaFile("packed-atlas.png");
          if (mf) {
            const dataMeta = await vs.ingestBytes(`packed-atlas.${mf.ext}`, new TextEncoder().encode(mf.text), ["atlas", engine]);
            notes.push(`vault:${dataMeta.id}`);
          }
        }

        return ok(
          `Packed ${atlas.entries.length} frame(s) (${atlas.dedupedCount} deduped) into ${atlas.image.width}×${atlas.image.height} atlas (${Math.round(atlas.occupancy * 100)}% occupancy) -> ${notes.join(", ")}`,
        );
      } catch (e) {
        return err(e instanceof Error ? e.message : String(e));
      }
    },
  },
  {
    name: "pipeline_configure_sync",
    description:
      "Configure Live Game Engine Auto-Sync so saving the .pxl document automatically exports game-ready assets (Godot .tres, Unity, Phaser, Aseprite, PNG sheet, or GIF + optional normal map) into the target game project folder.",
    inputSchema: {
      type: "object",
      properties: {
        enabled: { type: "boolean" },
        targetDir: { type: "string", description: "Absolute path to game engine folder (e.g. Godot res://sprites or Unity Assets/Sprites)" },
        kind: { type: "string", enum: EXPORTS.map((e) => e.kind) },
        scale: { type: "number", minimum: 1, maximum: 8 },
        padding: { type: "number", minimum: 0, maximum: 16 },
        includeNormalSheet: { type: "boolean" },
        syncNow: { type: "boolean", description: "Immediately trigger an export sync after updating config" },
      },
    },
    run: async (a) => {
      const ps = usePipelineStore.getState();
      ps.updateSync({
        ...(typeof a.enabled === "boolean" ? { enabled: a.enabled } : {}),
        ...(typeof a.targetDir === "string" ? { targetDir: a.targetDir } : {}),
        ...(typeof a.kind === "string" ? { kind: a.kind as ExportKind } : {}),
        ...(typeof a.scale === "number" ? { scale: a.scale } : {}),
        ...(typeof a.padding === "number" ? { padding: a.padding } : {}),
        ...(typeof a.includeNormalSheet === "boolean" ? { includeNormalSheet: a.includeNormalSheet } : {}),
      });
      if (a.syncNow) {
        const res = await usePipelineStore.getState().runSyncNow();
        return res.ok ? ok(res.message) : err(res.message);
      }
      const cfg = usePipelineStore.getState().sync;
      return ok(`Pipeline sync configured: enabled=${cfg.enabled}, kind=${cfg.kind}, targetDir="${cfg.targetDir}"`);
    },
  },
];
