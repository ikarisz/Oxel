import { composite, paintReferenceSoft, parseHex, renderForAI, softBrushBatch, softBrushStroke } from "@oxel/core";
import { z } from "zod";
import { drawableLayer, FrameRef, LayerRef, Preview, resolveFrames, sprite } from "../helpers";
import { defineTool, image, ok, text, ToolError } from "../registry";

const SoftPointSchema = z.object({
  x: z.number(),
  y: z.number(),
  pressure: z.number().min(0.05).max(1).optional(),
});

const SoftStrokeFields = {
  points: z.array(SoftPointSchema).min(1).max(2048),
  size: z.number().min(1).max(128).default(8),
  hardness: z.number().min(0).max(1).default(0.35),
  opacity: z.number().min(0).max(1).default(0.85),
  flow: z.number().min(0).max(1).default(0.75),
  spacing: z.number().min(0.05).max(2).default(0.25),
  color: z.union([z.number().int().min(0), z.string()]).default("#f2662e"),
  taper: z.number().min(0).max(1).default(0),
  colorJitter: z.number().min(0).max(0.35).default(0),
  bristles: z.number().int().min(1).max(7).default(1),
  erase: z.boolean().default(false),
};

export const softBrushTool = defineTool({
  name: "soft_brush",
  group: "drawing",
  description:
    "Paint a soft/anti-aliased brush stroke (Non-Pixel Art / digital painting, PLAN.md §18.2). Supports SDF Gaussian falloff (hardness 0..1), taper (pointed ends), bristles (oil texture), colorJitter, opacity, flow, spacing, and pen pressure per point. Best on colorMode:'rgba'.",
  input: z.object({
    layer: LayerRef,
    frame: FrameRef,
    ...SoftStrokeFields,
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const l = drawableLayer(s, i.layer);
    const frame = resolveFrames(s, { frame: i.frame })[0]!;
    const col = typeof i.color === "string" ? parseHex(i.color) : i.color;

    const { command, region } = softBrushStroke(s, l.id, frame.id, i.points, {
      size: i.size,
      hardness: i.hardness,
      opacity: i.opacity,
      flow: i.flow,
      spacing: i.spacing,
      color: col,
      taper: i.taper,
      colorJitter: i.colorJitter,
      bristles: i.bristles,
      erase: i.erase,
    });

    if (!command || !region) {
      return ok(text("soft_brush made 0 pixel changes."));
    }
    host.apply([command], `soft_brush ${l.name}`);

    const msg = text(`Painted soft stroke (${i.points.length} pts, size ${i.size}, hardness ${i.hardness}) on "${l.name}"`);
    if (i.preview) {
      return ok(msg, image(renderForAI(composite(s, frame.id), { scale: 1, grid: false })));
    }
    return ok(msg);
  },
});

export const softBrushBatchTool = defineTool({
  name: "soft_brush_batch",
  group: "drawing",
  description:
    "Paint 1..250 soft/anti-aliased painterly strokes in one atomic undoable batch (ideal for digital paintings, washes, impasto skies, portraits, and lighting passes on colorMode:'rgba').",
  input: z.object({
    layer: LayerRef,
    frame: FrameRef,
    strokes: z.array(z.object(SoftStrokeFields)).min(1).max(250),
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const l = drawableLayer(s, i.layer);
    const frame = resolveFrames(s, { frame: i.frame })[0]!;

    const mapped = i.strokes.map((st) => ({
      ...st,
      color: typeof st.color === "string" ? parseHex(st.color) : st.color,
    }));

    const { command, appliedCount } = softBrushBatch(s, l.id, frame.id, mapped);
    if (!command) return ok(text("soft_brush_batch made 0 pixel changes."));
    host.apply([command], `soft_brush_batch (${appliedCount} strokes)`);

    const msg = text(`Painted ${appliedCount} soft strokes on "${l.name}".`);
    if (i.preview) {
      return ok(msg, image(renderForAI(composite(s, frame.id), { scale: 1, grid: false })));
    }
    return ok(msg);
  },
});

export const paintReferenceSoftTool = defineTool({
  name: "paint_reference_soft",
  group: "reference",
  description:
    "Paint a loaded reference image onto an RGBA layer using multi-scale gradient-aligned soft brush strokes (coarse atmospheric wash -> midtone blocking -> fine sfumato detail). Requires colorMode:'rgba'.",
  input: z.object({
    ref: z.string().min(1).describe("Reference id or name from list_references"),
    layer: LayerRef,
    frame: FrameRef,
    detail: z.enum(["low", "medium", "high"]).default("high"),
    hardness: z.number().min(0).max(1).default(0.25),
    opacity: z.number().min(0.2).max(1).default(0.88),
    preview: Preview,
  }),
  mutates: true,
  async run(host, i) {
    const s = sprite(host);
    if (s.colorMode !== "rgba") {
      throw new ToolError('paint_reference_soft requires colorMode: "rgba".');
    }
    const l = drawableLayer(s, i.layer);
    const frame = resolveFrames(s, { frame: i.frame })[0]!;
    const refs = await host.listReferences();
    const r = refs.find((x) => x.id === i.ref || x.name === i.ref);
    if (!r) {
      throw new ToolError(`Reference "${i.ref}" not found. Available: ${refs.map((x) => x.name).join(", ") || "none"}`);
    }
    const refImg = await host.getReference(r.id);

    const { command, strokeCount } = paintReferenceSoft(s, l.id, frame.id, refImg, {
      detail: i.detail,
      hardness: i.hardness,
      opacity: i.opacity,
    });
    if (!command) return ok(text("paint_reference_soft produced no changes."));

    host.apply([command], `paint_reference_soft ${r.name}`);

    const msg = text(`Painted "${r.name}" onto "${l.name}" using ${strokeCount} soft brush strokes (${i.detail} detail).`);
    if (i.preview) {
      return ok(msg, image(renderForAI(composite(s, frame.id), { scale: 1, grid: false })));
    }
    return ok(msg);
  },
});

export const softPaintingTools = [softBrushTool, softBrushBatchTool, paintReferenceSoftTool];
