/**
 * Human-hand techniques that span frames: secondary motion (capes, hair, plumes, tails) and
 * sub-pixel luminance motion. Single-frame shapes (capsule, blade, smear, ribbon) are `draw` ops.
 */
import { drapedRibbon, simulateCyclicChain, subpixelShift, taperedCapsule, worldPoint, type Frame, type Grid, type Point, type Sprite } from "@oxel/core";
import { z } from "zod";
import {
  commitGrids,
  drawableLayer,
  emptyGrid,
  frameIndex,
  FrameRef,
  FramesRef,
  LayerRef,
  PointSchema,
  Preview,
  readGrid,
  resolveFrames,
  sprite,
} from "../helpers";
import { defineTool, ok, text, ToolError } from "../registry";

const VecSchema = z.tuple([z.number().min(-8).max(8), z.number().min(-8).max(8)]);

export function rampByName(s: Sprite, name: string) {
  const r = s.palette.ramps.find((x) => x.name === name || x.id === name);
  if (!r) throw new ToolError(`Ramp "${name}" not found. Ramps: ${s.palette.ramps.map((x) => x.name).join(", ") || "none (use ramp_set)"}`);
  return r;
}

/** Copy a mask of palette indices onto a sprite grid (indexed → index, rgba → its color). */
export function stampIndices(s: Sprite, target: Grid, src: Uint8Array) {
  for (let p = 0; p < src.length; p++) if (src[p]) target[p] = s.colorMode === "indexed" ? src[p]! : s.palette.colors[src[p]!]!;
}

function framesOfTag(s: Sprite, tag: string): Frame[] {
  const t = s.tags.find((x) => x.name === tag || x.id === tag);
  if (!t) throw new ToolError(`Tag "${tag}" not found. Tags: ${s.tags.map((x) => x.name).join(", ") || "none"}`);
  return s.frames.slice(t.from, t.to + 1);
}

export const followChain = defineTool({
  name: "follow_chain",
  group: "animation",
  description:
    'Draw a cape, scarf, hair, plume or tail that lags behind the body, on every frame of a loop (last frame flows into the first). Pin it to a rig part with anchor {part, at:[x,y] on the rest frame} so it follows the pose, or pass anchors (one point per frame). shape "ribbon" = cloth with moving folds, hanging from an edge anchor → anchor+edge; shape "strand" = tapered strand (radius start→end). Colors come only from the ramp. Replaces the layer\'s pixels on those frames; run after rig_bake, on a layer that is not a rig part.',
  input: z.object({
    layer: LayerRef,
    tag: z.string().optional().describe("Animate the frames of this tag (or pass frames)"),
    frames: FramesRef,
    anchor: z.object({ part: z.string(), at: PointSchema }).optional(),
    anchors: z.array(PointSchema).min(1).max(256).optional(),
    shape: z.enum(["ribbon", "strand"]).default("ribbon"),
    ramp: z.string(),
    length: z.number().min(2).max(256).describe("Length in pixels at rest"),
    edge: z.tuple([z.number(), z.number()]).default([0, 6]).describe("ribbon: vector from the first pinned corner to the second, e.g. [6,0] across the shoulders"),
    radius: z.tuple([z.number().min(0.4).max(32), z.number().min(0.4).max(32)]).default([1.8, 0.8]).describe("strand: [root, tip]"),
    segments: z.number().int().min(2).max(12).default(4),
    gravity: VecSchema.default([0, 0.5]),
    wind: VecSchema.default([-0.65, 0]).describe("Constant pull; [-0.65,0] trails left behind a right-facing walk"),
    flutter: z.number().min(0).max(2).default(0.18),
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const l = drawableLayer(s, i.layer);
    if (i.tag && i.frames !== undefined) throw new ToolError('Pass either "tag" or "frames", not both.');
    if (s.rig?.parts.some((p) => p.layerId === l.id)) throw new ToolError(`Layer "${l.name}" is a rig part: rig_bake would overwrite the chain. Use a separate layer.`);
    const fs = i.tag ? framesOfTag(s, i.tag) : resolveFrames(s, i);
    if (!i.anchor === !i.anchors) throw new ToolError('Pass exactly one of "anchor" (rig part) or "anchors" (one point per frame).');

    let pins: Point[];
    if (i.anchor) {
      const { part: name, at } = i.anchor;
      const part = s.rig?.parts.find((p) => p.name === name || p.id === name);
      if (!s.rig || !part) throw new ToolError(`Rig part "${name}" not found. Parts: ${s.rig?.parts.map((p) => p.name).join(", ") || "none (rig_define first)"}`);
      pins = fs.map((f) => worldPoint(s.rig!, f.id, part.id, at));
    } else {
      if (i.anchors!.length !== fs.length) throw new ToolError(`anchors has ${i.anchors!.length} point(s) for ${fs.length} frame(s).`);
      pins = i.anchors!;
    }
    pins = pins.map(([x, y]) => [x + 0.5, y + 0.5]);

    const ramp = rampByName(s, i.ramp).indices;
    const opts = { segments: i.segments, segLen: i.length / i.segments, gravity: i.gravity, wind: i.wind, flutter: i.flutter, damping: 0.78 };
    const a = simulateCyclicChain(pins, opts);
    const b = i.shape === "ribbon" ? simulateCyclicChain(pins.map(([x, y]) => [x + i.edge[0], y + i.edge[1]]), opts) : [];
    const { width: w, height: h } = s;
    let clipped = false;
    const edits = fs.map((f, k) => {
      const px = i.shape === "ribbon"
        ? drapedRibbon(w, h, a[k]!, b[k]!, ramp, k / fs.length)
        : taperedCapsule(w, h, a[k]!, i.radius[0], i.radius[1], ramp[Math.floor((ramp.length - 1) / 2)]!, { curve: true });
      for (const [x, y] of [...a[k]!, ...(b[k] ?? [])]) if (x < 0 || y < 0 || x >= w || y >= h) clipped = true;
      const after = emptyGrid(s);
      stampIndices(s, after, px);
      return { layer: l, frameId: f.id, before: readGrid(s, l.id, f.id), after };
    });
    const out = commitGrids(host, `follow chain ${l.name}`, edits, i.preview !== false);
    if (clipped) out.push(text("warning: the chain reaches past the canvas edge on some frames; shorten it or move the anchor."));
    return ok(...out);
  },
});

export const subpixelShiftTool = defineTool({
  name: "subpixel_shift",
  group: "animation",
  description:
    "Suggest motion smaller than one pixel: the silhouette stays exactly the same while shading moves one ramp step along [dx,dy] (breathing, idle sway, cloth shimmer). Zero pixel boil. With several frames, `cycle:true` eases out and back over the list. Values under 0.5 do nothing. Indexed sprites only.",
  input: z.object({
    layer: LayerRef,
    frame: FrameRef.optional(),
    frames: FramesRef,
    shift: z.tuple([z.number().min(-1).max(1), z.number().min(-1).max(1)]),
    cycle: z.boolean().default(false),
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    if (s.colorMode !== "indexed") throw new ToolError("subpixel_shift works on indexed sprites (ramps are palette indices).");
    if (!s.palette.ramps.length) throw new ToolError("No ramps defined. Call ramp_set or palette_generate first.");
    const l = drawableLayer(s, i.layer);
    const fs = resolveFrames(s, i);
    const edits = fs.map((f, k) => {
      const t = i.cycle ? Math.sin((k / fs.length) * Math.PI) : 1;
      const before = readGrid(s, l.id, f.id);
      return { layer: l, frameId: f.id, before, after: subpixelShift(before, s.width, s.height, s.palette.ramps, i.shift[0] * t, i.shift[1] * t) };
    });
    const out = commitGrids(host, `subpixel shift ${l.name}`, edits, i.preview !== false);
    out.push(text(`frames ${fs.map((f) => frameIndex(s, f)).join(",")}; silhouette unchanged`));
    return ok(...out);
  },
});

export const handmadeTools = [followChain, subpixelShiftTool];
