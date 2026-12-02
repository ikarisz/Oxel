import { autoScale, crop, extractPalette, makeLayer, pixelize, renderForAI, suggestRamps, toHex, type Grid, type Image } from "@oxel/core";
import { z } from "zod";
import { commitGrids, drawableLayer, frame, FrameRef, LayerRef, PointSchema, Preview, readGrid, RegionSchema, sprite } from "../helpers";
import { defineTool, image, ok, text, ToolError } from "../registry";
import type { ToolHost } from "../host";

async function refImage(host: ToolHost, id: string): Promise<Image> {
  try {
    return await host.getReference(id);
  } catch (e) {
    throw new ToolError(e instanceof Error ? e.message : String(e));
  }
}

export const listReferences = defineTool({
  name: "list_references",
  group: "reference",
  description: "List reference images the user attached (id, name, size).",
  input: z.object({}),
  mutates: false,
  async run(host) {
    const refs = await host.listReferences();
    if (!refs.length) return ok(text("No references attached."));
    return ok(text(refs.map((r) => `${r.id}: ${r.name} (${r.width}x${r.height})`).join("\n")));
  },
});

export const viewReference = defineTool({
  name: "view_reference",
  group: "reference",
  description: "Look at a reference image (optionally a crop). grid:true overlays a coordinate grid in REFERENCE pixels — use it to measure proportions before drawing.",
  input: z.object({ ref: z.string(), region: RegionSchema.optional(), maxSize: z.number().int().min(64).max(1024).default(768), grid: z.boolean().optional() }),
  mutates: false,
  async run(host, i) {
    let img = await refImage(host, i.ref);
    if (i.region) img = crop(img, i.region.x, i.region.y, i.region.w, i.region.h);
    const k = autoScale(img.width, img.height, i.maxSize);
    if (k >= 1) return ok(text(`${img.width}x${img.height}${k > 1 ? ` shown at ${k}x` : ""}`), image(renderForAI(img, { scale: k, grid: !!i.grid && k >= 4, coords: !!i.grid })));
    // Downscale large references (nearest, long side = maxSize).
    const s = i.maxSize / Math.max(img.width, img.height);
    const w = Math.max(1, Math.round(img.width * s)), h = Math.max(1, Math.round(img.height * s));
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const sx = Math.min(img.width - 1, Math.floor(x / s)), sy = Math.min(img.height - 1, Math.floor(y / s));
        data.set(img.data.subarray((sy * img.width + sx) * 4, (sy * img.width + sx) * 4 + 4), (y * w + x) * 4);
      }
    return ok(text(`${img.width}x${img.height} shown downscaled to ${w}x${h} (1 shown px = ${(1 / s).toFixed(2)} ref px)`), image({ width: w, height: h, data }));
  },
});

export const extractPaletteTool = defineTool({
  name: "extract_palette",
  group: "reference",
  description: "Extract k representative colors (OKLab k-means) from a reference. apply: none (just report), replace (set as palette + suggested ramps), append.",
  input: z.object({ ref: z.string(), k: z.number().int().min(2).max(64).default(16), apply: z.enum(["none", "replace", "append"]).default("none"), region: RegionSchema.optional() }),
  mutates: true,
  async run(host, i) {
    let img = await refImage(host, i.ref);
    if (i.region) img = crop(img, i.region.x, i.region.y, i.region.w, i.region.h);
    const cs = extractPalette(img, i.k);
    const lines = [`colors: ${cs.map(toHex).join(" ")}`];
    if (i.apply !== "none") {
      const s = sprite(host);
      const colors = i.apply === "replace" ? [0, ...cs] : [...s.palette.colors, ...cs];
      if (colors.length > 256) throw new ToolError("Palette would exceed 256 colors.");
      const offset = i.apply === "replace" ? 1 : s.palette.colors.length;
      const rs = suggestRamps(cs).map((r, n) => ({ id: `rmp_x${n}${Date.now().toString(36).slice(-4)}`, name: r.name, indices: r.indices.map((x) => x + offset) }));
      host.apply([{ t: "palette.set", colors }, { t: "palette.ramps", ramps: i.apply === "replace" ? rs : [...s.palette.ramps, ...rs] }], "extract palette");
      lines.push(`palette now ${colors.length - 1} colors; indices ${offset}..${offset + cs.length - 1}`);
      lines.push(`suggested ramps: ${rs.map((r) => `${r.name}[${r.indices.join(",")}]`).join(" ")}`);
    }
    return ok(text(lines.join("\n")));
  },
});

export const pixelizeReference = defineTool({
  name: "pixelize_reference",
  group: "reference",
  description:
    "Convert (part of) a reference into palette pixels on a layer at a target size — a STARTING POINT (usually onto a sketch layer) that you then redraw/clean by hand. method: majority (default, good for flat art), nearest, edge-aware (keeps thin dark lines). Indexed sprites only.",
  input: z.object({
    ref: z.string(),
    layer: LayerRef,
    frame: FrameRef.optional(),
    origin: PointSchema.default([0, 0]),
    width: z.number().int().min(1).max(512),
    height: z.number().int().min(1).max(512),
    fit: z.enum(["contain", "cover", "stretch"]).default("contain"),
    method: z.enum(["nearest", "majority", "edge-aware"]).default("majority"),
    dither: z.enum(["none", "checker", "bayer2", "bayer4"]).default("none"),
    removeBackground: z.boolean().default(false),
    region: RegionSchema.optional().describe("Crop of the reference to use"),
    preview: Preview,
  }),
  mutates: true,
  async run(host, i) {
    const s = sprite(host);
    if (s.colorMode !== "indexed") throw new ToolError("pixelize_reference needs an indexed sprite.");
    if (s.palette.colors.length < 2) throw new ToolError("Palette is empty; extract_palette {apply:'replace'} first.");
    const l = drawableLayer(s, i.layer);
    const f = frame(s, i.frame);
    let img = await refImage(host, i.ref);
    if (i.region) img = crop(img, i.region.x, i.region.y, i.region.w, i.region.h);
    const idx = pixelize(img, s.palette.colors.slice(1), { width: i.width, height: i.height, fit: i.fit, method: i.method, dither: i.dither, removeBackground: i.removeBackground });
    const before = readGrid(s, l.id, f.id);
    const after = before.slice() as Grid;
    const [ox, oy] = [Math.round(i.origin[0]), Math.round(i.origin[1])];
    for (let y = 0; y < i.height; y++)
      for (let x = 0; x < i.width; x++) {
        const X = ox + x, Y = oy + y;
        if (X < 0 || Y < 0 || X >= s.width || Y >= s.height) continue;
        after[Y * s.width + X] = idx[y * i.width + x]!;
      }
    return ok(...commitGrids(host, `pixelize → ${l.name}`, [{ layer: l, frameId: f.id, before, after }], i.preview !== false));
  },
});

export const placeReferenceLayer = defineTool({
  name: "place_reference_layer",
  group: "reference",
  description: "Add a semi-transparent, non-exported 'reference' layer at the bottom containing the reference fitted to the canvas (nearest palette colors). Good for tracing proportions.",
  input: z.object({ ref: z.string(), name: z.string().default("ref"), opacity: z.number().min(0).max(1).default(0.35), region: RegionSchema.optional() }),
  mutates: true,
  async run(host, i) {
    const s = sprite(host);
    if (s.colorMode !== "indexed") throw new ToolError("place_reference_layer currently needs an indexed sprite.");
    let img = await refImage(host, i.ref);
    if (i.region) img = crop(img, i.region.x, i.region.y, i.region.w, i.region.h);
    const l = makeLayer(i.name, "reference", { opacity: i.opacity, locked: false });
    host.apply([{ t: "layer.add", layer: l, index: 0 }], "add reference layer");
    const idx = pixelize(img, s.palette.colors.slice(1), { width: s.width, height: s.height, fit: "contain", method: "nearest", dither: "none" });
    const before = readGrid(s, l.id, s.frames[0]!.id);
    const out = commitGrids(host, `reference → ${l.name}`, [{ layer: l, frameId: s.frames[0]!.id, before, after: idx }], false);
    host.apply([{ t: "layer.update", id: l.id, patch: { locked: true } }], "lock reference");
    return ok(text(`Reference layer "${l.name}" (${l.id}) added at the bottom, locked, opacity ${i.opacity}, not exported.`), ...out);
  },
});

export const referenceTools = [listReferences, viewReference, extractPaletteTool, pixelizeReference, placeReferenceLayer];
