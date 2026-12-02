import {
  autoKeep,
  cleanupGrid,
  groupMaterials,
  hueShiftRamp,
  lightness,
  newId,
  parseHex,
  reshadeGrid,
  toHex,
  ditherFill,
  heightFromSilhouette,
  LIGHT_DIRS,
  outlineMask,
  rampIndex,
  recolorGrid,
  shadeGrid,
  shiftOnRamp,
  solidMask,
  spriteRegion,
  type Dir,
  type Grid,
  type Ramp,
  type Sprite,
} from "@oxel/core";
import { z } from "zod";
import { clampRegion, color, ColorValue, commitGrids, drawableLayer, frameList, FrameRef, layer, LayerRef, Preview, readGrid, RegionSchema, sprite } from "../helpers";
import { defineTool, ok, text, ToolError } from "../registry";

const Frames = z.union([z.literal("all"), z.array(FrameRef)]).optional().describe('Frames to process (default [0]); "all" for every frame');
const Light = z.union([z.enum(["top-left", "top", "top-right", "left", "right", "bottom-left", "bottom", "bottom-right"]), z.tuple([z.number(), z.number()])]);

function lightDir(l: z.infer<typeof Light>): Dir {
  if (Array.isArray(l)) return l;
  const short: Record<string, string> = { "top-left": "tl", top: "t", "top-right": "tr", left: "l", right: "r", "bottom-left": "bl", bottom: "b", "bottom-right": "br" };
  const d = LIGHT_DIRS[short[l] ?? l];
  if (!d) throw new ToolError(`Unknown light direction ${l}`);
  return d;
}

/** Union of several layers' pixels (for "source" shapes spanning layers). */
function mergedGrid(s: Sprite, layerIds: string[], frameId: string): Grid {
  let out: Grid | null = null;
  for (const id of layerIds) {
    const g = readGrid(s, id, frameId);
    if (!out) out = g.slice() as Grid;
    else for (let i = 0; i < g.length; i++) if (g[i]) out[i] = g[i]!;
  }
  return out ?? (s.colorMode === "indexed" ? new Uint8Array(s.width * s.height) : new Uint32Array(s.width * s.height));
}

function ramps(s: Sprite, names?: string[]): Ramp[] {
  if (!s.palette.ramps.length) throw new ToolError("No ramps defined. Call ramp_set or palette_generate first.");
  if (!names?.length) return s.palette.ramps;
  return names.map((n) => {
    const r = s.palette.ramps.find((x) => x.name === n || x.id === n);
    if (!r) throw new ToolError(`Ramp "${n}" not found. Ramps: ${s.palette.ramps.map((x) => x.name).join(", ")}`);
    return r;
  });
}

function rgbaOnly(s: Sprite, what: string) {
  if (s.colorMode !== "indexed") throw new ToolError(`${what} works on indexed sprites (ramps are palette indices).`);
}

export const autoOutline = defineTool({
  name: "auto_outline",
  group: "smart",
  description:
    "Generate a 1px outline around the shape formed by source layers, painted on the target layer. mode outside (default) adds pixels around the silhouette; inside recolors the silhouette's edge. corners:false gives the softer 4-connected look. selout:true picks, per pixel, the darkest ramp color of the neighboring base color instead of one flat color.",
  input: z.object({
    source: z.array(LayerRef).min(1),
    target: LayerRef,
    color: ColorValue.optional(),
    mode: z.enum(["outside", "inside"]).default("outside"),
    corners: z.boolean().default(false),
    selout: z.boolean().optional(),
    frames: Frames,
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const t = drawableLayer(s, i.target);
    const src = i.source.map((r) => layer(s, r).id);
    if (!i.selout && i.color === undefined) throw new ToolError("Pass color, or selout:true.");
    const flat = i.color !== undefined ? color(s, i.color) : 0;
    const idx = i.selout ? (rgbaOnly(s, "selout"), rampIndex(s.palette.ramps)) : null;
    const { width: w, height: h } = s;
    const edits = frameList(s, i.frames).map((f) => {
      const shape = mergedGrid(s, src, f.id);
      const m = outlineMask(solidMask(shape), w, h, i.mode, i.corners);
      const before = readGrid(s, t.id, f.id);
      const after = before.slice() as Grid;
      for (let p = 0; p < m.length; p++) {
        if (!m[p]) continue;
        let v = flat;
        if (idx) {
          const x = p % w, y = (p / w) | 0;
          let nb = 0;
          for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0], [1, 1], [-1, -1], [1, -1], [-1, 1]] as const) {
            const X = x + dx, Y = y + dy;
            if (X >= 0 && Y >= 0 && X < w && Y < h && shape[Y * w + X]) { nb = shape[Y * w + X]!; break; }
          }
          if (i.mode === "inside") nb = shape[p]!;
          v = nb ? shiftOnRamp(nb, -99, idx) : flat;
          if (!v) v = flat;
        }
        if (v) after[p] = v;
      }
      return { layer: t, frameId: f.id, before, after };
    });
    return ok(...commitGrids(host, `outline → ${t.name}`, edits, i.preview !== false));
  },
});

export const shade = defineTool({
  name: "shade",
  group: "smart",
  description:
    "Ramp-based shading of the shape on source layers, written to target (usually a 'shade' layer above base). Moves each pixel down its ramp (shadow) away from the light and up (highlight) on the lit edge. style: cel (hard bands), dither (dithered band edge), soft. levels 1..3. volume:true uses a height estimate so shapes read as rounded. Restrict with region.",
  input: z.object({
    source: z.array(LayerRef).min(1),
    target: LayerRef,
    light: Light.default("top-left"),
    levels: z.number().int().min(1).max(3).default(1),
    style: z.enum(["cel", "dither", "soft"]).default("cel"),
    band: z.number().int().min(1).max(16).optional(),
    highlight: z.boolean().default(true),
    rim: z.boolean().optional(),
    ao: z.boolean().optional(),
    volume: z.boolean().optional(),
    ramps: z.array(z.string()).optional().describe("Only shade colors on these ramps"),
    region: RegionSchema.optional(),
    frames: Frames,
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    rgbaOnly(s, "shade");
    const t = drawableLayer(s, i.target);
    const src = i.source.map((r) => layer(s, r).id);
    const rs = ramps(s, i.ramps);
    const r = i.region ? clampRegion(s, i.region) : spriteRegion(s);
    const { width: w, height: h } = s;
    const edits = frameList(s, i.frames).map((f) => {
      const base = mergedGrid(s, src, f.id);
      const shaded = shadeGrid(base, w, h, rs, {
        light: lightDir(i.light),
        levels: i.levels,
        style: i.style,
        ...(i.band ? { band: i.band } : {}),
        highlight: i.highlight,
        ...(i.rim ? { rim: true } : {}),
        ...(i.ao ? { ao: true } : {}),
        ...(i.volume ? { height: heightFromSilhouette(solidMask(base), w, h) } : {}),
      });
      const before = readGrid(s, t.id, f.id);
      const after = before.slice() as Grid;
      for (let y = r.y; y < r.y + r.h; y++)
        for (let x = r.x; x < r.x + r.w; x++) {
          const v = shaded[y * w + x]!;
          if (v) after[y * w + x] = v;
        }
      return { layer: t, frameId: f.id, before, after };
    });
    return ok(...commitGrids(host, `shade → ${t.name}`, edits, i.preview !== false));
  },
});

export const dither = defineTool({
  name: "dither",
  group: "smart",
  description:
    "Dither between two colors inside a region on a layer. ratio 0..1 (share of colorB), or a gradient: ratio given as {from, to, angle}. onlyColor limits the effect to pixels currently of that color.",
  input: z.object({
    layer: LayerRef,
    frame: FrameRef.optional(),
    region: RegionSchema,
    colorA: ColorValue,
    colorB: ColorValue,
    pattern: z.enum(["checker", "bayer2", "bayer4", "lines-h", "lines-v"]).default("bayer4"),
    ratio: z.union([z.number().min(0).max(1), z.object({ from: z.number().min(0).max(1), to: z.number().min(0).max(1), angle: z.number() })]).default(0.5),
    onlyColor: ColorValue.optional(),
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const l = drawableLayer(s, i.layer);
    const f = frameList(s, i.frame === undefined ? undefined : [i.frame])[0]!;
    const r = clampRegion(s, i.region);
    const before = readGrid(s, l.id, f.id);
    const only = i.onlyColor !== undefined ? color(s, i.onlyColor) : undefined;
    const mask = new Uint8Array(r.w * r.h);
    for (let y = 0; y < r.h; y++)
      for (let x = 0; x < r.w; x++) mask[y * r.w + x] = only === undefined || before[(r.y + y) * s.width + r.x + x] === only ? 1 : 0;
    const ratio = typeof i.ratio === "number" ? i.ratio : (() => {
      const g = i.ratio, a = (g.angle * Math.PI) / 180, dx = Math.cos(a), dy = Math.sin(a);
      const span = Math.abs(dx) * (r.w - 1) + Math.abs(dy) * (r.h - 1) || 1;
      const lo = Math.min(0, dx * (r.w - 1)) + Math.min(0, dy * (r.h - 1));
      return (x: number, y: number) => g.from + (g.to - g.from) * ((x * dx + y * dy - lo) / span);
    })();
    const out = ditherFill(mask, r.w, r.h, color(s, i.colorA), color(s, i.colorB), i.pattern, ratio, before, r.x, r.y);
    const after = before.slice() as Grid;
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) if (mask[y * r.w + x]) after[(r.y + y) * s.width + r.x + x] = out[y * r.w + x]!;
    return ok(...commitGrids(host, `dither ${l.name}`, [{ layer: l, frameId: f.id, before, after }], i.preview !== false));
  },
});

export const cleanup = defineTool({
  name: "cleanup",
  group: "smart",
  description: "Fix common pixel-art defects on a layer: orphans (isolated single pixels of a near color = noise), doubles (L-shaped corners in 1px lines → pixel-perfect). Lone pixels that contrast strongly with their surroundings (pupils, eye glints, buttons) are kept and listed. Reports each fix; view afterwards.",
  input: z.object({ layer: LayerRef, frames: Frames, rules: z.array(z.enum(["orphans", "doubles"])).default(["orphans", "doubles"]), preview: Preview }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const l = drawableLayer(s, i.layer);
    const fixes: string[] = [];
    const edits = frameList(s, i.frames).map((f, n) => {
      const before = readGrid(s, l.id, f.id);
      const rep = cleanupGrid(before, s.width, s.height, i.rules, s.colorMode === "indexed" ? { palette: s.palette.colors } : {});
      for (const x of rep.fixed.slice(0, 20)) fixes.push(`f${n} ${x.rule} @${x.at[0]},${x.at[1]}`);
      if (rep.kept?.length) fixes.push(`f${n} kept ${rep.kept.length} contrasting lone px as features @${rep.kept.slice(0, 8).map((a) => a.join(",")).join(" ")}`);
      return { layer: l, frameId: f.id, before, after: rep.grid };
    });
    const out = commitGrids(host, `cleanup ${l.name}`, edits, i.preview !== false);
    if (fixes.length) out.push(text(`fixes: ${fixes.join("; ")}`));
    return ok(...out);
  },
});

export const recolor = defineTool({
  name: "recolor",
  group: "smart",
  description: "Replace colors on layers/frames using a mapping (e.g. palette swap for a variant: {\"5\":9,\"6\":10}). Keys/values are palette indices (indexed) or hex (rgba).",
  input: z.object({ layers: z.union([z.literal("all"), z.array(LayerRef)]), frames: Frames, map: z.record(z.string(), ColorValue) }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const ls = i.layers === "all" ? s.layers.filter((l) => l.kind !== "group" && !l.locked) : i.layers.map((r) => drawableLayer(s, r));
    const map = new Map<number, number>();
    for (const [k, v] of Object.entries(i.map)) map.set(color(s, /^\d+$/.test(k) ? Number(k) : k), color(s, v));
    const edits = ls.flatMap((l) => frameList(s, i.frames).map((f) => {
      const before = readGrid(s, l.id, f.id);
      return { layer: l, frameId: f.id, before, after: recolorGrid(before, map) };
    }));
    return ok(...commitGrids(host, "recolor", edits, false));
  },
});

export const rampShift = defineTool({
  name: "ramp_shift",
  group: "smart",
  description: "Move pixels along their ramps by `steps` (negative = darker) inside a region — quick manual shading / glow. Pixels not on a ramp are untouched.",
  input: z.object({ layer: LayerRef, frames: Frames, region: RegionSchema.optional(), steps: z.number().int().min(-8).max(8), onlyColor: ColorValue.optional(), preview: Preview }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    rgbaOnly(s, "ramp_shift");
    const l = drawableLayer(s, i.layer);
    const idx = rampIndex(ramps(s));
    const r = i.region ? clampRegion(s, i.region) : spriteRegion(s);
    const only = i.onlyColor !== undefined ? color(s, i.onlyColor) : undefined;
    const edits = frameList(s, i.frames).map((f) => {
      const before = readGrid(s, l.id, f.id);
      const after = before.slice() as Grid;
      for (let y = r.y; y < r.y + r.h; y++)
        for (let x = r.x; x < r.x + r.w; x++) {
          const p = y * s.width + x, v = before[p]!;
          if (v && (only === undefined || v === only)) after[p] = shiftOnRamp(v, i.steps, idx);
        }
      return { layer: l, frameId: f.id, before, after };
    });
    return ok(...commitGrids(host, `ramp shift ${l.name}`, edits, i.preview !== false));
  },
});

export const restyle = defineTool({
  name: "restyle",
  group: "smart",
  description:
    "Clean up color and shading in one step (indexed). Groups the layer's colors into materials (same surface in light and shadow: e.g. 6 noisy yellows → 'fur'), builds one hue-shifted ramp per material (shadows cool, highlights warm), and reshades every material pixel from a volume estimate with ONE light: each area enclosed by kept lines (outlines, inner lines) shades as its own rounded form. Kept colors (default: near-black lines, white glints) are untouched. Use after pixelize_reference / on muddy or pillow-shaded art, before auto_outline selout. Check the report: if two materials merged wrongly (e.g. red cheeks into orange fur) pass materials explicitly or lower threshold.",
  input: z.object({
    layer: LayerRef,
    frames: Frames,
    materials: z.array(z.object({ name: z.string(), colors: z.array(z.number().int().min(1).max(255)).min(1), base: ColorValue.optional() })).optional().describe("Explicit grouping (palette indices). Unlisted colors are left as they are."),
    keep: z.array(z.number().int().min(1).max(255)).optional().describe("Colors never changed (default: auto, darks < L0.32 and near-white)"),
    threshold: z.number().min(0.02).max(0.3).default(0.09),
    light: Light.default("top-left"),
    steps: z.number().int().min(3).max(6).default(5),
    hueShift: z.number().min(0).max(30).default(14),
    contrast: z.number().min(0.3).max(1.5).default(1),
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    rgbaOnly(s, "restyle");
    const l = drawableLayer(s, i.layer);
    const fs = frameList(s, i.frames);
    const g0 = readGrid(s, l.id, fs[0]!.id);
    const used = [...new Set(g0)].filter((v) => v);
    const keep = new Set(i.keep ?? autoKeep(s.palette.colors, used));
    const mats = i.materials
      ? i.materials.map((m) => ({ name: m.name, indices: m.colors, base: m.base !== undefined ? (typeof m.base === "number" ? s.palette.colors[m.base]! : parseHex(m.base)) : groupMaterials(g0.map((v) => (m.colors.includes(v) ? v : 0)) as Grid, s.palette.colors, keep, 1)[0]?.base ?? s.palette.colors[m.colors[0]!]!, pixels: 0 }))
      : groupMaterials(g0, s.palette.colors, keep, i.threshold).map((m, k) => ({ ...m, name: `mat${k + 1}` }));
    const colors = [...s.palette.colors];
    const rampsOut = [...s.palette.ramps];
    const rampOf = new Map<number, number[]>();
    const lines: string[] = [];
    for (const m of mats) {
      const cs = hueShiftRamp(m.base, i.steps, i.hueShift, 0.12);
      const idx = cs.map((c) => {
        const at = colors.indexOf(c, 1);
        if (at > 0) return at;
        colors.push(c);
        return colors.length - 1;
      });
      for (const v of m.indices) rampOf.set(v, idx);
      rampsOut.push({ id: newId("rmp"), name: m.name, indices: idx });
      lines.push(`${m.name}: from [${m.indices.join(",")}] base ${toHex(m.base)} → ramp ${idx.map((x, n) => `${x}=${toHex(cs[n]!)}`).join(" ")}`);
    }
    if (colors.length > 256) throw new ToolError("Palette would exceed 256 colors.");
    host.apply([{ t: "palette.set", colors }, { t: "palette.ramps", ramps: rampsOut }], "restyle ramps");
    const light = lightDir(i.light);
    const boundary = new Set([...keep].filter((v) => lightness(s.palette.colors[v]!) < 0.45)); // dark lines split forms; glints and props do not
    const edits = fs.map((f) => {
      const before = readGrid(s, l.id, f.id);
      return { layer: l, frameId: f.id, before, after: reshadeGrid(before, s.width, s.height, { light: [light[0], light[1]], keep, boundary, rampOf, contrast: i.contrast }) };
    });
    const out = commitGrids(host, `restyle ${l.name}`, edits, i.preview !== false);
    out.push(text(`kept [${[...keep].join(",")}]\n${lines.join(`\n`)}`));
    return ok(...out);
  },
});

export const smartTools = [autoOutline, shade, dither, cleanup, recolor, rampShift, restyle];
