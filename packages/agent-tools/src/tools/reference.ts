import {
  autoScale,
  crop,
  extractPalette,
  intersect,
  LIMITS,
  makeLayer,
  newId,
  pixelize,
  renderForAI,
  suggestRamps,
  toHex,
  type Command,
  type Grid,
  type Image,
  type Region,
} from "@oxel/core";
import { z } from "zod";
import {
  commitGrids,
  drawableLayer,
  emptyGrid,
  FrameRef,
  FramesRef,
  LayerRef,
  PointSchema,
  Preview,
  readGrid,
  RegionSchema,
  resolveFrames,
  sprite,
} from "../helpers";
import type { ToolHost } from "../host";
import { defineTool, image, ok, text, ToolError } from "../registry";

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

function cropRef(img: Image, r: Region): Image {
  const c = intersect(r, { x: 0, y: 0, w: img.width, h: img.height });
  if (!c) throw new ToolError(`Region ${r.x},${r.y} ${r.w}x${r.h} is outside the ${img.width}x${img.height} reference image.`);
  return crop(img, c.x, c.y, c.w, c.h);
}

/** Detect integer pixel-art upscaling factor (1..32) from run-lengths of identical pixels. */
function detectPixelScale(img: Image): { scale: number; isPixelArt: boolean } {
  const { width: w, height: h, data } = img;
  const pxAt = (x: number, y: number) => {
    const o = (y * w + x) * 4;
    return data[o + 3]! < 16 ? 0 : ((data[o]! << 24) | (data[o + 1]! << 16) | (data[o + 2]! << 8) | data[o + 3]!) >>> 0;
  };
  let g = 0;
  const stepY = Math.max(1, Math.floor(h / 32));
  for (let y = 0; y < h; y += stepY) {
    let run = 1, prev = pxAt(0, y);
    for (let x = 1; x < w; x++) {
      const cur = pxAt(x, y);
      if (cur === prev) run++;
      else {
        g = g === 0 ? run : gcd(g, run);
        run = 1;
        prev = cur;
        if (g === 1) break;
      }
    }
    if (run < w) g = g === 0 ? run : gcd(g, run);
    if (g === 1) break;
  }
  const stepX = Math.max(1, Math.floor(w / 32));
  if (g !== 1) {
    for (let x = 0; x < w; x += stepX) {
      let run = 1, prev = pxAt(x, 0);
      for (let y = 1; y < h; y++) {
        const cur = pxAt(x, y);
        if (cur === prev) run++;
        else {
          g = g === 0 ? run : gcd(g, run);
          run = 1;
          prev = cur;
          if (g === 1) break;
        }
      }
      if (run < h) g = g === 0 ? run : gcd(g, run);
      if (g === 1) break;
    }
  }
  const scale = g >= 2 && g <= 32 && w % g === 0 && h % g === 0 ? g : 1;
  return { scale, isPixelArt: scale > 1 || (w <= 64 && h <= 64) };
}

async function refImage(host: ToolHost, id: string): Promise<Image> {
  try {
    return await host.getReference(id);
  } catch (e) {
    throw new ToolError(e instanceof Error ? e.message : String(e));
  }
}

export const addReferenceTool = defineTool({
  name: "add_reference",
  group: "reference",
  description: "Attach a local image file (PNG/JPG/WebP) from disk as a reference image so view_reference, extract_palette, and pixelize_reference can use it.",
  input: z.object({ path: z.string().min(1), name: z.string().optional() }),
  mutates: false,
  async run(host, i) {
    if (!host.addReference) throw new ToolError("add_reference is not supported in this host.");
    const r = await host.addReference(i.path, i.name);
    return ok(text(`Attached reference ${r.id}: ${r.name} (${r.width}x${r.height})`));
  },
});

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
  description: "Look at a reference image (optionally a crop). Downscales references larger than maxSize cleanly. grid:true overlays a coordinate grid in REFERENCE pixels.",
  input: z.object({ ref: z.string(), region: RegionSchema.optional(), maxSize: z.number().int().min(64).max(1024).default(768), grid: z.boolean().optional() }),
  mutates: false,
  async run(host, i) {
    let img = await refImage(host, i.ref);
    if (i.region) img = cropRef(img, i.region);
    if (Math.max(img.width, img.height) > i.maxSize) {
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
    }
    const k = autoScale(img.width, img.height, i.maxSize);
    return ok(text(`${img.width}x${img.height}${k > 1 ? ` shown at ${k}x` : ""}`), image(renderForAI(img, { scale: k, grid: !!i.grid && k >= 4, coords: !!i.grid })));
  },
});

export const extractPaletteTool = defineTool({
  name: "extract_palette",
  group: "reference",
  description: "Extract k representative colors (OKLab k-means) from a reference. apply: none (just report), replace (set as palette + suggested ramps), append.",
  input: z.object({ ref: z.string(), k: z.number().int().min(2).max(255).default(16), apply: z.enum(["none", "replace", "append"]).default("none"), region: RegionSchema.optional() }),
  mutates: true,
  async run(host, i) {
    let img = await refImage(host, i.ref);
    if (i.region) img = cropRef(img, i.region);
    const cs = extractPalette(img, i.k);
    const lines = [`colors: ${cs.map(toHex).join(" ")}`];
    if (i.apply !== "none") {
      const s = sprite(host);
      const colors = i.apply === "replace" ? [0, ...cs] : [...s.palette.colors, ...cs];
      if (colors.length > 256) throw new ToolError("Palette would exceed 256 colors.");
      const offset = i.apply === "replace" ? 1 : s.palette.colors.length;
      const rs = suggestRamps(cs).map((r) => ({ id: newId("rmp"), name: r.name, indices: r.indices.map((x) => x + offset) }));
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
    "Convert (part of) a reference into palette pixels on a layer at a target size — a STARTING POINT that you then redraw/clean by hand. method: majority (default), nearest, edge-aware (keeps thin dark lines). Indexed sprites only. Accepts `frame` or `frames`.",
  input: z.object({
    ref: z.string(),
    layer: LayerRef,
    frame: FrameRef.optional(),
    frames: FramesRef,
    origin: PointSchema.default([0, 0]),
    width: z.number().int().min(1).max(LIMITS.maxSize),
    height: z.number().int().min(1).max(LIMITS.maxSize),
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
    const fs = resolveFrames(s, i);
    let img = await refImage(host, i.ref);
    if (i.region) img = cropRef(img, i.region);
    const idx = pixelize(img, s.palette.colors, { width: i.width, height: i.height, fit: i.fit, method: i.method, dither: i.dither, removeBackground: i.removeBackground });
    const [ox, oy] = [Math.round(i.origin[0]), Math.round(i.origin[1])];
    const edits = fs.map((f) => {
      const before = readGrid(s, l.id, f.id);
      const after = before.slice() as Grid;
      for (let y = 0; y < i.height; y++)
        for (let x = 0; x < i.width; x++) {
          const X = ox + x, Y = oy + y;
          if (X < 0 || Y < 0 || X >= s.width || Y >= s.height) continue;
          after[Y * s.width + X] = idx[y * i.width + x]!;
        }
      return { layer: l, frameId: f.id, before, after };
    });
    return ok(...commitGrids(host, `pixelize → ${l.name}`, edits, i.preview !== false));
  },
});

export const placeReferenceLayer = defineTool({
  name: "place_reference_layer",
  group: "reference",
  description: "Add a semi-transparent, non-exported, locked 'reference' layer at the bottom containing the reference fitted to the canvas (atomic 1-undo step). Good for tracing proportions.",
  input: z.object({ ref: z.string(), name: z.string().default("ref"), opacity: z.number().min(0).max(1).default(0.35), region: RegionSchema.optional() }),
  mutates: true,
  async run(host, i) {
    const s = sprite(host);
    if (s.colorMode !== "indexed") throw new ToolError("place_reference_layer currently needs an indexed sprite.");
    if (s.layers.some((x) => x.name === i.name)) throw new ToolError(`A layer named "${i.name}" already exists.`);
    let img = await refImage(host, i.ref);
    if (i.region) img = cropRef(img, i.region);
    const l = makeLayer(i.name, "reference", { opacity: i.opacity, locked: false });
    const idx = pixelize(img, s.palette.colors, { width: s.width, height: s.height, fit: "contain", method: "nearest", dither: "none" });
    const before = emptyGrid(s);
    const preCmds: Command[] = [{ t: "layer.add", layer: l, index: 0 }];
    const postCmds: Command[] = [{ t: "layer.update", id: l.id, patch: { locked: true } }];
    const out = commitGrids(host, `reference → ${l.name}`, [{ layer: l, frameId: s.frames[0]!.id, before, after: idx }], false, { preCmds, postCmds });
    return ok(text(`Reference layer "${l.name}" (${l.id}) added at the bottom, locked, opacity ${i.opacity}, not exported.`), ...out);
  },
});

const CHARS = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

export const analyzeReference = defineTool({
  name: "analyze_reference",
  group: "reference",
  description:
    "Extract exact pixel design from a reference image: auto-detects native pixel-art scale/resolution, exact hex palette with counts, content bbox, and (when native size ≤ 64×64 and ≤ 62 colors) an exact 1:1 char-grid blueprint + coordinate grid image. Use this first when recreating or matching a reference accurately.",
  input: z.object({
    ref: z.string(),
    region: RegionSchema.optional(),
    targetWidth: z.number().int().min(1).max(256).optional(),
    targetHeight: z.number().int().min(1).max(256).optional(),
  }),
  mutates: false,
  async run(host, i) {
    let img = await refImage(host, i.ref);
    if (i.region) img = cropRef(img, i.region);
    const det = detectPixelScale(img);
    const nw = i.targetWidth ?? Math.max(1, Math.round(img.width / det.scale));
    const nh = i.targetHeight ?? Math.max(1, Math.round(img.height / det.scale));

    const sampled = new Uint8ClampedArray(nw * nh * 4);
    const counts = new Map<string, number>();
    let minX = nw, minY = nh, maxX = -1, maxY = -1;
    const hexGrid: string[] = [];

    for (let y = 0; y < nh; y++) {
      const sy = Math.min(img.height - 1, Math.floor(((y + 0.5) * img.height) / nh));
      for (let x = 0; x < nw; x++) {
        const sx = Math.min(img.width - 1, Math.floor(((x + 0.5) * img.width) / nw));
        const so = (sy * img.width + sx) * 4;
        const doff = (y * nw + x) * 4;
        const a = img.data[so + 3]!;
        if (a < 16) {
          hexGrid.push(".");
          continue;
        }
        sampled[doff] = img.data[so]!;
        sampled[doff + 1] = img.data[so + 1]!;
        sampled[doff + 2] = img.data[so + 2]!;
        sampled[doff + 3] = a;
        const packed = ((img.data[so]! << 24) | (img.data[so + 1]! << 16) | (img.data[so + 2]! << 8) | a) >>> 0;
        const hex = toHex(packed).slice(0, 7);
        hexGrid.push(hex);
        counts.set(hex, (counts.get(hex) ?? 0) + 1);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }

    const palette = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([hex, count]) => ({ hex, count }));
    const bbox = maxX >= 0 ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } : null;
    const report: Record<string, unknown> = {
      sourceSize: [img.width, img.height],
      detectedScale: det.scale,
      isPixelArt: det.isPixelArt,
      nativeSize: [nw, nh],
      bbox,
      distinctColors: palette.length,
    };
    const painted = !det.isPixelArt && palette.length > CHARS.length;
    if (painted) {
      report.palette = extractPalette(img, 16).map(toHex);
      report.note =
        "Not pixel art. Do NOT copy these colors 1:1 or trace by eye. Workflow: create_sprite at the target size → extract_palette {k:12-16, apply:'replace'} → pixelize_reference onto a 'base' layer (method edge-aware, removeBackground if the background is flat) → view and fix by hand → compare with the reference.";
    } else {
      report.palette = palette.slice(0, CHARS.length);
      const box = nw <= 64 && nh <= 64 ? { x: 0, y: 0, w: nw, h: nh } : bbox && bbox.w <= 64 && bbox.h <= 64 ? bbox : null;
      if (box && palette.length <= CHARS.length) {
        const sym = new Map<string, string>();
        const legend: Record<string, string> = {};
        palette.forEach((p, idx) => {
          const ch = CHARS[idx]!;
          sym.set(p.hex, ch);
          legend[ch] = p.hex;
        });
        const rows: string[] = [];
        for (let y = box.y; y < box.y + box.h; y++) {
          let row = "";
          for (let x = box.x; x < box.x + box.w; x++) {
            const h = hexGrid[y * nw + x]!;
            row += h === "." ? "." : sym.get(h)!;
          }
          rows.push(row);
        }
        report.legend = legend;
        report.rows = rows;
        report.rowsOrigin = [box.x, box.y];
        if (box.x || box.y) report.note = `Rows cover the content bbox only (native canvas ${nw}x${nh}); row 0 col 0 = native pixel ${box.x},${box.y}. paint_grid them at any origin you like.`;
      } else if (!box) {
        report.note = "Content is larger than 64x64; pass region:{x,y,w,h} to extract an exact 1:1 char-grid for a sub-region.";
      } else {
        report.note = `Too many colors (${palette.length}) for exact char-grid; use extract_palette + pixelize_reference.`;
      }
    }

    const nativeImg: Image = { width: nw, height: nh, data: sampled };
    const k = Math.min(24, autoScale(nw, nh, 768));
    return ok(text(JSON.stringify(report)), image(renderForAI(nativeImg, { scale: k, grid: k >= 4, coords: k >= 4 })));
  },
});

export const referenceTools = [addReferenceTool, listReferences, viewReference, analyzeReference, extractPaletteTool, pixelizeReference, placeReferenceLayer];
