import { hueShiftRamp, makeLayer, newId, parseHex, toHex, type Command, type LayerRole } from "@oxel/core";
import { z } from "zod";
import { frame, frameIndex, FrameRef, layer, LayerRef, sprite } from "../helpers";
import { defineTool, ok, text, ToolError } from "../registry";

const Role = z.enum(["reference", "sketch", "lineart", "base", "shade", "highlight", "outline", "fx", "normal", "emissive", "other"]);
const Blend = z.enum(["normal", "multiply", "screen", "add", "overlay"]);
const Hex = z.string().regex(/^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, 'use "#rrggbb"');

export const createSprite = defineTool({
  name: "create_sprite",
  group: "document",
  description:
    "Start a new sprite (replaces nothing unless replace:true). Indexed mode is preferred for pixel art: palette index 0 is transparent, colors[0] you pass becomes index 1. Optionally define ramps by color index (1-based in the palette you pass).",
  input: z.object({
    width: z.number().int().min(1).max(1024),
    height: z.number().int().min(1).max(1024),
    colorMode: z.enum(["indexed", "rgba"]).default("indexed"),
    palette: z.array(Hex).max(255).optional().describe("Colors for indices 1..n"),
    ramps: z.array(z.object({ name: z.string(), indices: z.array(z.number().int().min(1)), note: z.string().optional() })).optional(),
    replace: z.boolean().optional(),
  }),
  mutates: true,
  run(host, i) {
    if (host.doc.sprite && !i.replace) throw new ToolError("A sprite already exists. Pass replace:true to start over.");
    const colors = [0, ...(i.palette ?? []).map(parseHex)];
    const cmds: Command[] = [{ t: "sprite.create", width: i.width, height: i.height, colorMode: i.colorMode, palette: colors, frameId: newId("frm") }];
    if (i.ramps?.length) cmds.push({ t: "palette.ramps", ramps: i.ramps.map((r) => ({ id: newId("rmp"), name: r.name, indices: r.indices, ...(r.note ? { note: r.note } : {}) })) });
    host.apply(cmds, "create sprite");
    return ok(text(`Created ${i.width}x${i.height} ${i.colorMode} sprite with ${colors.length - 1} colors and 1 frame. Next: add layers (layer_add).`));
  },
});

export const paletteSet = defineTool({
  name: "palette_set",
  group: "document",
  description: "Replace the palette. colors[0] → index 1 (index 0 stays transparent). Existing pixels keep their indices.",
  input: z.object({ colors: z.array(Hex).min(1).max(255) }),
  mutates: true,
  run(host, i) {
    sprite(host);
    host.apply([{ t: "palette.set", colors: [0, ...i.colors.map(parseHex)] }], "set palette");
    return ok(text(`Palette: ${i.colors.map((c, n) => `${n + 1}=${c}`).join(" ")}`));
  },
});

export const paletteAdd = defineTool({
  name: "palette_add",
  group: "document",
  description: "Append colors to the palette; returns their new indices.",
  input: z.object({ colors: z.array(Hex).min(1).max(255) }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const start = s.palette.colors.length;
    if (start + i.colors.length > 256) throw new ToolError(`Palette would exceed 256 colors (has ${start}).`);
    host.apply([{ t: "palette.set", colors: [...s.palette.colors, ...i.colors.map(parseHex)] }], "add colors");
    return ok(text(i.colors.map((c, n) => `${start + n}=${c}`).join(" ")));
  },
});

export const rampSet = defineTool({
  name: "ramp_set",
  group: "document",
  description: "Define color ramps (palette indices ordered dark → light). Shading tools move along these ramps.",
  input: z.object({ ramps: z.array(z.object({ name: z.string(), indices: z.array(z.number().int().min(1)).min(2), note: z.string().optional() })) }),
  mutates: true,
  run(host, i) {
    sprite(host);
    host.apply([{ t: "palette.ramps", ramps: i.ramps.map((r) => ({ id: newId("rmp"), name: r.name, indices: r.indices, ...(r.note ? { note: r.note } : {}) })) }], "set ramps");
    return ok(text(`Ramps: ${i.ramps.map((r) => `${r.name}[${r.indices.join(",")}]`).join(" ")}`));
  },
});

export const paletteGenerate = defineTool({
  name: "palette_generate",
  group: "document",
  description:
    "Generate hue-shifted ramps from base colors (shadows shift cool, highlights warm) and APPEND them to the palette as ramps. Returns the new indices per ramp.",
  input: z.object({
    ramps: z.array(z.object({ name: z.string(), base: Hex, steps: z.number().int().min(2).max(8).default(5) })).min(1),
    hueShift: z.number().min(0).max(40).default(12),
    satShift: z.number().min(0).max(0.5).default(0.1),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const colors = [...s.palette.colors];
    const ramps = [...s.palette.ramps];
    const lines: string[] = [];
    for (const r of i.ramps) {
      const cs = hueShiftRamp(parseHex(r.base), r.steps, i.hueShift, i.satShift);
      const start = colors.length;
      colors.push(...cs);
      const indices = cs.map((_, n) => start + n);
      ramps.push({ id: newId("rmp"), name: r.name, indices });
      lines.push(`${r.name}: ${indices.map((ix, n) => `${ix}=${toHex(cs[n]!)}`).join(" ")}`);
    }
    if (colors.length > 256) throw new ToolError("Palette would exceed 256 colors.");
    host.apply([{ t: "palette.set", colors }, { t: "palette.ramps", ramps }], "generate ramps");
    return ok(text(lines.join("\n")));
  },
});

export const canvasResize = defineTool({
  name: "canvas_resize",
  group: "document",
  description:
    "Change the canvas size without scaling pixels. anchor c (default) keeps the drawing centered (rig pivots and slices move with it); tl keeps the top-left fixed. Use it when an animation clips at the canvas edge (motion_report warns) or a design needs more room.",
  input: z.object({ width: z.number().int().min(1).max(1024), height: z.number().int().min(1).max(1024), anchor: z.enum(["c", "tl"]).default("c") }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const [w0, h0] = [s.width, s.height];
    host.apply([{ t: "sprite.resize", width: i.width, height: i.height, anchor: i.anchor }], "resize canvas");
    const ox = i.anchor === "c" ? Math.floor((i.width - w0) / 2) : 0, oy = i.anchor === "c" ? Math.floor((i.height - h0) / 2) : 0;
    return ok(text(`Canvas ${w0}x${h0} → ${i.width}x${i.height}; content moved by ${ox},${oy}${ox || oy ? " (update any coordinates you noted)" : ""}.`));
  },
});

export const layerAdd = defineTool({
  name: "layer_add",
  group: "document",
  description:
    "Add a layer. Roles: reference/sketch (not exported), lineart, base, shade, highlight, outline, fx, normal, emissive, other. Use clipToBelow for shade/highlight layers so they stay inside the base. Position: above (layer ref) or index (0 = bottom); default top.",
  input: z.object({
    name: z.string().min(1),
    role: Role.default("other"),
    kind: z.enum(["raster", "group", "reference"]).optional(),
    above: LayerRef.optional(),
    index: z.number().int().min(0).optional(),
    parent: LayerRef.optional().describe("Group layer to put this layer in"),
    opacity: z.number().min(0).max(1).optional(),
    blend: Blend.optional(),
    clipToBelow: z.boolean().optional(),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    if (s.layers.some((l) => l.name === i.name)) throw new ToolError(`A layer named "${i.name}" already exists.`);
    const over: Parameters<typeof makeLayer>[2] = {};
    if (i.kind) over.kind = i.kind;
    if (i.opacity !== undefined) over.opacity = i.opacity;
    if (i.blend) over.blend = i.blend;
    if (i.clipToBelow !== undefined) over.clipToBelow = i.clipToBelow;
    if (i.parent) over.parentId = layer(s, i.parent).id;
    const l = makeLayer(i.name, i.role as LayerRole, over);
    const index = i.above ? s.layers.indexOf(layer(s, i.above)) + 1 : i.index ?? s.layers.length;
    host.apply([{ t: "layer.add", layer: l, index: Math.min(index, s.layers.length) }], `add layer ${i.name}`);
    return ok(text(`Added layer "${l.name}" (${l.id}) role=${l.role} at index ${index}.`));
  },
});

export const layerUpdate = defineTool({
  name: "layer_update",
  group: "document",
  description: "Change layer properties (name, role, visible, locked, alphaLock, opacity, blend, clipToBelow, exportable).",
  input: z.object({
    layer: LayerRef,
    patch: z.object({
      name: z.string().optional(),
      role: Role.optional(),
      visible: z.boolean().optional(),
      locked: z.boolean().optional(),
      alphaLock: z.boolean().optional(),
      opacity: z.number().min(0).max(1).optional(),
      blend: Blend.optional(),
      clipToBelow: z.boolean().optional(),
      exportable: z.boolean().optional(),
    }),
  }),
  mutates: true,
  run(host, i) {
    const l = layer(sprite(host), i.layer);
    host.apply([{ t: "layer.update", id: l.id, patch: i.patch }], `update layer ${l.name}`);
    return ok(text(`Updated "${l.name}": ${JSON.stringify(i.patch)}`));
  },
});

export const layerMove = defineTool({
  name: "layer_move",
  group: "document",
  description: "Move a layer to an index (0 = bottom) or above another layer, optionally into a group.",
  input: z.object({ layer: LayerRef, index: z.number().int().min(0).optional(), above: LayerRef.optional(), parent: LayerRef.optional() }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const l = layer(s, i.layer);
    let index = i.index ?? s.layers.length - 1;
    if (i.above) {
      const a = s.layers.indexOf(layer(s, i.above));
      index = a >= s.layers.indexOf(l) ? a : a + 1;
    }
    const cmd: Command = { t: "layer.move", id: l.id, index: Math.min(index, s.layers.length - 1) };
    if (i.parent) cmd.parentId = layer(s, i.parent).id;
    host.apply([cmd], `move layer ${l.name}`);
    return ok(text(`Moved "${l.name}" to index ${cmd.index}.`));
  },
});

export const layerRemove = defineTool({
  name: "layer_remove",
  group: "document",
  description: "Delete a layer and its pixels in all frames.",
  input: z.object({ layer: LayerRef }),
  mutates: true,
  run(host, i) {
    const l = layer(sprite(host), i.layer);
    host.apply([{ t: "layer.remove", id: l.id }], `remove layer ${l.name}`);
    return ok(text(`Removed "${l.name}".`));
  },
});

export const layerDuplicate = defineTool({
  name: "layer_duplicate",
  group: "document",
  description: "Duplicate a layer with its pixels in every frame, placed above the original.",
  input: z.object({ layer: LayerRef, name: z.string().optional() }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const l = layer(s, i.layer);
    if (l.kind === "group") throw new ToolError("Duplicating groups is not supported; duplicate the child layers.");
    const copy = { ...structuredCloneLayer(l), id: newId("lyr"), name: i.name ?? `${l.name} copy` };
    const cmds: Command[] = [{ t: "layer.add", layer: copy, index: s.layers.indexOf(l) + 1 }];
    for (const f of s.frames) cmds.push(...copyCelCmds(s, l.id, f.id, copy.id, f.id));
    host.apply(cmds, `duplicate layer ${l.name}`);
    return ok(text(`Duplicated "${l.name}" → "${copy.name}" (${copy.id}).`));
  },
});

const structuredCloneLayer = <T extends object>(l: T): T => JSON.parse(JSON.stringify(l)) as T;

import { celBounds, encodePixels, readRegion, resolveCel, celKey, type Sprite } from "@oxel/core";
export function copyCelCmds(s: Sprite, fromLayer: string, fromFrame: string, toLayer: string, toFrame: string): Command[] {
  const cel = resolveCel(s, celKey(fromLayer, fromFrame));
  const r = celBounds(s, cel);
  if (!r) return [];
  return [{ t: "cel.patch", layerId: toLayer, frameId: toFrame, region: r, data: encodePixels(readRegion(s, cel, r)) }];
}

export const frameAdd = defineTool({
  name: "frame_add",
  group: "document",
  description: "Add a frame at index (default end). copyFrom duplicates all pixels of another frame (recommended for animation).",
  input: z.object({ index: z.number().int().min(0).optional(), copyFrom: FrameRef.optional(), durationMs: z.number().int().min(1).max(65535).optional(), count: z.number().int().min(1).max(64).optional() }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const src = i.copyFrom !== undefined ? frame(s, i.copyFrom) : undefined;
    const n = i.count ?? 1;
    const cmds: Command[] = [];
    const ids: string[] = [];
    for (let k = 0; k < n; k++) {
      const id = newId("frm");
      ids.push(id);
      const cmd: Command = { t: "frame.add", frame: { id, durationMs: i.durationMs ?? src?.durationMs ?? 100 }, index: (i.index ?? s.frames.length) + k };
      if (src) cmd.copyFrom = src.id;
      cmds.push(cmd);
    }
    host.apply(cmds, "add frames");
    return ok(text(`Added ${n} frame(s): ${ids.map((id) => `${frameIndex(s, frame(s, id))}=${id}`).join(", ")}`));
  },
});

export const frameUpdate = defineTool({
  name: "frame_update",
  group: "document",
  description: "Set frame duration(s) in ms. frames may be a list or 'all'.",
  input: z.object({ frames: z.union([z.literal("all"), z.array(FrameRef)]), durationMs: z.number().int().min(1).max(65535) }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const fs = i.frames === "all" ? s.frames : i.frames.map((r) => frame(s, r));
    host.apply(fs.map((f) => ({ t: "frame.update", id: f.id, patch: { durationMs: i.durationMs } })), "set durations");
    return ok(text(`Set ${fs.length} frame(s) to ${i.durationMs}ms.`));
  },
});

export const frameMove = defineTool({
  name: "frame_move",
  group: "document",
  description: "Move a frame to a new index.",
  input: z.object({ frame: FrameRef, index: z.number().int().min(0) }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const f = frame(s, i.frame);
    host.apply([{ t: "frame.move", id: f.id, index: Math.min(i.index, s.frames.length - 1) }], "move frame");
    return ok(text(`Moved frame ${f.id} to ${i.index}.`));
  },
});

export const frameRemove = defineTool({
  name: "frame_remove",
  group: "document",
  description: "Delete frames (tags shrink accordingly).",
  input: z.object({ frames: z.array(FrameRef).min(1) }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const fs = i.frames.map((r) => frame(s, r));
    host.apply(fs.map((f) => ({ t: "frame.remove", id: f.id })), "remove frames");
    return ok(text(`Removed ${fs.length} frame(s).`));
  },
});

export const tagSet = defineTool({
  name: "tag_set",
  group: "document",
  description: "Create or update an animation tag (named frame range, e.g. idle 0-3, run 4-11).",
  input: z.object({ name: z.string().min(1), from: z.number().int().min(0), to: z.number().int().min(0), direction: z.enum(["forward", "reverse", "pingpong"]).default("forward") }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const existing = s.tags.find((t) => t.name === i.name);
    host.apply([{ t: "tag.set", tag: { id: existing?.id ?? newId("tag"), name: i.name, from: i.from, to: i.to, direction: i.direction } }], `tag ${i.name}`);
    return ok(text(`Tag "${i.name}" = frames ${i.from}..${i.to} (${i.direction}).`));
  },
});

export const tagRemove = defineTool({
  name: "tag_remove",
  group: "document",
  description: "Delete an animation tag (frames are kept).",
  input: z.object({ name: z.string() }),
  mutates: true,
  run(host, i) {
    const t = sprite(host).tags.find((x) => x.name === i.name || x.id === i.name);
    if (!t) throw new ToolError(`Tag "${i.name}" not found.`);
    host.apply([{ t: "tag.remove", id: t.id }], `remove tag ${t.name}`);
    return ok(text(`Removed tag "${t.name}".`));
  },
});

export const documentTools = [createSprite, canvasResize, paletteSet, paletteAdd, rampSet, paletteGenerate, layerAdd, layerUpdate, layerMove, layerRemove, layerDuplicate, frameAdd, frameUpdate, frameMove, frameRemove, tagSet, tagRemove];
