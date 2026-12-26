import {
  asepriteJson,
  celBounds,
  celKey,
  composite,
  encodePixels,
  floodMask,
  godotSpriteFrames,
  hueShiftRamp,
  LIMITS,
  makeLayer,
  newId,
  packSheet,
  parseHex,
  phaserFiles,
  polygon,
  readRegion,
  resolveCel,
  toHex,
  unitySlices,
  type Command,
  type Grid,
  type LayerRole,
  type Sprite,
} from "@oxel/core";
import { z } from "zod";
import {
  clampRegion,
  color,
  ColorValue,
  commitGrids,
  drawableLayer,
  emptyGrid,
  frame,
  frameIndex,
  FrameRef,
  FramesRef,
  layer,
  LayerRef,
  PointSchema,
  Preview,
  readGrid,
  RegionSchema,
  resolveFrames,
  resolveSingleFrame,
  sprite,
} from "../helpers";
import { defineTool, image, ok, text, ToolError } from "../registry";

const Role = z.enum(["reference", "sketch", "lineart", "base", "shade", "highlight", "outline", "fx", "normal", "emissive", "other"]);
const Blend = z.enum(["normal", "multiply", "screen", "add", "overlay"]);
const Hex = z.string().regex(/^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, 'use "#rrggbb"');

export const createSprite = defineTool({
  name: "create_sprite",
  group: "document",
  description:
    "Start a new sprite (replaces nothing unless replace:true). Indexed mode is preferred for pixel art: palette index 0 is transparent, colors[0] you pass becomes index 1. Optionally define ramps by color index (1-based in the palette you pass).",
  input: z.object({
    width: z.number().int().min(1).max(LIMITS.maxSize),
    height: z.number().int().min(1).max(LIMITS.maxSize),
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
    "Change the canvas size without scaling pixels. anchor c (default) keeps the drawing centered (rig pivots and slices move with it); tl keeps the top-left fixed.",
  input: z.object({ width: z.number().int().min(1).max(LIMITS.maxSize), height: z.number().int().min(1).max(LIMITS.maxSize), anchor: z.enum(["c", "tl"]).default("c") }),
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
    const rawIndex = i.above ? s.layers.indexOf(layer(s, i.above)) + 1 : i.index ?? s.layers.length;
    const index = Math.min(rawIndex, s.layers.length);
    host.apply([{ t: "layer.add", layer: l, index }], `add layer ${i.name}`);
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
      name: z.string().min(1).optional(),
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
    const s = sprite(host);
    const l = layer(s, i.layer);
    if (i.patch.name && i.patch.name !== l.name && s.layers.some((x) => x.id !== l.id && x.name === i.patch.name)) {
      throw new ToolError(`A layer named "${i.patch.name}" already exists.`);
    }
    host.apply([{ t: "layer.update", id: l.id, patch: i.patch }], `update layer ${l.name}`);
    return ok(text(`Updated "${l.name}": ${JSON.stringify(i.patch)}`));
  },
});

export const layerMove = defineTool({
  name: "layer_move",
  group: "document",
  description: "Move a layer to an index (0 = bottom) or above another layer. Preserves its current group parent unless `parent` is passed (pass `parent: null` to unparent).",
  input: z.object({
    layer: LayerRef,
    index: z.number().int().min(0).optional(),
    above: LayerRef.optional(),
    parent: z.union([LayerRef, z.null()]).optional(),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const l = layer(s, i.layer);
    let index = i.index ?? s.layers.length - 1;
    if (i.above) {
      const a = s.layers.indexOf(layer(s, i.above));
      index = a >= s.layers.indexOf(l) ? a : a + 1;
    }
    const clamped = Math.min(index, s.layers.length - 1);
    const cmd: Command = { t: "layer.move", id: l.id, index: clamped };
    if (i.parent === null) {
      // Explicitly unparent (leave parentId undefined)
    } else if (i.parent !== undefined) {
      cmd.parentId = layer(s, i.parent).id;
    } else if (l.parentId) {
      // Preserve existing group parent
      cmd.parentId = l.parentId;
    }
    host.apply([cmd], `move layer ${l.name}`);
    return ok(text(`Moved "${l.name}" to index ${clamped}.`));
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
  input: z.object({ layer: LayerRef, name: z.string().min(1).optional() }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const l = layer(s, i.layer);
    if (l.kind === "group") throw new ToolError("Duplicating groups is not supported; duplicate the child layers.");
    let name = i.name;
    if (name !== undefined) {
      if (s.layers.some((x) => x.name === name)) throw new ToolError(`A layer named "${name}" already exists.`);
    } else {
      name = `${l.name} copy`;
      let n = 2;
      while (s.layers.some((x) => x.name === name)) name = `${l.name} copy ${n++}`;
    }
    const copy = { ...structuredCloneLayer(l), id: newId("lyr"), name };
    const cmds: Command[] = [{ t: "layer.add", layer: copy, index: s.layers.indexOf(l) + 1 }];
    for (const f of s.frames) cmds.push(...copyCelCmds(s, l.id, f.id, copy.id, f.id));
    host.apply(cmds, `duplicate layer ${l.name}`);
    return ok(text(`Duplicated "${l.name}" → "${copy.name}" (${copy.id}).`));
  },
});

export const mergeLayers = defineTool({
  name: "merge_layers",
  group: "document",
  description:
    "Merge multiple raster layers (in z-order) into the bottom-most source layer or an explicit `target` layer across all frames (or specified `frames`). Atomic 1-undo step; removes merged source layers unless keepSources:true.",
  input: z.object({
    layers: z.union([z.literal("visible"), z.array(LayerRef).min(2)]),
    target: LayerRef.optional().describe("Existing destination layer; defaults to bottom-most layer in `layers`"),
    keepSources: z.boolean().default(false),
    frame: FrameRef.optional(),
    frames: FramesRef,
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const srcLayers =
      i.layers === "visible"
        ? s.layers.filter((l) => l.kind === "raster" && l.visible)
        : i.layers.map((r) => layer(s, r));
    if (srcLayers.length < 2) throw new ToolError("merge_layers needs at least 2 raster layers.");
    for (const l of srcLayers) {
      if (l.kind !== "raster") throw new ToolError(`Layer "${l.name}" is ${l.kind}; only raster layers can be merged.`);
    }
    // Sort by document z-order (bottom to top)
    const ordered = [...new Set(srcLayers)].sort((a, b) => s.layers.indexOf(a) - s.layers.indexOf(b));
    const dst = i.target ? drawableLayer(s, i.target) : drawableLayer(s, ordered[0]!.id);
    const fs = i.frame !== undefined || i.frames !== undefined ? resolveFrames(s, i) : [...s.frames];

    const edits = fs.map((f) => {
      const before = readGrid(s, dst.id, f.id);
      let after: Grid;
      if (s.colorMode === "rgba") {
        const comp = composite(s, f.id, { layers: ordered.map((l) => l.id), ignoreHidden: true });
        const merged = new Uint32Array(s.width * s.height);
        for (let p = 0; p < merged.length; p++) {
          const o = p * 4;
          if (comp.data[o + 3]!) {
            merged[p] = ((comp.data[o]! << 24) | (comp.data[o + 1]! << 16) | (comp.data[o + 2]! << 8) | comp.data[o + 3]!) >>> 0;
          }
        }
        after = merged;
      } else {
        const merged = new Uint8Array(s.width * s.height);
        for (const l of ordered) {
          const g = readGrid(s, l.id, f.id);
          for (let p = 0; p < merged.length; p++) if (g[p]) merged[p] = g[p]!;
        }
        after = merged;
      }
      return { layer: dst, frameId: f.id, before, after };
    });

    const postCmds: Command[] = i.keepSources
      ? []
      : ordered.filter((l) => l.id !== dst.id).map((l) => ({ t: "layer.remove" as const, id: l.id }));
    const out = commitGrids(host, `merge → ${dst.name}`, edits, i.preview !== false, { postCmds });
    return ok(...out, text(`Merged ${ordered.map((l) => l.name).join(" + ")} → "${dst.name}"${i.keepSources ? " (sources kept)" : ""}.`));
  },
});

const structuredCloneLayer = <T extends object>(l: T): T => JSON.parse(JSON.stringify(l)) as T;

export function copyCelCmds(s: Sprite, fromLayer: string, fromFrame: string, toLayer: string, toFrame: string): Command[] {
  const cel = resolveCel(s, celKey(fromLayer, fromFrame));
  const r = celBounds(s, cel);
  if (!r) return [];
  return [{ t: "cel.patch", layerId: toLayer, frameId: toFrame, region: r, data: encodePixels(readRegion(s, cel, r)) }];
}

export const celLink = defineTool({
  name: "cel_link",
  group: "document",
  description:
    "Link a cel (layer, frame) so it shares pixels with another cel (e.g. hold a static background or torso across frames without duplicating pixels). Pass `to: null` to unlink.",
  input: z.object({
    layer: LayerRef,
    frame: FrameRef,
    to: z.union([z.object({ layer: LayerRef, frame: FrameRef }), z.null()]),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const l = drawableLayer(s, i.layer);
    const f = frame(s, i.frame);
    const srcKey = celKey(l.id, f.id);
    if (i.to === null) {
      host.apply([{ t: "cel.link", layerId: l.id, frameId: f.id, to: null }], `unlink cel ${l.name} f${frameIndex(s, f)}`);
      return ok(text(`Unlinked cel ${l.name} f${frameIndex(s, f)}.`));
    }
    const tl = layer(s, i.to.layer);
    if (tl.kind === "group") throw new ToolError(`Target layer "${tl.name}" is a group.`);
    const tf = frame(s, i.to.frame);
    const targetKey = celKey(tl.id, tf.id);
    if (srcKey === targetKey) throw new ToolError("Cannot link a cel to itself.");
    // Cycle guard
    const visited = new Set<string>([srcKey]);
    let cur: string | undefined = targetKey;
    while (cur) {
      if (visited.has(cur)) throw new ToolError("Cannot create a linked-cel cycle.");
      visited.add(cur);
      cur = s.cels.get(cur as `${string}:${string}`)?.linkedTo;
    }
    host.apply([{ t: "cel.link", layerId: l.id, frameId: f.id, to: targetKey }], `link cel ${l.name} f${frameIndex(s, f)}`);
    return ok(text(`Linked ${l.name} f${frameIndex(s, f)} → ${tl.name} f${frameIndex(s, tf)}.`));
  },
});

export const sliceSet = defineTool({
  name: "slice_set",
  group: "document",
  description: "Create or update a named slice metadata box: pivot (export origin), hitbox (collision box), or nine (9-slice UI border). Optionally attach to a specific frame.",
  input: z.object({
    name: z.string().min(1),
    kind: z.enum(["pivot", "hitbox", "nine"]),
    rect: RegionSchema,
    frame: FrameRef.optional(),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const f = i.frame !== undefined ? frame(s, i.frame) : undefined;
    const existing = s.slices.find((x) => x.name === i.name);
    const slice = {
      id: existing?.id ?? newId("slc"),
      name: i.name,
      kind: i.kind,
      rect: i.rect,
      ...(f ? { frameId: f.id } : {}),
    };
    host.apply([{ t: "slice.set", slice }], `set slice ${i.name}`);
    return ok(text(`Slice "${i.name}" (${slice.id}) kind=${i.kind} rect=${i.rect.x},${i.rect.y} ${i.rect.w}x${i.rect.h}.`));
  },
});

export const sliceRemove = defineTool({
  name: "slice_remove",
  group: "document",
  description: "Remove a slice by name or id.",
  input: z.object({ name: z.string().min(1) }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const sl = s.slices.find((x) => x.name === i.name || x.id === i.name);
    if (!sl) throw new ToolError(`Slice "${i.name}" not found.`);
    host.apply([{ t: "slice.remove", id: sl.id }], `remove slice ${sl.name}`);
    return ok(text(`Removed slice "${sl.name}".`));
  },
});

export const selectRegion = defineTool({
  name: "select_region",
  group: "drawing",
  description:
    "Select pixels on a layer via rect, magic wand (`wand` at point, contiguous or global), polygon `lasso`, or `color` match. Can `inspect` (returns count + bbox), `fill`, `erase`, or `copy_to_layer` in one atomic step.",
  input: z.object({
    layer: LayerRef,
    frame: FrameRef.optional(),
    mode: z.enum(["rect", "wand", "lasso", "color"]),
    region: RegionSchema.optional().describe("Required for mode:'rect'"),
    at: PointSchema.optional().describe("Required for mode:'wand'"),
    contiguous: z.boolean().default(true).describe("For mode:'wand'"),
    points: z.array(PointSchema).min(3).optional().describe("Required for mode:'lasso'"),
    matchColor: ColorValue.optional().describe("Required for mode:'color'"),
    action: z.enum(["inspect", "fill", "erase", "copy_to_layer"]).default("inspect"),
    fillColor: ColorValue.optional().describe("Color for action:'fill'"),
    targetLayer: LayerRef.optional().describe("Destination layer for action:'copy_to_layer'"),
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const l = i.action === "inspect" || i.action === "copy_to_layer" ? layer(s, i.layer) : drawableLayer(s, i.layer);
    if (l.kind === "group") throw new ToolError(`Layer "${l.name}" is a group.`);
    const f = resolveSingleFrame(s, { frame: i.frame });
    const W = s.width, H = s.height;
    const g = readGrid(s, l.id, f.id);
    const mask = new Uint8Array(W * H);

    if (i.mode === "rect") {
      if (!i.region) throw new ToolError("mode:'rect' requires region.");
      const r = clampRegion(s, i.region);
      for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) mask[y * W + x] = 1;
    } else if (i.mode === "wand") {
      if (!i.at) throw new ToolError("mode:'wand' requires at:[x,y].");
      const fm = floodMask(g, W, H, Math.round(i.at[0]), Math.round(i.at[1]), i.contiguous);
      mask.set(fm);
    } else if (i.mode === "lasso") {
      if (!i.points) throw new ToolError("mode:'lasso' requires points.");
      for (const [x, y] of polygon(i.points)) if (x >= 0 && y >= 0 && x < W && y < H) mask[y * W + x] = 1;
    } else if (i.mode === "color") {
      if (i.matchColor === undefined) throw new ToolError("mode:'color' requires matchColor.");
      const mv = color(s, i.matchColor);
      for (let p = 0; p < W * H; p++) if (g[p] === mv) mask[p] = 1;
    }

    let count = 0, x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let p = 0; p < W * H; p++) {
      if (!mask[p]) continue;
      count++;
      const x = p % W, y = (p - x) / W;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    const bbox = x1 >= 0 ? { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } : null;
    if (i.action === "inspect") {
      return ok(text(JSON.stringify({ mode: i.mode, selectedPixels: count, bbox })));
    }
    if (!count) return ok(text("Selection is empty; no pixels changed."));

    if (i.action === "fill") {
      if (i.fillColor === undefined) throw new ToolError("action:'fill' requires fillColor.");
      const v = color(s, i.fillColor);
      const after = g.slice() as Grid;
      for (let p = 0; p < W * H; p++) if (mask[p]) after[p] = v;
      return ok(...commitGrids(host, `select fill ${l.name}`, [{ layer: l, frameId: f.id, before: g, after }], i.preview !== false));
    }
    if (i.action === "erase") {
      const after = g.slice() as Grid;
      for (let p = 0; p < W * H; p++) if (mask[p]) after[p] = 0;
      return ok(...commitGrids(host, `select erase ${l.name}`, [{ layer: l, frameId: f.id, before: g, after }], i.preview !== false));
    }
    if (!i.targetLayer) throw new ToolError("action:'copy_to_layer' requires targetLayer.");
    const tl = drawableLayer(s, i.targetLayer);
    const before = readGrid(s, tl.id, f.id);
    const after = before.slice() as Grid;
    for (let p = 0; p < W * H; p++) if (mask[p] && g[p]) after[p] = g[p]!;
    return ok(...commitGrids(host, `select copy → ${tl.name}`, [{ layer: tl, frameId: f.id, before, after }], i.preview !== false));
  },
});

export const exportSpec = defineTool({
  name: "export_spec",
  group: "document",
  description:
    "Headless sprite-sheet layout & engine metadata generator (aseprite, godot, unity, phaser). Returns exact sheet dimensions, frame rects, and engine metadata payload + optional preview PNG without writing to disk.",
  input: z.object({
    format: z.enum(["aseprite", "godot", "unity", "phaser"]).default("aseprite"),
    imageName: z.string().default("sprite.png"),
    columns: z.number().int().min(1).max(64).optional(),
    scale: z.number().int().min(1).max(8).default(1),
    padding: z.number().int().min(0).max(16).default(0),
    tag: z.string().optional(),
    preview: z.boolean().default(false),
  }),
  mutates: false,
  run(host, i) {
    const s = sprite(host);
    let frames: number[] | undefined;
    if (i.tag) {
      const t = s.tags.find((x) => x.name === i.tag || x.id === i.tag);
      if (!t) throw new ToolError(`Tag "${i.tag}" not found.`);
      frames = Array.from({ length: t.to - t.from + 1 }, (_, k) => t.from + k);
    }
    const sheet = packSheet(s, {
      ...(frames ? { frames } : {}),
      ...(i.columns ? { columns: i.columns } : {}),
      scale: i.scale,
      padding: i.padding,
    });
    let metadata: unknown;
    switch (i.format) {
      case "aseprite": metadata = asepriteJson(s, sheet, i.imageName, "hash"); break;
      case "godot": metadata = godotSpriteFrames(s, sheet, `res://${i.imageName}`); break;
      case "unity": metadata = unitySlices(s, sheet, i.imageName); break;
      case "phaser": metadata = phaserFiles(s, sheet, i.imageName, i.imageName.replace(/\.png$/i, "")); break;
    }
    const summary = {
      format: i.format,
      sheetSize: [sheet.image.width, sheet.image.height],
      columns: sheet.columns,
      frameCount: sheet.frames.length,
      metadata,
    };
    const blocks = [text(JSON.stringify(summary))];
    if (i.preview) blocks.push(image(sheet.image));
    return ok(...blocks);
  },
});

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
    const baseIndex = Math.min(i.index ?? s.frames.length, s.frames.length);
    for (let k = 0; k < n; k++) {
      const id = newId("frm");
      ids.push(id);
      const cmd: Command = { t: "frame.add", frame: { id, durationMs: i.durationMs ?? src?.durationMs ?? 100 }, index: baseIndex + k };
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
  description: "Set frame duration(s) in ms. Accepts `frame` or `frames` ('all' or list).",
  input: z.object({
    frame: FrameRef.optional(),
    frames: FramesRef,
    durationMs: z.number().int().min(1).max(65535),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const fs = resolveFrames(s, i);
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
    const clamped = Math.min(i.index, s.frames.length - 1);
    host.apply([{ t: "frame.move", id: f.id, index: clamped }], "move frame");
    return ok(text(`Moved frame ${f.id} to ${clamped}.`));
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

export const documentTools = [
  createSprite,
  canvasResize,
  paletteSet,
  paletteAdd,
  rampSet,
  paletteGenerate,
  layerAdd,
  layerUpdate,
  layerMove,
  layerRemove,
  layerDuplicate,
  mergeLayers,
  celLink,
  sliceSet,
  sliceRemove,
  selectRegion,
  exportSpec,
  frameAdd,
  frameUpdate,
  frameMove,
  frameRemove,
  tagSet,
  tagRemove,
];
