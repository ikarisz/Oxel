import type { McpExtraTool } from "@oxel/agent-runner";
import type { ToolResult } from "@oxel/agent-tools";
import { parseHex, type Point } from "@oxel/core";
import { native, readFile, writeFile } from "../../native";
import { useStore } from "../../store";
import { computeBrushStroke } from "./brush-engine";
import { useBrushStore } from "./brush-store";
import { bitmapFromRows } from "./default-brushes";
import { normalizeBrush } from "./oxcel-format";
import type { BrushDefinition, BrushDitherPattern, BrushMode, BrushShadeDirection } from "./types";

const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const err = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

function parseColorValue(colorMode: "indexed" | "rgba", raw: unknown, fallback: number | string): number {
  const val = raw ?? fallback;
  if (colorMode === "indexed") {
    if (typeof val === "number" && Number.isInteger(val) && val >= 0) return val;
    throw new Error("Indexed sprite requires integer palette index for color");
  }
  if (typeof val === "number" && Number.isInteger(val)) return val >>> 0;
  if (typeof val === "string") return parseHex(val);
  throw new Error("RGBA sprite requires hex string (e.g. '#f2662e') or packed uint32 color");
}

function parsePoints(raw: unknown): Point[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error("points must be a non-empty array of [x, y] pairs");
  const out: Point[] = [];
  for (const item of raw) {
    if (!Array.isArray(item) || item.length < 2) throw new Error("Each point must be [x, y]");
    const x = Number(item[0]);
    const y = Number(item[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("Point coordinates must be finite numbers");
    out.push([Math.round(x), Math.round(y)]);
  }
  return out;
}

export const brushMcpTools: McpExtraTool[] = [
  {
    name: "brush_list",
    description: "List all built-in and custom Oxel pixel-art brushes (including tip kind, mode, size, spacing, and tags).",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["normal", "dither", "shade", "replace", "outline-aware"] },
      },
    },
    run: async (args) => {
      const { brushes, activeBrushId, symmetry } = useBrushStore.getState();
      const filterMode = typeof args.mode === "string" ? args.mode : null;
      const list = filterMode ? brushes.filter((b) => b.mode === filterMode) : brushes;
      return ok(
        JSON.stringify(
          {
            activeBrushId,
            globalSymmetry: symmetry,
            brushes: list.map((b) => ({
              id: b.id,
              name: b.name,
              builtin: Boolean(b.builtin),
              tipKind: b.tipKind,
              mode: b.mode,
              size: b.size,
              spacing: b.spacing,
              scatter: b.scatter,
              ditherPattern: b.ditherPattern,
              shadeDirection: b.shadeDirection,
              tags: b.tags,
            })),
          },
          null,
          2,
        ),
      );
    },
  },
  {
    name: "brush_create",
    description:
      "Create or save a custom Oxel pixel-art brush (with optional custom pixel bitmap rows like ['..#..','.###.','#####'] up to 32x32).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        author: { type: "string" },
        description: { type: "string" },
        tipKind: { type: "string", enum: ["pixel-perfect", "round", "square", "calligraphy", "texture", "custom"] },
        bitmapRows: {
          type: "array",
          items: { type: "string" },
          description: "Optional ASCII rows ('#' = painted, '.' = empty) up to 32x32 for custom tip bitmap.",
        },
        size: { type: "number", minimum: 1, maximum: 32 },
        spacing: { type: "number", minimum: 1, maximum: 32 },
        scatter: { type: "number", minimum: 0, maximum: 16 },
        jitter: { type: "number", minimum: 0, maximum: 1 },
        opacity: { type: "number", minimum: 0.05, maximum: 1 },
        mode: { type: "string", enum: ["normal", "dither", "shade", "replace", "outline-aware"] },
        ditherPattern: { type: "string", enum: ["bayer2", "bayer4", "checker", "sparse"] },
        ditherDensity: { type: "number", minimum: 0.05, maximum: 1 },
        shadeDirection: { type: "string", enum: ["lighten", "darken"] },
        shadeSteps: { type: "number", minimum: 1, maximum: 3 },
        calligraphyAngle: { type: "number", minimum: -90, maximum: 90 },
        pixelPerfect: { type: "boolean" },
        symmetry: {
          type: "object",
          properties: { x: { type: "boolean" }, y: { type: "boolean" } },
        },
        tags: { type: "array", items: { type: "string" } },
        select: { type: "boolean", description: "Select this brush as active (default true)." },
      },
      required: ["name"],
    },
    run: async (args) => {
      try {
        const raw: Record<string, unknown> = { ...args };
        if (Array.isArray(args.bitmapRows)) {
          const rows = args.bitmapRows.filter((r): r is string => typeof r === "string");
          if (rows.length > 0) {
            raw.customTip = bitmapFromRows(rows);
            if (!raw.tipKind) raw.tipKind = "custom";
          }
        }
        const normalized = normalizeBrush(raw);
        const saved = useBrushStore.getState().addBrush(normalized);
        if (args.select !== false) useBrushStore.getState().selectBrush(saved.id);
        return ok(`Saved custom brush "${saved.name}" (id: ${saved.id}, tip: ${saved.tipKind}, mode: ${saved.mode}, size: ${saved.size}).`);
      } catch (e) {
        return err(e instanceof Error ? e.message : String(e));
      }
    },
  },
  {
    name: "brush_delete",
    description: "Delete a custom brush by id (built-in brushes cannot be deleted).",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
    run: async (args) => {
      const id = String(args.id ?? "");
      const removed = useBrushStore.getState().deleteBrush(id);
      return removed ? ok(`Deleted custom brush "${id}".`) : err(`Brush "${id}" not found or is built-in.`);
    },
  },
  {
    name: "brush_stroke",
    description:
      "Stroke a polyline path onto the open Oxel sprite using any built-in or custom brush (supports normal, Bayer/checker/sparse dither, palette ramp shading, color replace, outline-aware, custom tips, scatter, and X/Y symmetry).",
    inputSchema: {
      type: "object",
      properties: {
        brushId: { type: "string", description: "Brush id from brush_list (defaults to active brush)." },
        points: {
          type: "array",
          items: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
          description: "Ordered list of [x, y] pixel coordinates along the stroke.",
        },
        layer: { type: "string", description: "Target layer id or name (defaults to active layer)." },
        frame: { type: "number", description: "0-based frame index (defaults to active frame)." },
        color: { description: "Palette index (indexed mode) or hex string (rgba mode)." },
        erase: { type: "boolean" },
        size: { type: "number", minimum: 1, maximum: 32 },
        mode: { type: "string", enum: ["normal", "dither", "shade", "replace", "outline-aware"] },
        ditherPattern: { type: "string", enum: ["bayer2", "bayer4", "checker", "sparse"] },
        ditherDensity: { type: "number", minimum: 0.05, maximum: 1 },
        shadeDirection: { type: "string", enum: ["lighten", "darken"] },
        symmetryX: { type: "boolean" },
        symmetryY: { type: "boolean" },
        seed: { type: "number" },
      },
      required: ["points"],
    },
    run: async (args) => {
      try {
        const st = useStore.getState();
        const session = st.session;
        const sprite = session?.doc.sprite;
        if (!session || !sprite) return err("No open sprite. Call create_sprite first.");

        const bStore = useBrushStore.getState();
        const baseBrush =
          (typeof args.brushId === "string"
            ? bStore.brushes.find((b) => b.id === args.brushId)
            : bStore.brushes.find((b) => b.id === bStore.activeBrushId)) ?? bStore.brushes[0];
        if (!baseBrush) return err("Brush not found.");

        const brush: BrushDefinition = {
          ...baseBrush,
          ...(typeof args.size === "number" ? { size: Math.max(1, Math.min(32, Math.round(args.size))) } : {}),
          ...(typeof args.mode === "string" ? { mode: args.mode as BrushMode } : {}),
          ...(typeof args.ditherPattern === "string" ? { ditherPattern: args.ditherPattern as BrushDitherPattern } : {}),
          ...(typeof args.ditherDensity === "number" ? { ditherDensity: Math.max(0.05, Math.min(1, args.ditherDensity)) } : {}),
          ...(typeof args.shadeDirection === "string" ? { shadeDirection: args.shadeDirection as BrushShadeDirection } : {}),
        };

        const layerArg = typeof args.layer === "string" ? args.layer : st.layerId;
        const layer =
          sprite.layers.find((l) => l.id === layerArg || l.name === layerArg) ??
          [...sprite.layers].reverse().find((l) => l.kind === "raster");
        if (!layer) return err("No target raster layer found.");

        const frameIdx = typeof args.frame === "number" && Number.isInteger(args.frame) ? args.frame : st.frame;
        const frame = sprite.frames[frameIdx];
        if (!frame) return err(`Frame index ${frameIdx} out of range (0..${sprite.frames.length - 1}).`);

        const pts = parsePoints(args.points);
        const erase = args.erase === true;
        const colorVal = erase ? 0 : parseColorValue(sprite.colorMode, args.color, st.color);

        const res = computeBrushStroke(sprite, layer.id, frame.id, pts, brush, {
          color: colorVal,
          erase,
          seed: typeof args.seed === "number" ? args.seed : undefined,
          symmetry: {
            x: typeof args.symmetryX === "boolean" ? args.symmetryX : bStore.symmetry.x,
            y: typeof args.symmetryY === "boolean" ? args.symmetryY : bStore.symmetry.y,
          },
        });

        if (!res.command) return ok(`Brush "${brush.name}" made 0 pixel changes.`);
        const applied = session.dispatch(res.command, "agent");
        if (!applied) return err("Failed to apply brush stroke command.");
        return ok(`Stroked "${brush.name}" (${brush.mode}, ${res.pixelCount} px) on layer "${layer.name}" frame ${frameIdx}.`);
      } catch (e) {
        return err(e instanceof Error ? e.message : String(e));
      }
    },
  },
  {
    name: "brush_export_oxcel",
    description:
      "Export a single brush or multiple brushes as a shareable .oxcel file (writes to disk if path is given, or returns .oxcel text).",
    inputSchema: {
      type: "object",
      properties: {
        brushId: { type: "string", description: "Single brush id to export." },
        brushIds: { type: "array", items: { type: "string" }, description: "Multiple brush ids to export as a pack." },
        packName: { type: "string" },
        author: { type: "string" },
        path: { type: "string", description: "Optional absolute file path ending in .oxcel." },
      },
    },
    run: async (args) => {
      try {
        const store = useBrushStore.getState();
        let exported: { text: string; bytes: Uint8Array; count: number };
        if (Array.isArray(args.brushIds) && args.brushIds.length > 0) {
          const ids = args.brushIds.map(String);
          const r = store.exportPackOxcel(
            ids,
            typeof args.packName === "string" ? args.packName : "Oxel Brush Pack",
            typeof args.author === "string" ? args.author : "Artist",
          );
          exported = { text: r.text, bytes: r.bytes, count: ids.length };
        } else {
          const id = typeof args.brushId === "string" ? args.brushId : store.activeBrushId;
          const r = store.exportBrushOxcel(id);
          exported = { text: r.text, bytes: r.bytes, count: 1 };
        }

        if (typeof args.path === "string" && args.path.trim()) {
          if (!native) return err("Writing .oxcel to disk requires the desktop Tauri runtime.");
          await writeFile(args.path, exported.bytes);
          return ok(`Exported ${exported.count} brush(es) to ${args.path}`);
        }
        return ok(exported.text);
      } catch (e) {
        return err(e instanceof Error ? e.message : String(e));
      }
    },
  },
  {
    name: "brush_import_oxcel",
    description: "Import a .oxcel brush or brush-pack file from disk (path) or inline .oxcel content string.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute path to a .oxcel file." },
        content: { type: "string", description: "Inline .oxcel text (with OXCEL1 header or JSON)." },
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
        const { pkg, imported } = useBrushStore.getState().importOxcel(input);
        return ok(
          `Imported ${imported.length} brush(es) from "${pkg.name}" (${pkg.kind}): ${imported.map((b) => b.id).join(", ")}`,
        );
      } catch (e) {
        return err(e instanceof Error ? e.message : String(e));
      }
    },
  },
];
