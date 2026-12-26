import { MATERIALS, roughenGrid, textMask, textureGrid, type Grid } from "@oxel/core";
import { z } from "zod";
import {
  clampRegion,
  color,
  ColorValue,
  commitGrids,
  drawableLayer,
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
import { defineTool, ok, text, ToolError } from "../registry";

export const texture = defineTool({
  name: "texture",
  group: "smart",
  description:
    "Fill a region with a hand-pixeled material from one palette ramp (dark→light, 4-6 steps): grass, dirt, sand, water, cobble, rock, bricks, planks, roof, leaves. Light is top-left. where:'filled' textures only pixels already painted, 'empty' only transparent ones, onlyColor only that color. Coordinates are world-aligned. Accepts `frame` or `frames`.",
  input: z.object({
    layer: LayerRef,
    frame: FrameRef.optional(),
    frames: FramesRef,
    region: RegionSchema,
    material: z.enum(MATERIALS),
    ramp: z.string().describe("Ramp name or id (dark→light)"),
    seed: z.number().int().default(1),
    scale: z.number().int().min(2).max(64).optional().describe("Feature size in px (stone/brick/plank/shingle/leaf clump)"),
    density: z.number().min(0).max(1).optional().describe("Amount of small details"),
    where: z.enum(["all", "filled", "empty"]).default("all"),
    onlyColor: ColorValue.optional(),
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    if (s.colorMode !== "indexed") throw new ToolError("texture needs an indexed sprite (ramps are palette indices).");
    const ramp = s.palette.ramps.find((r) => r.name === i.ramp || r.id === i.ramp);
    if (!ramp) throw new ToolError(`Ramp "${i.ramp}" not found. Create it with palette_generate.`);
    const l = drawableLayer(s, i.layer);
    const fs = resolveFrames(s, i);
    const r = clampRegion(s, i.region);
    const only = i.onlyColor !== undefined ? color(s, i.onlyColor) : undefined;
    const tex = textureGrid(i.material, r.w, r.h, ramp.indices.length, { seed: i.seed, scale: i.scale, density: i.density, ox: r.x, oy: r.y });
    const edits = fs.map((f) => {
      const before = readGrid(s, l.id, f.id);
      const after = before.slice() as Grid;
      for (let y = 0; y < r.h; y++)
        for (let x = 0; x < r.w; x++) {
          const p = (r.y + y) * s.width + r.x + x, cur = before[p]!;
          if (only !== undefined ? cur !== only : i.where === "filled" ? cur === 0 : i.where === "empty" ? cur !== 0 : false) continue;
          after[p] = ramp.indices[tex[y * r.w + x]! - 1]!;
        }
      return { layer: l, frameId: f.id, before, after };
    });
    return ok(...commitGrids(host, `texture ${i.material} → ${l.name}`, edits, i.preview !== false));
  },
});

export const stamp = defineTool({
  name: "stamp",
  group: "smart",
  description:
    "Copy a finished prop (the non-transparent pixels of source.region, trimmed) onto a layer many times: at explicit points, or scattered with scatter {region, count, minDist, seed}. anchor bottom (default) = the point is the prop's bottom-center foot. Accepts `frame` or `frames`.",
  input: z.object({
    layer: LayerRef,
    frame: FrameRef.optional(),
    frames: FramesRef,
    source: z.object({ layer: LayerRef, frame: FrameRef.optional(), region: RegionSchema }),
    at: z.array(PointSchema).max(400).optional(),
    scatter: z.object({ region: RegionSchema, count: z.number().int().min(1).max(400), minDist: z.number().min(0).optional(), seed: z.number().int().default(1) }).optional(),
    anchor: z.enum(["bottom", "top-left", "center"]).default("bottom"),
    flip: z.enum(["none", "random", "all"]).default("none"),
    onColor: ColorValue.optional(),
    onLayer: LayerRef.optional(),
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    if (!i.at && !i.scatter) throw new ToolError("Give at (points) or scatter.");
    const s = sprite(host);
    const l = drawableLayer(s, i.layer);
    const fs = resolveFrames(s, i);
    const srcL = layer(s, i.source.layer);
    const srcF = resolveSingleFrame(s, { frame: i.source.frame });
    const src = readGrid(s, srcL.id, srcF.id);
    const sr = clampRegion(s, i.source.region);
    let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
    for (let y = sr.y; y < sr.y + sr.h; y++)
      for (let x = sr.x; x < sr.x + sr.w; x++)
        if (src[y * s.width + x]) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    if (x1 < 0) throw new ToolError("source.region is empty on that layer.");
    const sw = x1 - x0 + 1, sh = y1 - y0 + 1;
    const on = i.onColor !== undefined ? color(s, i.onColor) : undefined;
    const onLayerId = i.onLayer ? layer(s, i.onLayer).id : null;

    let lastPlaced: string[] = [];
    const edits = fs.map((f) => {
      const before = readGrid(s, l.id, f.id);
      const ground = onLayerId ? readGrid(s, onLayerId, f.id) : before;
      let rnd = ((i.scatter?.seed ?? 1) * 2654435761) >>> 0;
      const rand = () => {
        rnd = (rnd + 0x6d2b79f5) >>> 0;
        let t = rnd;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const okFoot = (rx: number, ry: number) =>
        on === undefined || (rx >= 0 && ry >= 0 && rx < s.width && ry < s.height && ground[ry * s.width + rx] === on);
      let pts: [number, number][] = (i.at ?? []).map(([x, y]) => [Math.round(x), Math.round(y)]);
      if (i.scatter) {
        const g = clampRegion(s, i.scatter.region), md = i.scatter.minDist ?? sw * 0.8;
        for (let tries = 0; tries < i.scatter.count * 40 && pts.length < (i.at?.length ?? 0) + i.scatter.count; tries++) {
          const p: [number, number] = [Math.floor(g.x + rand() * g.w), Math.floor(g.y + rand() * g.h)];
          if (!okFoot(p[0], p[1])) continue;
          if (pts.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < md)) continue;
          pts.push(p);
        }
      } else {
        pts = pts.filter(([x, y]) => okFoot(x, y));
      }
      pts.sort((a, b) => a[1] - b[1]);
      const after = before.slice() as Grid;
      const placed: string[] = [];
      for (const [px, py] of pts) {
        const flip = i.flip === "all" || (i.flip === "random" && rand() < 0.5);
        const ox = i.anchor === "top-left" ? px : px - Math.floor(sw / 2);
        const oy = i.anchor === "top-left" ? py : i.anchor === "center" ? py - Math.floor(sh / 2) : py - sh + 1;
        for (let y = 0; y < sh; y++)
          for (let x = 0; x < sw; x++) {
            const v = src[(y0 + y) * s.width + x0 + (flip ? sw - 1 - x : x)]!;
            const X = ox + x, Y = oy + y;
            if (!v || X < 0 || Y < 0 || X >= s.width || Y >= s.height) continue;
            after[Y * s.width + X] = v;
          }
        placed.push(`${px},${py}${flip ? "f" : ""}`);
      }
      lastPlaced = placed;
      return { layer: l, frameId: f.id, before, after };
    });

    const blocks = commitGrids(host, `stamp ${sw}x${sh} ×${lastPlaced.length} → ${l.name}`, edits, i.preview !== false);
    return ok(...blocks, text(`Stamped ${lastPlaced.length} × (${sw}x${sh}) at ${lastPlaced.join(" ")}`));
  },
});

export const text_ = defineTool({
  name: "text",
  group: "drawing",
  description:
    "Write a label with the built-in 3x5 pixel font (A-Z, 0-9, punctuation; 4 px per character at scale 1, 6 px line height) for game UI. align left|center|right relative to at. outline draws a 1 px border; shadow draws a 1 px drop shadow down-right. Accepts `frame` or `frames`.",
  input: z.object({
    layer: LayerRef,
    frame: FrameRef.optional(),
    frames: FramesRef,
    at: PointSchema.describe("Top-left (align left), top-center or top-right of the text"),
    text: z.string().min(1).max(400),
    color: ColorValue,
    scale: z.number().int().min(1).max(4).default(1),
    align: z.enum(["left", "center", "right"]).default("left"),
    outline: ColorValue.optional(),
    shadow: ColorValue.optional(),
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const l = drawableLayer(s, i.layer);
    const fs = resolveFrames(s, i);
    const ink = color(s, i.color), ol = i.outline !== undefined ? color(s, i.outline) : undefined, sh = i.shadow !== undefined ? color(s, i.shadow) : undefined;
    const lines = i.text.split("\n");
    let maxW = 0;
    const edits = fs.map((f) => {
      const before = readGrid(s, l.id, f.id);
      const after = before.slice() as Grid;
      const set = (x: number, y: number, v: number) => { if (x >= 0 && y >= 0 && x < s.width && y < s.height) after[y * s.width + x] = v; };
      lines.forEach((line, k) => {
        const m = textMask(line, i.scale);
        maxW = Math.max(maxW, m.w);
        const x0 = Math.round(i.at[0] - (i.align === "center" ? Math.floor(m.w / 2) : i.align === "right" ? m.w - 1 : 0));
        const y0 = Math.round(i.at[1]) + k * 6 * i.scale;
        const on = (x: number, y: number) => x >= 0 && y >= 0 && x < m.w && y < m.h && m.mask[y * m.w + x] === 1;
        if (ol !== undefined)
          for (let y = -1; y <= m.h; y++) for (let x = -1; x <= m.w; x++) if (!on(x, y) && (on(x - 1, y) || on(x + 1, y) || on(x, y - 1) || on(x, y + 1))) set(x0 + x, y0 + y, ol);
        if (sh !== undefined) for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) if (on(x, y) && !on(x + 1, y + 1)) set(x0 + x + 1, y0 + y + 1, sh);
        for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) if (on(x, y)) set(x0 + x, y0 + y, ink);
      });
      return { layer: l, frameId: f.id, before, after };
    });
    const blocks = commitGrids(host, `text "${i.text.slice(0, 20)}"`, edits, i.preview !== false);
    return ok(...blocks, text(`Text box ${maxW}x${lines.length * 6 * i.scale - i.scale} px.`));
  },
});

export const roughen = defineTool({
  name: "roughen",
  group: "smart",
  description:
    "Make the edges of flat shapes organic: bites clumps out of the border and lets the shape creep into empty pixels next to it. ramps limits the shape to pixels of those ramps (indexed sprites). amount = edge depth in px. Accepts `frame` or `frames`.",
  input: z.object({
    layer: LayerRef,
    frame: FrameRef.optional(),
    frames: FramesRef,
    ramps: z.array(z.string()).optional(),
    amount: z.number().int().min(1).max(4).default(2),
    grow: z.boolean().default(true),
    seed: z.number().int().default(1),
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const l = drawableLayer(s, i.layer);
    const fs = resolveFrames(s, i);
    let set: Set<number> | null = null;
    if (i.ramps) {
      if (s.colorMode !== "indexed") throw new ToolError("roughen with ramps needs an indexed sprite (ramps are palette indices).");
      set = new Set();
      for (const n of i.ramps) {
        const r = s.palette.ramps.find((x) => x.name === n || x.id === n);
        if (!r) throw new ToolError(`Ramp "${n}" not found.`);
        r.indices.forEach((v) => set!.add(v));
      }
    }
    const edits = fs.map((f) => {
      const before = readGrid(s, l.id, f.id);
      const res = roughenGrid(before, s.width, s.height, (v) => (set ? set.has(v) : v !== 0), i.amount, i.seed, i.grow);
      const after = before.slice() as Grid;
      for (let p = 0; p < after.length; p++) after[p] = res[p]!;
      return { layer: l, frameId: f.id, before, after };
    });
    return ok(...commitGrids(host, `roughen ${l.name}`, edits, i.preview !== false));
  },
});

export const mapTools = [texture, stamp, text_, roughen];
