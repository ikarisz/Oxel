import {
  cleanCurve,
  composite,
  curve,
  decodeCharGrid,
  ditherFill,
  drapedRibbon,
  ellipse,
  floodMask,
  flipGrid,
  line,
  pixelPerfect,
  polygon,
  polyline,
  rect,
  rotateGrid,
  scaleGrid,
  sdBlade,
  shiftGrid,
  smearArc,
  spriteRegion,
  taperedCapsule,
  type Grid,
  type Point,
  type Region,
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
  FrameRef,
  FramesRef,
  layer,
  LayerRef,
  PointSchema,
  Preview,
  readGrid,
  RegionSchema,
  resolveFrames,
  sprite,
} from "../helpers";
import { defineTool, ok, text, ToolError } from "../registry";
import { rampByName, stampIndices } from "./handmade";

export const paintGrid = defineTool({
  name: "paint_grid",
  group: "drawing",
  description:
    'Main precise drawing tool. Paint a char-grid at origin [x,y]: each row is a string, each char maps through legend to a color (palette index in indexed mode, "#rrggbb" in rgba). "." = transparent (erases) unless mapped; "_" = leave the pixel unchanged. Max 64×64 per call; split bigger areas. Accepts `frame` or `frames`.',
  input: z.object({
    layer: LayerRef,
    frame: FrameRef.optional(),
    frames: FramesRef,
    origin: PointSchema,
    legend: z.record(z.string(), z.union([z.number().int().min(0).max(255), z.string(), z.null()])),
    rows: z.array(z.string()).min(1).max(64),
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const l = drawableLayer(s, i.layer);
    const fs = resolveFrames(s, i);
    const g = decodeCharGrid({ legend: i.legend, rows: i.rows }, s.colorMode, s.colorMode === "indexed" ? s.palette.colors.length : 0);
    const [ox, oy] = [Math.round(i.origin[0]), Math.round(i.origin[1])];
    let clipped = 0;
    const edits = fs.map((f, idx) => {
      const before = readGrid(s, l.id, f.id);
      const after = before.slice() as Grid;
      for (let y = 0; y < g.h; y++)
        for (let x = 0; x < g.w; x++) {
          if (!g.mask[y * g.w + x]) continue;
          const sx = ox + x, sy = oy + y;
          if (sx < 0 || sy < 0 || sx >= s.width || sy >= s.height) {
            if (idx === 0) clipped++;
            continue;
          }
          after[sy * s.width + sx] = g.values[y * g.w + x]!;
        }
      return { layer: l, frameId: f.id, before, after };
    });
    const out = commitGrids(host, `paint_grid ${l.name}`, edits, i.preview !== false);
    if (clipped) out.unshift(text(`warning: ${clipped} px fell outside the sprite and were skipped`));
    return ok(...out);
  },
});

const C = ColorValue;
/** Tool coordinates name pixels; the signed-distance shapes measure from pixel centers. */
const center = ([x, y]: Point): Point => [x + 0.5, y + 0.5];
const DrawOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("px"), at: z.array(PointSchema).min(1), color: C }),
  z.object({ op: z.literal("line"), from: PointSchema, to: PointSchema, color: C, pixelPerfect: z.boolean().optional() }),
  z.object({ op: z.literal("polyline"), points: z.array(PointSchema).min(2), color: C, closed: z.boolean().optional() }),
  z.object({ op: z.literal("rect"), region: RegionSchema, color: C, filled: z.boolean().optional() }),
  z.object({ op: z.literal("ellipse"), region: RegionSchema, color: C, filled: z.boolean().optional() }),
  z.object({ op: z.literal("polygon"), points: z.array(PointSchema).min(3), color: C }),
  z.object({ op: z.literal("curve"), points: z.array(PointSchema).min(2).describe("Bezier control points"), color: C }),
  z.object({ op: z.literal("clean_curve"), points: z.array(PointSchema).min(2).max(8).describe("Bezier control points; step lengths come out even (no jaggies)"), color: C }),
  z.object({
    op: z.literal("capsule"),
    spine: z.array(PointSchema).min(1).max(12).describe("Joints of a limb, tail or plume, e.g. [hip, knee, ankle]"),
    r: z.tuple([z.number().min(0.4).max(64), z.number().min(0.4).max(64)]).describe("[start, end] radius"),
    rMid: z.number().min(0.4).max(64).optional(),
    curve: z.boolean().optional().describe("Bend smoothly instead of at the joints"),
    color: C,
  }),
  z.object({
    op: z.literal("blade"),
    pivot: PointSchema.describe("Where the blade meets the guard"),
    angle: z.number().describe("Degrees; 0 = points right, -90 = up"),
    length: z.number().min(2).max(256),
    ramp: z.string(),
    halfWidth: z.number().min(0.5).max(16).optional(),
    light: PointSchema.optional().describe("Vector toward the light, default [-1,-1] (top-left)"),
    guard: z.object({ color: z.number().int().min(1).max(255).optional(), half: z.number().min(0).max(32).optional(), grip: z.number().min(0).max(64).optional() }).optional(),
  }),
  z.object({
    op: z.literal("smear_arc"),
    pivot: PointSchema,
    rInner: z.number().min(0),
    rOuter: z.number().min(2).max(256),
    startDeg: z.number(),
    endDeg: z.number().describe("Bright leading edge"),
    ramp: z.string(),
  }),
  z.object({
    op: z.literal("draped_ribbon"),
    top: z.array(PointSchema).min(2).max(8).describe("Bezier of one long edge of the cloth"),
    bottom: z.array(PointSchema).min(2).max(8).describe("Bezier of the other long edge, same direction"),
    ramp: z.string(),
    phase: z.number().optional().describe("0..1 moves the folds along the cloth"),
  }),
  z.object({
    op: z.literal("gradient"),
    region: RegionSchema,
    ramp: z.string().describe("Ramp name"),
    angle: z.number().describe("Degrees; 0 = left→right dark→light, 90 = top→bottom"),
    dither: z.enum(["none", "checker", "bayer2", "bayer4"]).optional(),
    onlyOpaque: z.boolean().optional().describe("Only recolor pixels that are already painted"),
  }),
]);

export const draw = defineTool({
  name: "draw",
  group: "drawing",
  description: "Batch of primitives on one layer/frame(s) (≤200 ops): px, line (pixelPerfect), polyline, rect, ellipse, polygon, curve (bezier), clean_curve (bezier with even pixel steps: helmets, shields, blades), capsule (tapered limb/tail through joints), blade (sword at any angle without broken pixels), smear_arc (swing trail), draped_ribbon (cloth with folds), gradient (along a ramp, ordered dither). Color 0 erases. Accepts `frame` or `frames`.",
  input: z.object({
    layer: LayerRef,
    frame: FrameRef.optional(),
    frames: FramesRef,
    ops: z.array(DrawOp).min(1).max(200),
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const l = drawableLayer(s, i.layer);
    const fs = resolveFrames(s, i);
    const edits = fs.map((f) => {
      const before = readGrid(s, l.id, f.id);
      const after = before.slice() as Grid;
      const put = (pts: Point[], v: number) => {
        for (const [x, y] of pts) if (x >= 0 && y >= 0 && x < s.width && y < s.height) after[y * s.width + x] = v;
      };
      for (const op of i.ops) {
        switch (op.op) {
          case "px": put(op.at.map(([x, y]) => [Math.round(x), Math.round(y)] as Point), color(s, op.color)); break;
          case "line": { const pts = line(op.from[0], op.from[1], op.to[0], op.to[1]); put(op.pixelPerfect ? pixelPerfect(pts) : pts, color(s, op.color)); break; }
          case "polyline": put(polyline(op.points, op.closed), color(s, op.color)); break;
          case "rect": put(rect(op.region, !!op.filled), color(s, op.color)); break;
          case "ellipse": put(ellipse(op.region, !!op.filled), color(s, op.color)); break;
          case "polygon": put(polygon(op.points), color(s, op.color)); break;
          case "curve": put(curve(op.points), color(s, op.color)); break;
          case "clean_curve": put(cleanCurve(op.points), color(s, op.color)); break;
          case "capsule": {
            const m = taperedCapsule(s.width, s.height, op.spine.map(center), op.r[0], op.r[1], 1, { ...(op.curve ? { curve: true } : {}), ...(op.rMid ? { rMid: op.rMid } : {}) });
            const v = color(s, op.color);
            for (let p = 0; p < m.length; p++) if (m[p]) after[p] = v;
            break;
          }
          case "blade": {
            const g = op.guard;
            if (g?.color !== undefined && g.color >= s.palette.colors.length) throw new ToolError(`guard color ${g.color} is outside the palette.`);
            stampIndices(s, after, sdBlade(s.width, s.height, {
              pivot: center(op.pivot), angleDeg: op.angle, length: op.length, ramp: rampByName(s, op.ramp).indices,
              ...(op.light ? { light: op.light } : {}),
              ...(op.halfWidth ? { halfWidth: op.halfWidth } : {}),
              ...(g?.color ? { guardColor: g.color } : {}),
              ...(g?.half !== undefined ? { guardHalf: g.half } : {}),
              ...(g?.grip !== undefined ? { gripLen: g.grip } : {}),
            }));
            break;
          }
          case "smear_arc":
            stampIndices(s, after, smearArc(s.width, s.height, { pivot: center(op.pivot), rInner: op.rInner, rOuter: op.rOuter, startDeg: op.startDeg, endDeg: op.endDeg, ramp: rampByName(s, op.ramp).indices }));
            break;
          case "draped_ribbon":
            stampIndices(s, after, drapedRibbon(s.width, s.height, op.top.map(center), op.bottom.map(center), rampByName(s, op.ramp).indices, op.phase ?? 0));
            break;
          case "gradient": {
            const ramp = s.palette.ramps.find((r) => r.name === op.ramp || r.id === op.ramp);
            if (!ramp) throw new ToolError(`Ramp "${op.ramp}" not found. Ramps: ${s.palette.ramps.map((r) => r.name).join(", ") || "none (use ramp_set)"}`);
            const r = clampRegion(s, op.region);
            const a = (op.angle * Math.PI) / 180, dx = Math.cos(a), dy = Math.sin(a);
            const proj = (x: number, y: number) => (x - r.x) * dx + (y - r.y) * dy;
            const corners = [proj(r.x, r.y), proj(r.x + r.w - 1, r.y), proj(r.x, r.y + r.h - 1), proj(r.x + r.w - 1, r.y + r.h - 1)];
            const lo = Math.min(...corners), hi = Math.max(...corners);
            const span = hi - lo || 1;
            const n = ramp.indices.length;
            for (let y = r.y; y < r.y + r.h; y++)
              for (let x = r.x; x < r.x + r.w; x++) {
                if (op.onlyOpaque && !after[y * s.width + x]) continue;
                const t = ((proj(x, y) - lo) / span) * (n - 1);
                const k = Math.floor(t), frac = t - k;
                let pos = k;
                if (op.dither && op.dither !== "none" && k < n - 1) {
                  const m = new Uint8Array([1]);
                  pos = ditherFill(m, 1, 1, k, k + 1, op.dither, frac, new Uint8Array(1), x, y)[0]!;
                } else pos = Math.round(t);
                const idx = ramp.indices[Math.max(0, Math.min(n - 1, pos))]!;
                after[y * s.width + x] = s.colorMode === "indexed" ? idx : s.palette.colors[idx]!;
              }
            break;
          }
        }
      }
      return { layer: l, frameId: f.id, before, after };
    });
    return ok(...commitGrids(host, `draw ${l.name}`, edits, i.preview !== false));
  },
});

export const fill = defineTool({
  name: "fill",
  group: "drawing",
  description: "Flood fill from a point (contiguous 4-connected) or replace a color everywhere (contiguous:false). sampleAllLayers uses the flattened visible image to find the area but paints only on the given layer. Accepts `frame` or `frames`.",
  input: z.object({
    layer: LayerRef,
    frame: FrameRef.optional(),
    frames: FramesRef,
    at: PointSchema,
    color: ColorValue,
    contiguous: z.boolean().optional(),
    sampleAllLayers: z.boolean().optional(),
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const l = drawableLayer(s, i.layer);
    const fs = resolveFrames(s, i);
    const v = color(s, i.color);
    const sx = Math.round(i.at[0]), sy = Math.round(i.at[1]);
    const edits = fs.map((f) => {
      const before = readGrid(s, l.id, f.id);
      let sample: ArrayLike<number> = before;
      if (i.sampleAllLayers) {
        if (s.colorMode === "rgba") {
          const comp = composite(s, f.id);
          const merged = new Uint32Array(s.width * s.height);
          for (let p = 0; p < merged.length; p++) {
            const o = p * 4;
            if (comp.data[o + 3]!) {
              merged[p] = ((comp.data[o]! << 24) | (comp.data[o + 1]! << 16) | (comp.data[o + 2]! << 8) | comp.data[o + 3]!) >>> 0;
            }
          }
          sample = merged;
        } else {
          const vis = s.layers.filter((x) => x.kind !== "group" && x.visible);
          const merged = new Uint32Array(s.width * s.height);
          for (const vl of vis) {
            const g = readGrid(s, vl.id, f.id);
            for (let p = 0; p < merged.length; p++) if (g[p]) merged[p] = g[p]!;
          }
          sample = merged;
        }
      }
      const mask = floodMask(sample, s.width, s.height, sx, sy, i.contiguous !== false);
      const after = before.slice() as Grid;
      for (let p = 0; p < mask.length; p++) if (mask[p]) after[p] = v;
      return { layer: l, frameId: f.id, before, after };
    });
    return ok(...commitGrids(host, `fill ${l.name}`, edits, i.preview !== false));
  },
});

export const eraseRegion = defineTool({
  name: "erase_region",
  group: "drawing",
  description: "Clear a rectangular region (or optional char-grid mask, or the whole layer) on one or more frames. Accepts `frame` or `frames`.",
  input: z.object({
    layer: LayerRef,
    frame: FrameRef.optional(),
    frames: FramesRef,
    region: RegionSchema.optional(),
    mask: z.array(z.string()).max(256).optional().describe('Optional char-grid mask anchored at region origin or [0,0]; any char except "." erases'),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const l = drawableLayer(s, i.layer);
    const r = i.region ? clampRegion(s, i.region) : spriteRegion(s);
    const fs = resolveFrames(s, i);
    const [mx, my] = i.region ? [i.region.x, i.region.y] : [0, 0];
    const edits = fs.map((f) => {
      const before = readGrid(s, l.id, f.id);
      const after = before.slice() as Grid;
      for (let y = r.y; y < r.y + r.h; y++)
        for (let x = r.x; x < r.x + r.w; x++) {
          if (i.mask) {
            const ch = i.mask[y - my]?.[x - mx];
            if (ch === undefined || ch === ".") continue;
          }
          after[y * s.width + x] = 0;
        }
      return { layer: l, frameId: f.id, before, after };
    });
    return ok(...commitGrids(host, `erase ${l.name}`, edits, false));
  },
});

function rotateNearest(g: Grid, w: number, h: number, deg: number, px: number, py: number): Grid {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const out = (g instanceof Uint8Array ? new Uint8Array(w * h) : new Uint32Array(w * h)) as Grid;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const cx = x + 0.5 - px, cy = y + 0.5 - py;
      const sx = Math.floor(cos * cx + sin * cy + px);
      const sy = Math.floor(-sin * cx + cos * cy + py);
      if (sx >= 0 && sy >= 0 && sx < w && sy < h) out[y * w + x] = g[sy * w + sx]!;
    }
  return out;
}

export const transform = defineTool({
  name: "transform",
  group: "drawing",
  description:
    "Transform pixels of a layer (optionally only inside region and/or matching onlyColor) on one or more frames: move (dx,dy), flipX, flipY, rotate (deg, RotSprite or nearest; around pivot or region center), scale (factor, nearest). Accepts `frame` or `frames`.",
  input: z.object({
    layer: LayerRef,
    frame: FrameRef.optional(),
    frames: FramesRef,
    region: RegionSchema.optional(),
    onlyColor: ColorValue.optional().describe("Transform only pixels of this color"),
    action: z.enum(["move", "flipX", "flipY", "rotate", "scale"]),
    dx: z.number().int().optional(),
    dy: z.number().int().optional(),
    deg: z.number().optional(),
    pivot: PointSchema.optional(),
    factor: z.number().positive().max(8).optional(),
    algo: z.enum(["rotsprite", "nearest"]).default("rotsprite"),
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const l = drawableLayer(s, i.layer);
    const r: Region = i.region ? clampRegion(s, i.region) : spriteRegion(s);
    const only = i.onlyColor !== undefined ? color(s, i.onlyColor) : undefined;
    const fs = resolveFrames(s, i);
    const edits = fs.map((f) => {
      const before = readGrid(s, l.id, f.id);
      const sel = emptyGrid(s, before.length);
      const rest = before.slice() as Grid;
      for (let y = r.y; y < r.y + r.h; y++)
        for (let x = r.x; x < r.x + r.w; x++) {
          const p = y * s.width + x;
          const v = before[p]!;
          if (only !== undefined && v !== only) continue;
          sel[p] = v;
          rest[p] = 0;
        }
      let moved: Grid;
      const W = s.width, H = s.height;
      const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
      switch (i.action) {
        case "move": moved = shiftGrid(sel, W, H, i.dx ?? 0, i.dy ?? 0); break;
        case "flipX": moved = shiftGrid(flipGrid(sel, W, H, "x"), W, H, Math.round(2 * cx - W), 0); break;
        case "flipY": moved = shiftGrid(flipGrid(sel, W, H, "y"), W, H, 0, Math.round(2 * cy - H)); break;
        case "rotate":
          moved =
            i.algo === "nearest"
              ? rotateNearest(sel, W, H, i.deg ?? 0, i.pivot?.[0] ?? cx, i.pivot?.[1] ?? cy)
              : rotateGrid(sel, W, H, i.deg ?? 0, i.pivot?.[0] ?? cx, i.pivot?.[1] ?? cy);
          break;
        case "scale": {
          const k = i.factor ?? 1;
          const local = emptyGrid(s, r.w * r.h);
          for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) local[y * r.w + x] = sel[(r.y + y) * W + r.x + x]!;
          const nw = Math.max(1, Math.round(r.w * k)), nh = Math.max(1, Math.round(r.h * k));
          const scaled = scaleGrid(local, r.w, r.h, nw, nh);
          moved = emptyGrid(s, W * H);
          const ox = Math.round(cx - nw / 2), oy = Math.round(cy - nh / 2);
          for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
            const X = ox + x, Y = oy + y;
            if (X >= 0 && Y >= 0 && X < W && Y < H && scaled[y * nw + x]) moved[Y * W + X] = scaled[y * nw + x]!;
          }
          break;
        }
      }
      const after = rest;
      for (let p = 0; p < after.length; p++) if (moved[p]) after[p] = moved[p]!;
      return { layer: l, frameId: f.id, before, after };
    });
    return ok(...commitGrids(host, `${i.action} ${l.name}`, edits, i.preview !== false));
  },
});

export const copyCel = defineTool({
  name: "copy_cel",
  group: "drawing",
  description: "Copy pixels from one layer/frame to another (optionally a region and with an offset). Source may be locked. Replaces the target area.",
  input: z.object({
    from: z.object({ layer: LayerRef, frame: FrameRef }),
    to: z.object({ layer: LayerRef, frame: FrameRef }),
    region: RegionSchema.optional(),
    offset: PointSchema.optional(),
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const fl = layer(s, i.from.layer);
    if (fl.kind === "group") throw new ToolError(`Source layer "${fl.name}" is a group; copy from a raster layer.`);
    const tl = drawableLayer(s, i.to.layer);
    const ff = frame(s, i.from.frame), tf = frame(s, i.to.frame);
    const r = i.region ? clampRegion(s, i.region) : spriteRegion(s);
    const src = readGrid(s, fl.id, ff.id);
    const before = readGrid(s, tl.id, tf.id);
    const after = before.slice() as Grid;
    const [ox, oy] = [Math.round(i.offset?.[0] ?? 0), Math.round(i.offset?.[1] ?? 0)];
    for (let y = r.y; y < r.y + r.h; y++)
      for (let x = r.x; x < r.x + r.w; x++) {
        const X = x + ox, Y = y + oy;
        if (X >= 0 && Y >= 0 && X < s.width && Y < s.height) after[Y * s.width + X] = src[y * s.width + x]!;
      }
    return ok(...commitGrids(host, `copy to ${tl.name}`, [{ layer: tl, frameId: tf.id, before, after }], i.preview !== false));
  },
});

export const drawingTools = [paintGrid, draw, fill, eraseRegion, transform, copyCel];
