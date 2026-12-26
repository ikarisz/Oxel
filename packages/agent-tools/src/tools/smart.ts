import {
  autoKeep,
  cleanupGrid,
  ditherFill,
  groupMaterials,
  heightFromSilhouette,
  hueShiftRamp,
  LIGHT_DIRS,
  lightness,
  newId,
  outlineMask,
  outlineOrganic,
  rampIndex,
  recolorGrid,
  reshadeGrid,
  selectiveAA,
  shadeGrid,
  shadeTerminator,
  shiftOnRamp,
  solidMask,
  spriteRegion,
  toHex,
  type Command,
  type Dir,
  type Grid,
  type Layer,
  type Ramp,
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
  frameIndex,
  FrameRef,
  FramesRef,
  layer,
  LayerRef,
  parseHexColor,
  Preview,
  readGrid,
  RegionSchema,
  resolveFrames,
  sprite,
} from "../helpers";
import type { ToolHost } from "../host";
import { defineTool, ok, text, ToolError } from "../registry";

const Light = z.union([
  z.enum(["top-left", "top", "top-right", "left", "right", "bottom-left", "bottom", "bottom-right"]),
  z.tuple([z.number(), z.number()]),
]);

export function lightDir(l: z.infer<typeof Light>): Dir {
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
  return out ?? emptyGrid(s);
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

function indexedOnly(s: Sprite, what: string) {
  if (s.colorMode !== "indexed") throw new ToolError(`${what} works on indexed sprites (ramps are palette indices).`);
}

function organicOutline(
  host: ToolHost,
  s: Sprite,
  t: Layer,
  src: string[],
  style: "selout" | "broken" | "ink-weighted",
  i: { color?: number | string; mode: "outside" | "inside"; corners: boolean; breakThreshold?: number; lightDir?: z.infer<typeof Light>; clearTarget?: boolean; frame?: string | number; frames?: z.infer<typeof FramesRef>; preview?: boolean },
) {
  indexedOnly(s, `auto_outline style "${style}"`);
  if (i.mode === "inside") throw new ToolError(`style "${style}" draws outside the shape; use mode "outside".`);
  if (style === "ink-weighted" && i.color === undefined) throw new ToolError('style "ink-weighted" needs color (the ink).');
  const rs = ramps(s);
  const onRamp = rampIndex(rs);
  const ink = i.color === undefined ? undefined : color(s, i.color);
  let offRamp = 0;
  const edits = resolveFrames(s, i).map((f) => {
    const shape = mergedGrid(s, src, f.id);
    const line = outlineOrganic(shape, s.width, s.height, rs, {
      light: i.lightDir ? lightDir(i.lightDir) : [-1, -1],
      style,
      corners: i.corners,
      inkColor: ink ?? 0,
      ...(i.breakThreshold ? { breakThreshold: i.breakThreshold } : {}),
    });
    for (const v of shape) if (v && !onRamp.has(v)) offRamp++;
    const before = readGrid(s, t.id, f.id);
    const after = i.clearTarget ? emptyGrid(s) : (before.slice() as Grid);
    for (let p = 0; p < line.length; p++) if (line[p]) after[p] = line[p]!;
    return { layer: t, frameId: f.id, before, after };
  });
  const out = commitGrids(host, `outline → ${t.name}`, edits, i.preview !== false);
  if (offRamp && ink === undefined) out.push(text(`note: ${offRamp} source px use colors that are on no ramp; edges next to them get no line. Pass color as a fallback.`));
  return ok(...out);
}

export const autoOutline = defineTool({
  name: "auto_outline",
  group: "smart",
  description:
    "Generate a 1px outline around the shape formed by source layers, painted on the target layer. mode outside (default) adds pixels around the silhouette; inside recolors the silhouette's edge. corners:false gives the softer 4-connected look. selout:true picks per-pixel ramp colors (pass lightDir for light-aware selout: lit edges use softer mid-dark ramp tones, shadow edges use darkest ramp tones). style gives a hand-drawn line instead (needs ramps, outside only): \"selout\" = colored line lighter toward the light, \"broken\" = the line opens where light hits, \"ink-weighted\" = color (ink) in shadow and creases, colored on lit edges. clearTarget:true clears old outlines on each frame first (recommended for animation). Accepts `frame` or `frames`.",
  input: z.object({
    source: z.array(LayerRef).min(1),
    target: LayerRef,
    color: ColorValue.optional(),
    mode: z.enum(["outside", "inside"]).default("outside"),
    corners: z.boolean().default(false),
    selout: z.boolean().optional(),
    style: z.enum(["selout", "broken", "ink-weighted"]).optional().describe("Hand-drawn line styles; light comes from lightDir (default top-left)"),
    breakThreshold: z.number().min(0.5).max(0.95).optional().describe("broken: higher = fewer gaps (default 0.68)"),
    lightDir: Light.optional().describe("When selout:true, shift lit-side outline edges brighter on their ramp and shadow-side edges darkest"),
    clearTarget: z.boolean().optional().describe("Clear target layer on each processed frame before writing the new outline"),
    frame: FrameRef.optional(),
    frames: FramesRef,
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const t = drawableLayer(s, i.target);
    const src = i.source.map((r) => layer(s, r).id);
    if (!i.selout && !i.style && i.color === undefined) throw new ToolError("Pass color, style, or selout:true.");
    if (i.style) return organicOutline(host, s, t, src, i.style, i);
    const flat = i.color !== undefined ? color(s, i.color) : 0;
    const idx = i.selout ? (indexedOnly(s, "selout"), rampIndex(s.palette.ramps)) : null;
    const lvec = i.lightDir ? (() => {
      const [dx, dy] = lightDir(i.lightDir);
      const len = Math.hypot(dx, dy) || 1;
      return [dx / len, dy / len] as const;
    })() : null;
    const { width: w, height: h } = s;
    const fs = resolveFrames(s, i);
    let nonRampWarn = 0;

    const edits = fs.map((f) => {
      const shape = mergedGrid(s, src, f.id);
      const solid = solidMask(shape);
      const m = outlineMask(solid, w, h, i.mode, i.corners);
      const before = readGrid(s, t.id, f.id);
      const after = i.clearTarget ? emptyGrid(s) : (before.slice() as Grid);
      for (let p = 0; p < m.length; p++) {
        if (!m[p]) continue;
        let v = flat;
        if (idx) {
          const x = p % w, y = (p / w) | 0;
          let nb = 0;
          // Average outward normal vector pointing away from solid body toward empty space
          let nx = 0, ny = 0;
          for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0], [1, 1], [-1, -1], [1, -1], [-1, 1]] as const) {
            const X = x + dx, Y = y + dy;
            const inB = X >= 0 && Y >= 0 && X < w && Y < h;
            if (inB && shape[Y * w + X]) {
              if (!nb) nb = shape[Y * w + X]!;
              nx -= dx;
              ny -= dy;
            }
          }
          if (i.mode === "inside") nb = shape[p]!;
          const hit = nb ? idx.get(nb) : undefined;
          if (hit) {
            if (lvec) {
              const nlen = Math.hypot(nx, ny) || 1;
              const dot = (nx / nlen) * lvec[0] + (ny / nlen) * lvec[1]; // +1 = facing light, -1 = facing away
              const len = hit.ramp.indices.length;
              // Lit edge: softer (1 step darker than mid, or ramp[1] on >=4-step ramps); shadow edge: darkest (ramp[0])
              if (dot > 0.25 && len >= 3) {
                const litPos = Math.min(len - 1, Math.max(1, Math.min(hit.pos - 1, Math.floor(len / 2) - 1)));
                v = hit.ramp.indices[litPos]!;
              } else if (dot >= -0.25 && len >= 4) {
                const midPos = Math.max(0, Math.min(len - 1, Math.min(1, hit.pos - 1)));
                v = hit.ramp.indices[midPos]!;
              } else {
                v = hit.ramp.indices[0]!;
              }
            } else {
              v = shiftOnRamp(nb, -99, idx);
            }
          } else {
            nonRampWarn++;
            v = flat; // if color fallback provided use it, otherwise skip instead of painting flat fill color
          }
        }
        if (v) after[p] = v;
      }
      return { layer: t, frameId: f.id, before, after };
    });

    const out = commitGrids(host, `outline → ${t.name}`, edits, i.preview !== false);
    if (nonRampWarn > 0) {
      out.push(text(`warning: ${nonRampWarn} outline px bordered non-ramp colors (${flat ? "used fallback color" : "skipped; define ramps or pass fallback color"}).`));
    }
    return ok(...out);
  },
});

export const shade = defineTool({
  name: "shade",
  group: "smart",
  description:
    "Ramp-based shading of the shape on source layers, written to target (usually a 'shade' layer above base). Moves each pixel down its ramp (shadow) away from the light and up (highlight) on the lit edge. style: cel (hard bands), dither (dithered band edge), soft. levels 1..3. volume:true uses a height estimate so shapes read as rounded. method:\"terminator\" shades each material as its own rounded form (core shadow, bounce light, folds you drew stay dark): best for characters with thin limbs; there only profile, bounce, specular, contrast, light, ramps and region apply. Restrict with region. Accepts `frame` or `frames`.",
  input: z.object({
    source: z.array(LayerRef).min(1),
    target: LayerRef,
    light: Light.default("top-left"),
    method: z.enum(["bands", "terminator"]).default("bands"),
    profile: z.enum(["dome", "cylinder", "soft", "flat-bevel"]).optional().describe("terminator: dome (default), cylinder limbs, soft cloth, flat-bevel plates"),
    bounce: z.boolean().optional().describe("terminator: reflected light on the shadow rim (default true)"),
    specular: z.boolean().optional().describe("terminator: small highlight cluster for metal or gloss"),
    contrast: z.number().min(0.5).max(1.5).optional().describe("terminator: default 1"),
    levels: z.number().int().min(1).max(3).default(1),
    style: z.enum(["cel", "dither", "soft"]).default("cel"),
    band: z.number().int().min(1).max(16).optional(),
    highlight: z.boolean().default(true),
    rim: z.boolean().optional(),
    ao: z.boolean().optional(),
    volume: z.boolean().optional(),
    ramps: z.array(z.string()).optional().describe("Only shade colors on these ramps"),
    region: RegionSchema.optional(),
    frame: FrameRef.optional(),
    frames: FramesRef,
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    indexedOnly(s, "shade");
    const t = drawableLayer(s, i.target);
    const src = i.source.map((r) => layer(s, r).id);
    const rs = ramps(s, i.ramps);
    const r = i.region ? clampRegion(s, i.region) : spriteRegion(s);
    const { width: w, height: h } = s;
    const edits = resolveFrames(s, i).map((f) => {
      const base = mergedGrid(s, src, f.id);
      const shaded = i.method === "terminator" ? shadeTerminator(base, w, h, rs, {
        light: lightDir(i.light),
        ...(i.profile ? { profile: i.profile } : {}),
        ...(i.bounce !== undefined ? { bounce: i.bounce } : {}),
        ...(i.specular ? { specular: true } : {}),
        ...(i.contrast ? { contrast: i.contrast } : {}),
      }) : shadeGrid(base, w, h, rs, {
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
    "Dither between two colors inside a region on a layer. ratio 0..1 (share of colorB), or a gradient: ratio given as {from, to, angle}. onlyColor limits the effect to pixels currently of that color. Accepts `frame` or `frames`.",
  input: z.object({
    layer: LayerRef,
    frame: FrameRef.optional(),
    frames: FramesRef,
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
    const fs = resolveFrames(s, i);
    const r = clampRegion(s, i.region);
    const only = i.onlyColor !== undefined ? color(s, i.onlyColor) : undefined;
    const cA = color(s, i.colorA), cB = color(s, i.colorB);
    const ratio = typeof i.ratio === "number" ? i.ratio : (() => {
      const g = i.ratio, a = (g.angle * Math.PI) / 180, dx = Math.cos(a), dy = Math.sin(a);
      const span = Math.abs(dx) * (r.w - 1) + Math.abs(dy) * (r.h - 1) || 1;
      const lo = Math.min(0, dx * (r.w - 1)) + Math.min(0, dy * (r.h - 1));
      return (x: number, y: number) => g.from + (g.to - g.from) * ((x * dx + y * dy - lo) / span);
    })();
    const edits = fs.map((f) => {
      const before = readGrid(s, l.id, f.id);
      const mask = new Uint8Array(r.w * r.h);
      for (let y = 0; y < r.h; y++)
        for (let x = 0; x < r.w; x++) mask[y * r.w + x] = only === undefined || before[(r.y + y) * s.width + r.x + x] === only ? 1 : 0;
      const out = ditherFill(mask, r.w, r.h, cA, cB, i.pattern, ratio, before, r.x, r.y);
      const after = before.slice() as Grid;
      for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) if (mask[y * r.w + x]) after[(r.y + y) * s.width + r.x + x] = out[y * r.w + x]!;
      return { layer: l, frameId: f.id, before, after };
    });
    return ok(...commitGrids(host, `dither ${l.name}`, edits, i.preview !== false));
  },
});

export const cleanup = defineTool({
  name: "cleanup",
  group: "smart",
  description:
    "Fix common pixel-art defects on a layer: orphans (isolated single pixels of a near color = noise), doubles (L-shaped corners in 1px lines → pixel-perfect). Lone pixels that contrast strongly with their surroundings (pupils, eye glints, buttons) are kept and listed. Opt-in rule aa: soften stair corners between a fill and a darker opaque edge with an existing ramp step; never touches transparent pixels, skips sprites under 24px. Supports dryRun:true to inspect without mutating. Accepts `frame` or `frames`.",
  input: z.object({
    layer: LayerRef,
    frame: FrameRef.optional(),
    frames: FramesRef,
    rules: z.array(z.enum(["orphans", "doubles", "aa"])).default(["orphans", "doubles"]),
    dryRun: z.boolean().optional(),
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const l = drawableLayer(s, i.layer);
    if (i.rules.includes("aa")) indexedOnly(s, "cleanup rule aa");
    const fixes: string[] = [];
    const edits = resolveFrames(s, i).map((f) => {
      const fi = frameIndex(s, f);
      const before = readGrid(s, l.id, f.id);
      const rep = cleanupGrid(before, s.width, s.height, i.rules.filter((r) => r !== "aa"), s.colorMode === "indexed" ? { palette: s.palette.colors } : {});
      for (const x of rep.fixed.slice(0, 20)) fixes.push(`f${fi} ${x.rule} @${x.at[0]},${x.at[1]}`);
      if (rep.kept?.length) fixes.push(`f${fi} kept ${rep.kept.length} contrasting lone px as features @${rep.kept.slice(0, 8).map((a) => a.join(",")).join(" ")}`);
      if (!i.rules.includes("aa")) return { layer: l, frameId: f.id, before, after: rep.grid };
      const after = selectiveAA(rep.grid, s.width, s.height, ramps(s));
      let softened = 0;
      for (let p = 0; p < after.length; p++) if (after[p] !== rep.grid[p]) softened++;
      fixes.push(softened ? `f${fi} aa softened ${softened} px` : `f${fi} aa: nothing to soften (needs a shape of 24px or more with a darker opaque edge on this layer)`);
      return { layer: l, frameId: f.id, before, after };
    });
    if (i.dryRun) {
      return ok(text(fixes.length ? `dryRun fixes: ${fixes.join("; ")}` : "dryRun: no fixes needed."));
    }
    const out = commitGrids(host, `cleanup ${l.name}`, edits, i.preview !== false);
    if (fixes.length) out.push(text(`fixes: ${fixes.join("; ")}`));
    return ok(...out);
  },
});

export const recolor = defineTool({
  name: "recolor",
  group: "smart",
  description: "Replace colors on layers/frames using a mapping (e.g. palette swap for a variant: {\"5\":9,\"6\":10}). Keys/values are palette indices (indexed) or hex (rgba). Accepts `frame` or `frames`.",
  input: z.object({
    layers: z.union([z.literal("all"), z.array(LayerRef)]),
    frame: FrameRef.optional(),
    frames: FramesRef,
    map: z.record(z.string(), ColorValue),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const ls = i.layers === "all" ? s.layers.filter((l) => l.kind === "raster" && !l.locked) : i.layers.map((r) => drawableLayer(s, r));
    const map = new Map<number, number>();
    for (const [k, v] of Object.entries(i.map)) map.set(color(s, /^\d+$/.test(k) ? Number(k) : k), color(s, v));
    const fs = resolveFrames(s, i);
    const edits = ls.flatMap((l) =>
      fs.map((f) => {
        const before = readGrid(s, l.id, f.id);
        return { layer: l, frameId: f.id, before, after: recolorGrid(before, map) };
      }),
    );
    return ok(...commitGrids(host, "recolor", edits, false));
  },
});

export const rampShift = defineTool({
  name: "ramp_shift",
  group: "smart",
  description: "Move pixels along their ramps by `steps` (negative = darker) inside a region — quick manual shading / glow. Pixels not on a ramp are untouched. Accepts `frame` or `frames`.",
  input: z.object({
    layer: LayerRef,
    frame: FrameRef.optional(),
    frames: FramesRef,
    region: RegionSchema.optional(),
    steps: z.number().int().min(-8).max(8),
    onlyColor: ColorValue.optional(),
    preview: Preview,
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    indexedOnly(s, "ramp_shift");
    const l = drawableLayer(s, i.layer);
    const idx = rampIndex(ramps(s));
    const r = i.region ? clampRegion(s, i.region) : spriteRegion(s);
    const only = i.onlyColor !== undefined ? color(s, i.onlyColor) : undefined;
    const edits = resolveFrames(s, i).map((f) => {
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
    "Clean up color and shading in one atomic step (indexed). Groups the layer's colors into materials, builds one hue-shifted ramp per material (shadows cool, highlights warm), and reshades every material pixel from a volume estimate with ONE light. Kept colors (default: near-black lines, white glints) are untouched. Accepts `frame` or `frames`.",
  input: z.object({
    layer: LayerRef,
    frame: FrameRef.optional(),
    frames: FramesRef,
    materials: z
      .array(z.object({ name: z.string(), colors: z.array(z.number().int().min(1).max(255)).min(1), base: ColorValue.optional() }))
      .optional()
      .describe("Explicit grouping (palette indices). Unlisted colors are left as they are."),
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
    indexedOnly(s, "restyle");
    const l = drawableLayer(s, i.layer);
    const fs = resolveFrames(s, i);
    const palLen = s.palette.colors.length;

    // Validate all palette indices & hex inputs BEFORE any mutation!
    if (i.keep) {
      for (const k of i.keep) {
        if (k < 1 || k >= palLen) throw new ToolError(`keep index ${k} out of range 1..${palLen - 1}.`);
      }
    }
    if (i.materials) {
      for (const m of i.materials) {
        for (const c of m.colors) {
          if (c < 1 || c >= palLen) throw new ToolError(`material "${m.name}" color index ${c} out of range 1..${palLen - 1}.`);
        }
        if (m.base !== undefined) {
          if (typeof m.base === "number") {
            if (m.base < 1 || m.base >= palLen) throw new ToolError(`material "${m.name}" base index ${m.base} out of range 1..${palLen - 1}.`);
          } else {
            parseHexColor(m.base);
          }
        }
      }
    }

    const g0 = readGrid(s, l.id, fs[0]!.id);
    const used = [...new Set(g0)].filter((v) => v > 0 && v < palLen);
    const keep = new Set(i.keep ?? autoKeep(s.palette.colors, used));
    const mats = i.materials
      ? i.materials.map((m) => {
          const baseColor =
            m.base !== undefined
              ? typeof m.base === "number"
                ? s.palette.colors[m.base]!
                : parseHexColor(m.base)
              : groupMaterials(g0.map((v) => (m.colors.includes(v) ? v : 0)) as Grid, s.palette.colors, keep, 1)[0]?.base ??
                s.palette.colors[m.colors[0]!]!;
          return { name: m.name, indices: m.colors, base: baseColor, pixels: 0 };
        })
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

    const light = lightDir(i.light);
    const boundary = new Set([...keep].filter((v) => v < colors.length && lightness(colors[v]!) < 0.45));
    const edits = fs.map((f) => {
      const before = readGrid(s, l.id, f.id);
      return { layer: l, frameId: f.id, before, after: reshadeGrid(before, s.width, s.height, { light: [light[0], light[1]], keep, boundary, rampOf, contrast: i.contrast }) };
    });

    const preCmds: Command[] = [
      { t: "palette.set", colors },
      { t: "palette.ramps", ramps: rampsOut },
    ];
    const out = commitGrids(host, `restyle ${l.name}`, edits, i.preview !== false, { preCmds });
    out.push(text(`kept [${[...keep].join(",")}]\n${lines.join("\n")}`));
    return ok(...out);
  },
});

export const smartTools = [autoOutline, shade, dither, cleanup, recolor, rampShift, restyle];
