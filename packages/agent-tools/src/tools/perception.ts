import {
  autoScale,
  cleanupGrid,
  colorStats,
  composite,
  contactSheet,
  crop,
  diffImages,
  encodeCharGrid,
  findOrphans,
  heightFromSilhouette,
  lightImage,
  motionReport,
  normalMap,
  renderForAI,
  rgbToOklab,
  scaleNearest,
  silhouette,
  toHex,
  unpack,
  type CompositeOptions,
  type Image,
  type Sprite,
} from "@oxel/core";
import { z } from "zod";
import { clampRegion, frame, frameIndex, FrameRef, layer, LayerRef, readGrid, RegionSchema, sprite } from "../helpers";
import { defineTool, image, ok, text, ToolError } from "../registry";


const LayersSel = z.union([z.literal("all"), z.literal("exportable"), z.array(LayerRef)]).optional();

function compositeOpts(s: Sprite, sel: z.infer<typeof LayersSel>): CompositeOptions {
  if (sel === undefined || sel === "all") return {};
  if (sel === "exportable") return { includeNonExportable: false };
  return { layers: sel.map((r) => layer(s, r).id), ignoreHidden: true };
}

export const getDocument = defineTool({
  name: "get_document",
  group: "perception",
  description:
    "Summary of the document: size, color mode, palette (index → hex) and ramps, layers (id, name, role, props), frames (id, duration), tags, rig. No pixels. Call this first.",
  input: z.object({}),
  mutates: false,
  run(host) {
    const s = host.doc.sprite;
    if (!s) return ok(text("Empty document: no sprite. Call create_sprite."));
    const summary = {
      size: [s.width, s.height],
      colorMode: s.colorMode,
      palette: s.palette.colors.map((c, i) => (i === 0 ? "transparent" : toHex(c))),
      ramps: s.palette.ramps,
      layers: s.layers.map((l) => ({ id: l.id, name: l.name, role: l.role, kind: l.kind, parent: l.parentId, visible: l.visible, locked: l.locked, alphaLock: l.alphaLock, opacity: l.opacity, blend: l.blend, clipToBelow: l.clipToBelow, exportable: l.exportable })),
      frames: s.frames.map((f, i) => ({ index: i, id: f.id, durationMs: f.durationMs })),
      tags: s.tags,
      rig: s.rig ? { parts: s.rig.parts, posedFrames: Object.keys(s.rig.poses).length } : null,
    };
    return ok(text(JSON.stringify(summary)));
  },
});

export const view = defineTool({
  name: "view",
  group: "perception",
  description:
    "Render the canvas as an image with a pixel grid and coordinate labels (top/left margins). Use region to zoom into an area; scale 'auto' fits ~768px. Use tiled to check seamless tiles. Always look before and after major steps.",
  input: z.object({
    frame: FrameRef.optional(),
    layers: LayersSel,
    region: RegionSchema.optional(),
    scale: z.union([z.literal("auto"), z.number().int().min(1).max(32)]).optional(),
    grid: z.boolean().optional().describe("Grid + coordinate labels (default true when scale ≥ 6)"),
    onion: z.boolean().optional().describe("Show previous (red) and next (blue) frames faintly"),
    tiled: z.boolean().optional().describe("Repeat 3×3 to check seamless tiling"),
    bg: z.string().optional().describe('Background "#rrggbb" instead of checkerboard'),
  }),
  mutates: false,
  run(host, i) {
    const s = sprite(host);
    const f = frame(s, i.frame);
    const opts = compositeOpts(s, i.layers);
    if (i.onion) opts.onion = { prev: 1, next: 1, opacity: 0.3 };
    let img = composite(s, f.id, opts);
    const r = i.region ? clampRegion(s, i.region) : { x: 0, y: 0, w: s.width, h: s.height };
    if (i.region) img = crop(img, r.x, r.y, r.w, r.h);
    if (i.tiled) img = tile3(img);
    if (i.bg) img = flatten(img, i.bg);
    const k = i.scale === undefined || i.scale === "auto" ? Math.min(24, autoScale(img.width, img.height)) : i.scale;
    const g = i.grid ?? k >= 6;
    const out = renderForAI(img, { scale: k, grid: g, coords: g && !i.tiled, origin: [r.x, r.y], checker: !i.bg });
    return ok(text(`frame ${frameIndex(s, f)} (${f.id}), region ${r.x},${r.y} ${r.w}x${r.h}, scale ${k}x${g ? ", grid on (labels = sprite coords)" : ""}`), image(out));
  },
});

function tile3(img: Image): Image {
  const W = img.width * 3, H = img.height * 3;
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const s = ((y % img.height) * img.width + (x % img.width)) * 4;
      data.set(img.data.subarray(s, s + 4), (y * W + x) * 4);
    }
  return { width: W, height: H, data };
}

function flatten(img: Image, bg: string): Image {
  const c = parseInt(bg.replace("#", "").padEnd(6, "0").slice(0, 6), 16);
  const br = (c >> 16) & 255, bgc = (c >> 8) & 255, bb = c & 255;
  const data = new Uint8ClampedArray(img.data.length);
  for (let i = 0; i < img.data.length; i += 4) {
    const a = img.data[i + 3]! / 255;
    data[i] = img.data[i]! * a + br * (1 - a);
    data[i + 1] = img.data[i + 1]! * a + bgc * (1 - a);
    data[i + 2] = img.data[i + 2]! * a + bb * (1 - a);
    data[i + 3] = 255;
  }
  return { width: img.width, height: img.height, data };
}

export const viewLayers = defineTool({
  name: "view_layers",
  group: "perception",
  description: "Contact image showing each raster layer on its own (left → right, bottom layer first) for one frame. Use to check how work is split across layers.",
  input: z.object({ frame: FrameRef.optional(), region: RegionSchema.optional() }),
  mutates: false,
  run(host, i) {
    const s = sprite(host);
    const f = frame(s, i.frame);
    const ls = s.layers.filter((l) => l.kind !== "group");
    if (!ls.length) return ok(text("No raster layers yet."));
    const r = i.region ? clampRegion(s, i.region) : { x: 0, y: 0, w: s.width, h: s.height };
    const k = Math.max(1, Math.min(12, autoScale(r.w * ls.length, r.h, 1200)));
    const cells = ls.map((l) => scaleNearest(crop(composite(s, f.id, { layers: [l.id], ignoreHidden: true }), r.x, r.y, r.w, r.h), k));
    const gap = 6, W = cells.length * (r.w * k + gap) - gap, H = r.h * k;
    const data = new Uint8ClampedArray(W * H * 4);
    cells.forEach((c, n) => {
      for (let y = 0; y < H; y++)
        for (let x = 0; x < c.width; x++) {
          const si = (y * c.width + x) * 4, di = (y * W + n * (c.width + gap) + x) * 4;
          const a = c.data[si + 3]! / 255, bg = (Math.floor(x / 8) + Math.floor(y / 8)) % 2 ? 200 : 235;
          for (let ch = 0; ch < 3; ch++) data[di + ch] = c.data[si + ch]! * a + bg * (1 - a);
          data[di + 3] = 255;
        }
    });
    return ok(text(`Layers left→right: ${ls.map((l, n) => `${n}:${l.name}[${l.role}]${l.visible ? "" : "(hidden)"}`).join(", ")}`), image({ width: W, height: H, data }));
  },
});

export const readPixels = defineTool({
  name: "read_pixels",
  group: "perception",
  description: 'Exact pixel values of one layer as a char-grid with legend ("." = transparent). Max 64×64 per call. Use before precise edits.',
  input: z.object({ layer: LayerRef, frame: FrameRef.optional(), region: RegionSchema }),
  mutates: false,
  run(host, i) {
    const s = sprite(host);
    const l = layer(s, i.layer);
    const f = frame(s, i.frame);
    const r = clampRegion(s, i.region);
    if (r.w > 64 || r.h > 64) throw new ToolError("Region too large; max 64×64 per read_pixels call.");
    const grid = encodeCharGrid(readGrid(s, l.id, f.id, r), r.w, r.h, s.colorMode);
    return ok(text(JSON.stringify({ layer: l.name, frame: frameIndex(s, f), origin: [r.x, r.y], ...grid })));
  },
});

export const analyze = defineTool({
  name: "analyze",
  group: "perception",
  description:
    "Quality checks with pixel coordinates: colors (usage counts), orphans (isolated pixels), doubles (L-corners in 1px lines), silhouette (bbox, fill, islands), contrast (low-contrast neighbor pairs). Run on the flattened frame or one layer.",
  input: z.object({
    frame: FrameRef.optional(),
    layer: LayerRef.optional(),
    checks: z.array(z.enum(["colors", "orphans", "doubles", "silhouette", "contrast"])).optional(),
  }),
  mutates: false,
  run(host, i) {
    const s = sprite(host);
    const f = frame(s, i.frame);
    const checks = i.checks ?? ["colors", "orphans", "doubles", "silhouette", "contrast"];
    const img = i.layer ? composite(s, f.id, { layers: [layer(s, i.layer).id], ignoreHidden: true }) : composite(s, f.id, { includeNonExportable: false });
    // Value grid from the flattened image (packed colors) so checks work in both modes.
    const values = new Uint32Array(s.width * s.height);
    for (let p = 0; p < values.length; p++) {
      const o = p * 4;
      if (img.data[o + 3]) values[p] = ((img.data[o]! << 24) | (img.data[o + 1]! << 16) | (img.data[o + 2]! << 8) | img.data[o + 3]!) >>> 0;
    }
    const report: Record<string, unknown> = {};
    if (checks.includes("colors")) report.colors = colorStats(values).slice(0, 40).map((c) => ({ color: toHex(c.value), count: c.count }));
    if (checks.includes("orphans")) report.orphans = findOrphans(values, s.width, s.height);
    if (checks.includes("doubles")) report.doubles = cleanupGrid(values, s.width, s.height, ["doubles"]).fixed.map((x) => x.at).slice(0, 50);
    if (checks.includes("silhouette")) report.silhouette = silhouette(img);
    if (checks.includes("contrast")) {
      const pairs = new Map<string, number>();
      for (let y = 0; y < s.height; y++)
        for (let x = 0; x < s.width - 1; x++) {
          const a = values[y * s.width + x]!, b = values[y * s.width + x + 1]!;
          if (!a || !b || a === b) continue;
          const [ar, ag, ab] = unpack(a), [br, bg, bb] = unpack(b);
          const dl = Math.abs(rgbToOklab(ar, ag, ab)[0] - rgbToOklab(br, bg, bb)[0]);
          if (dl < 0.04) pairs.set(`${toHex(a)}|${toHex(b)}`, (pairs.get(`${toHex(a)}|${toHex(b)}`) ?? 0) + 1);
        }
      report.lowContrastPairs = [...pairs].sort((p, q) => q[1] - p[1]).slice(0, 10).map(([k, n]) => ({ pair: k.split("|"), count: n }));
    }
    return ok(text(JSON.stringify(report)));
  },
});

export const compare = defineTool({
  name: "compare",
  group: "perception",
  description: "Compare two frames (or a frame and a reference image) side by side, as a diff (changed pixels in magenta), or overlaid at 50%. Against a reference, side mode shows the reference at full display resolution next to your sprite (not shrunk to sprite size), so check proportions, feature placement and colors there.",
  input: z.object({
    a: z.object({ frame: FrameRef.optional(), layers: LayersSel }),
    b: z.union([z.object({ ref: z.string() }), z.object({ frame: FrameRef.optional(), layers: LayersSel })]),
    mode: z.enum(["side", "diff", "overlay"]).optional(),
  }),
  mutates: false,
  async run(host, i) {
    const s = sprite(host);
    const A = composite(s, frame(s, i.a.frame).id, compositeOpts(s, i.a.layers));
    let B: Image;
    const mode = i.mode ?? "side";
    let alignNote = "";
    if ("ref" in i.b) {
      const ref = await host.getReference(i.b.ref);
      if (mode === "side") {
        // Sprite upscaled crisp, reference box-filtered to the same display size: real detail, same framing.
        const k = Math.max(1, Math.floor(384 / Math.max(s.width, s.height)));
        const w = s.width * k, h = s.height * k, gap = 8, W = w * 2 + gap;
        const R = fitBox(ref, w, h);
        const data = new Uint8ClampedArray(W * h * 4);
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const so = (Math.floor(y / k) * s.width + Math.floor(x / k)) * 4;
            data.set(A.data.subarray(so, so + 4), (y * W + x) * 4);
            data.set(R.data.subarray((y * w + x) * 4, (y * w + x) * 4 + 4), (y * W + w + gap + x) * 4);
          }
        return ok(text(`left = sprite (${s.width}x${s.height} at ${k}x), right = reference ${i.b.ref} at the same framing`), image(renderForAI({ width: W, height: h, data }, { scale: 1, grid: false })));
      }
      // Align by content: place the reference's opaque bbox on the sprite's opaque bbox. If they are the same size
      // (a 1:1 recreation), pixels line up exactly; otherwise the reference content is box-fitted into that box.
      const sa = silhouette(A).bbox, sr = silhouette(ref, 16).bbox;
      B = { width: A.width, height: A.height, data: new Uint8ClampedArray(A.data.length) };
      if (sa && sr) {
        const rc = crop(ref, sr.x, sr.y, sr.w, sr.h);
        const fit = sr.w === sa.w && sr.h === sa.h ? rc : fitBox(rc, sa.w, sa.h);
        for (let y = 0; y < fit.height; y++) B.data.set(fit.data.subarray(y * fit.width * 4, (y + 1) * fit.width * 4), ((sa.y + y) * A.width + sa.x) * 4);
        alignNote = sr.w === sa.w && sr.h === sa.h ? " (aligned by content bbox, 1:1)" : ` (reference content ${sr.w}x${sr.h} scaled into sprite content ${sa.w}x${sa.h})`;
      }
    } else B = composite(s, frame(s, i.b.frame).id, compositeOpts(s, i.b.layers));
    const k = Math.min(16, autoScale(s.width * (mode === "side" ? 2 : 1), s.height));
    if (mode === "diff") {
      const d = diffImages(A, B);
      const data = new Uint8ClampedArray(A.data);
      for (let p = 0; p < s.width * s.height; p++) {
        const o = p * 4;
        if (A.data[o] !== B.data[o] || A.data[o + 1] !== B.data[o + 1] || A.data[o + 2] !== B.data[o + 2] || A.data[o + 3] !== B.data[o + 3]) data.set([255, 0, 255, 255], o);
      }
      return ok(text(`${d.changed} pixels differ${d.bbox ? ` in ${d.bbox.x},${d.bbox.y} ${d.bbox.w}x${d.bbox.h}` : ""}${alignNote}`), image(renderForAI({ width: A.width, height: A.height, data }, { scale: k, grid: k >= 6, coords: k >= 6 })));
    }
    if (mode === "overlay") {
      const data = new Uint8ClampedArray(A.data.length);
      for (let o = 0; o < data.length; o++) data[o] = (A.data[o]! + B.data[o]!) / 2;
      return ok(image(renderForAI({ width: A.width, height: A.height, data }, { scale: k, grid: k >= 6, coords: k >= 6 })));
    }
    const W = s.width * 2 + 2;
    const data = new Uint8ClampedArray(W * s.height * 4);
    for (let y = 0; y < s.height; y++) {
      data.set(A.data.subarray(y * s.width * 4, (y + 1) * s.width * 4), y * W * 4);
      data.set(B.data.subarray(y * s.width * 4, (y + 1) * s.width * 4), (y * W + s.width + 2) * 4);
    }
    return ok(text("left = a, right = b"), image(renderForAI({ width: W, height: s.height, data }, { scale: k, grid: false })));
  },
});

/** Contain-fit a reference into w×h, averaging each source block (alpha-weighted). For visual comparison only. */
export function fitBox(img: Image, w: number, h: number): Image {
  const sc = Math.max(img.width / w, img.height / h);
  const ox = (img.width - w * sc) / 2, oy = (img.height - h * sc) / 2;
  const data = new Uint8ClampedArray(w * h * 4);
  if (sc <= 1) return fitNearest(img, w, h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, Math.floor(ox + x * sc)), x1 = Math.min(img.width, Math.ceil(ox + (x + 1) * sc));
      const y0 = Math.max(0, Math.floor(oy + y * sc)), y1 = Math.min(img.height, Math.ceil(oy + (y + 1) * sc));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let sy = y0; sy < y1; sy++)
        for (let sx = x0; sx < x1; sx++) {
          const o = (sy * img.width + sx) * 4, al = img.data[o + 3]!;
          r += img.data[o]! * al; g += img.data[o + 1]! * al; b += img.data[o + 2]! * al; a += al; n++;
        }
      if (!n || !a) continue;
      data.set([r / a, g / a, b / a, a / n], (y * w + x) * 4);
    }
  return { width: w, height: h, data };
}

/** Contain-fit a reference into w×h with nearest sampling (for visual comparison only). */
export function fitNearest(img: Image, w: number, h: number): Image {
  const sc = Math.max(img.width / w, img.height / h);
  const ox = (img.width - w * sc) / 2, oy = (img.height - h * sc) / 2;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const sx = Math.floor(ox + (x + 0.5) * sc), sy = Math.floor(oy + (y + 0.5) * sc);
      if (sx < 0 || sy < 0 || sx >= img.width || sy >= img.height) continue;
      data.set(img.data.subarray((sy * img.width + sx) * 4, (sy * img.width + sx) * 4 + 4), (y * w + x) * 4);
    }
  return { width: w, height: h, data };
}

export const contactSheetTool = defineTool({
  name: "contact_sheet",
  group: "perception",
  description:
    "All frames of a tag (or listed frames) side by side with frame numbers and optional guides (baseline = lowest pixel, center line, bbox) and onion skin. You cannot watch animations — use this to judge motion.",
  input: z.object({
    tag: z.string().optional(),
    frames: z.array(FrameRef).optional(),
    layers: z.array(LayerRef).optional(),
    onion: z.boolean().optional(),
    guides: z.array(z.enum(["baseline", "center", "bbox"])).optional(),
    scale: z.number().int().min(1).max(16).optional(),
  }),
  mutates: false,
  run(host, i) {
    const s = sprite(host);
    let idx: number[];
    if (i.tag) {
      const t = s.tags.find((x) => x.name === i.tag || x.id === i.tag);
      if (!t) throw new ToolError(`Tag "${i.tag}" not found. Tags: ${s.tags.map((x) => x.name).join(", ") || "none"}`);
      idx = Array.from({ length: t.to - t.from + 1 }, (_, n) => t.from + n);
    } else idx = (i.frames ?? s.frames.map((_, n) => n)).map((r) => frameIndex(s, frame(s, r)));
    const opts: Parameters<typeof contactSheet>[2] = {};
    if (i.onion !== undefined) opts.onion = i.onion;
    if (i.guides) opts.guides = i.guides;
    if (i.scale) opts.scale = i.scale;
    if (i.layers) opts.layers = i.layers.map((r) => layer(s, r).id);
    const img = contactSheet(s, idx, opts);
    const durations = idx.map((n) => s.frames[n]!.durationMs);
    return ok(text(`frames ${idx.join(",")} · durations ${durations.join(",")}ms`), image(img));
  },
});

export const motionReportTool = defineTool({
  name: "motion_report",
  group: "perception",
  description:
    "Per-frame bbox, centroid, area, baseline and movement for a tag or frames, plus warnings (volume changes, jitter, sliding feet). Identity check (default on): every frame is compared with restFrame (default 0) and warns when a frame uses colors the rest drawing never had or its color mix drifts, the usual sign of a redrawn, off-model frame.",
  input: z.object({ tag: z.string().optional(), frames: z.array(FrameRef).optional(), layers: z.array(LayerRef).optional(), restFrame: FrameRef.optional().describe("Rest/model frame to check identity against (default 0)") }),
  mutates: false,
  run(host, i) {
    const s = sprite(host);
    let idx: number[];
    if (i.tag) {
      const t = s.tags.find((x) => x.name === i.tag || x.id === i.tag);
      if (!t) throw new ToolError(`Tag "${i.tag}" not found.`);
      idx = Array.from({ length: t.to - t.from + 1 }, (_, n) => t.from + n);
    } else idx = (i.frames ?? s.frames.map((_, n) => n)).map((r) => frameIndex(s, frame(s, r)));
    const opts: Parameters<typeof motionReport>[2] = { restFrame: frameIndex(s, frame(s, i.restFrame ?? 0)) };
    if (i.layers) opts.layers = i.layers.map((r) => layer(s, r).id);
    return ok(text(JSON.stringify(motionReport(s, idx, opts))));
  },
});

export const lightPreview = defineTool({
  name: "light_preview",
  group: "lighting",
  description:
    "Preview the sprite under dynamic point lights using its normal layer (role 'normal'; auto-generated from the silhouette when absent). pos = [x, y, height] in sprite pixels.",
  input: z.object({
    frame: FrameRef.optional(),
    lights: z.array(z.object({ pos: z.tuple([z.number(), z.number(), z.number()]), color: z.string().optional(), radius: z.number().positive() })).min(1),
    ambient: z.number().min(0).max(1).optional(),
  }),
  mutates: false,
  run(host, i) {
    const s = sprite(host);
    const f = frame(s, i.frame);
    const diffuse = composite(s, f.id, { includeNonExportable: false });
    const nl = s.layers.find((l) => l.role === "normal");
    let normals: Uint32Array;
    if (nl && s.colorMode === "rgba") normals = readGrid(s, nl.id, f.id) as Uint32Array;
    else {
      const solid = new Uint8Array(s.width * s.height);
      for (let p = 0; p < solid.length; p++) solid[p] = diffuse.data[p * 4 + 3]! > 0 ? 1 : 0;
      normals = normalMap(heightFromSilhouette(solid, s.width, s.height), solid, s.width, s.height);
    }
    const lights = i.lights.map((L) => {
      const c = parseInt((L.color ?? "#ffffff").replace("#", "").slice(0, 6), 16);
      return { pos: L.pos, radius: L.radius, color: [(c >> 16) & 255, (c >> 8) & 255, c & 255] as [number, number, number] };
    });
    const lit = lightImage(diffuse, normals, lights, i.ambient ?? 0.25);
    const k = Math.min(16, autoScale(s.width, s.height, 512));
    return ok(text(nl ? `using normal layer "${nl.name}"` : "no normal layer: using auto normals from silhouette"), image(renderForAI(lit, { scale: k, grid: false })));
  },
});

export const analyzeStyle = defineTool({
  name: "analyze_style",
  group: "perception",
  description:
    "Inspect the existing artwork's style and anatomy landmarks: content bbox, topEdge/bottomEdge anchors (e.g. head top for placing a hat), horizontal symmetry, outline style & colors, estimated light direction, shading style, and active palette indices/ramps. Call this before adding onto or editing existing user art.",
  input: z.object({
    frame: FrameRef.optional(),
    layers: LayersSel,
  }),
  mutates: false,
  run(host, i) {
    const s = sprite(host);
    const f = frame(s, i.frame);
    const img = composite(s, f.id, i.layers ? compositeOpts(s, i.layers) : { includeNonExportable: false });
    const w = s.width, h = s.height;

    const opaque = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && img.data[(y * w + x) * 4 + 3]! >= 16;
    const lumAt = (x: number, y: number) => {
      const o = (y * w + x) * 4;
      return rgbToOklab(img.data[o]!, img.data[o + 1]!, img.data[o + 2]!)[0];
    };
    const hexAt = (x: number, y: number) => {
      const o = (y * w + x) * 4;
      const p = ((img.data[o]! << 24) | (img.data[o + 1]! << 16) | (img.data[o + 2]! << 8) | img.data[o + 3]!) >>> 0;
      return toHex(p).slice(0, 7);
    };

    let minX = w, minY = h, maxX = -1, maxY = -1, count = 0;
    const colorCounts = new Map<string, number>();
    const borderColors = new Map<string, number>();
    let borderCount = 0, darkBorder = 0, interiorDarkerCount = 0;
    let gx = 0, gy = 0, gradSamples = 0;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!opaque(x, y)) continue;
        count++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        const hex = hexAt(x, y);
        colorCounts.set(hex, (colorCounts.get(hex) ?? 0) + 1);

        const isBorder = !opaque(x - 1, y) || !opaque(x + 1, y) || !opaque(x, y - 1) || !opaque(x, y + 1);
        const l = lumAt(x, y);
        if (isBorder) {
          borderCount++;
          borderColors.set(hex, (borderColors.get(hex) ?? 0) + 1);
          if (l < 0.28) darkBorder++;
          // Compare border luminance to opaque interior neighbor
          const ns = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]] as const;
          for (const [nx, ny] of ns) {
            if (opaque(nx, ny) && lumAt(nx, ny) - l > 0.12) { interiorDarkerCount++; break; }
          }
        } else {
          if (opaque(x - 1, y) && opaque(x + 1, y)) { gx += lumAt(x + 1, y) - lumAt(x - 1, y); gradSamples++; }
          if (opaque(x, y - 1) && opaque(x, y + 1)) { gy += lumAt(x, y + 1) - lumAt(x, y - 1); gradSamples++; }
        }
      }
    }

    if (count === 0) return ok(text(JSON.stringify({ empty: true, size: [w, h] })));

    let topMinX = w, topMaxX = -1, botMinX = w, botMaxX = -1;
    for (let x = minX; x <= maxX; x++) {
      if (opaque(x, minY)) { if (x < topMinX) topMinX = x; if (x > topMaxX) topMaxX = x; }
      if (opaque(x, maxY)) { if (x < botMinX) botMinX = x; if (x > botMaxX) botMaxX = x; }
    }

    let symMatch = 0, symTotal = 0;
    const mid2 = minX + maxX;
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const mx = mid2 - x;
        const a = opaque(x, y), b = opaque(mx, y);
        if (a || b) { symTotal++; if (a && b) symMatch++; }
      }
    }

    const darkRatio = borderCount ? darkBorder / borderCount : 0;
    const edgeContrastRatio = borderCount ? interiorDarkerCount / borderCount : 0;
    const outlineStyle = darkRatio >= 0.45 ? "dark" : edgeContrastRatio >= 0.45 ? "selout" : "none";

    // Light vector points toward brighter side (negative luminance gradient)
    let lightDirection = "flat";
    if (gradSamples > 0) {
      const lx = -gx / gradSamples, ly = -gy / gradSamples;
      const mag = Math.hypot(lx, ly);
      if (mag > 0.015) {
        const horiz = Math.abs(lx) > 0.01 ? (lx > 0 ? "right" : "left") : "";
        const vert = Math.abs(ly) > 0.01 ? (ly > 0 ? "bottom" : "top") : "";
        lightDirection = vert && horiz ? `${vert}-${horiz}` : vert || horiz || "flat";
      }
    }

    const palIndex = new Map<string, number>();
    if (s.colorMode === "indexed") {
      s.palette.colors.forEach((c, idx) => { if (idx > 0) palIndex.set(toHex(c).slice(0, 7), idx); });
    }
    const usedPalette = [...colorCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 24)
      .map(([hex, n]) => ({ hex, count: n, ...(palIndex.has(hex) ? { index: palIndex.get(hex) } : {}) }));
    const outlineColors = [...borderColors.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([hex, n]) => ({ hex, count: n, ...(palIndex.has(hex) ? { index: palIndex.get(hex) } : {}) }));

    const usedIdx = new Set(usedPalette.map((u) => u.index).filter((x): x is number => x !== undefined));
    const activeRamps = s.palette.ramps.filter((r) => r.indices.some((idx) => usedIdx.has(idx)));
    const shadingStyle = colorCounts.size <= 4 ? "flat" : colorCounts.size <= 16 ? "cel" : "detailed";

    return ok(text(JSON.stringify({
      size: [w, h],
      bbox: { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 },
      topEdge: { y: minY, minX: topMinX, maxX: topMaxX, centerX: Math.round((topMinX + topMaxX) / 2) },
      bottomEdge: { y: maxY, minX: botMinX, maxX: botMaxX, centerX: Math.round((botMinX + botMaxX) / 2) },
      symmetry: Number((symTotal ? symMatch / symTotal : 0).toFixed(2)),
      outlineStyle,
      outlineColors,
      lightDirection,
      shadingStyle,
      distinctColors: colorCounts.size,
      usedPalette,
      activeRamps,
    })));
  },
});

export const perceptionTools = [getDocument, view, viewLayers, readPixels, analyze, analyzeStyle, compare, contactSheetTool, motionReportTool, lightPreview];
