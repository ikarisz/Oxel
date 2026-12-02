import { autoScale, composite, makeLayer, fxFrame, heightFromSilhouette, normalMap, renderForAI, type Grid } from "@oxel/core";
import { z } from "zod";
import { clampRegion, commitGrids, drawableLayer, frame, frameIndex, FrameRef, layer, LayerRef, readGrid, RegionSchema, sprite } from "../helpers";
import { defineTool, image, ok, text, ToolError } from "../registry";

export const normalMapTool = defineTool({
  name: "normal_map",
  group: "lighting",
  description:
    "Generate a normal map from the silhouette of source layers (rounded-volume estimate). In rgba sprites it is written to a layer with role 'normal' (created if missing, not exported with the color sheet); in indexed sprites it is only previewed and generated again at export.",
  input: z.object({ source: z.array(LayerRef).optional(), frames: z.union([z.literal("all"), z.array(FrameRef)]).default([0]), strength: z.number().min(0.5).max(8).default(2) }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const fs = i.frames === "all" ? s.frames : i.frames.map((r) => frame(s, r));
    const src = i.source?.map((r) => layer(s, r).id);
    const maps = fs.map((f) => {
      const img = composite(s, f.id, src ? { layers: src, ignoreHidden: true } : { includeNonExportable: false });
      const solid = new Uint8Array(s.width * s.height);
      for (let p = 0; p < solid.length; p++) solid[p] = img.data[p * 4 + 3]! > 0 ? 1 : 0;
      return { f, nm: normalMap(heightFromSilhouette(solid, s.width, s.height), solid, s.width, s.height, i.strength) };
    });
    const out = [];
    if (s.colorMode === "rgba") {
      let nl = s.layers.find((l) => l.role === "normal");
      if (!nl) {
        host.apply([{ t: "layer.add", layer: makeLayer("normal", "normal", { visible: false, exportable: false }), index: s.layers.length }], "add normal layer");
        nl = s.layers.find((l) => l.role === "normal")!;
      }
      out.push(...commitGrids(host, "normal map", maps.map(({ f, nm }) => ({ layer: nl!, frameId: f.id, before: readGrid(s, nl!.id, f.id), after: nm as Grid })), false));
    }
    const first = maps[0]!;
    const data = new Uint8ClampedArray(s.width * s.height * 4);
    first.nm.forEach((v, p) => { data[p * 4] = v >>> 24; data[p * 4 + 1] = (v >>> 16) & 255; data[p * 4 + 2] = (v >>> 8) & 255; data[p * 4 + 3] = v & 255; });
    const k = Math.min(16, autoScale(s.width, s.height, 384));
    out.push(text(`normal map frame ${frameIndex(s, first.f)} (R=x, G=y, B=z):`), image(renderForAI({ width: s.width, height: s.height, data }, { scale: k, grid: false })));
    return ok(...out);
  },
});

export const fxGenerate = defineTool({
  name: "fx_generate",
  group: "lighting",
  description:
    "Procedurally draw an effect animation onto a layer across consecutive frames using a palette ramp (dark→bright): burst, slash, smoke, spark, glow, magic-circle, bolt (lightning from the left edge of the region to the right; flip the layer for leftward). Region = effect bounds. Creates frames if needed. Use an 'fx' layer (blend add/screen looks good).",
  input: z.object({
    layer: LayerRef,
    kind: z.enum(["burst", "slash", "smoke", "spark", "glow", "magic-circle", "bolt"]),
    region: RegionSchema,
    ramp: z.string(),
    startFrame: z.number().int().min(0).default(0),
    frames: z.number().int().min(1).max(32).default(6),
    seed: z.number().int().default(1),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    if (s.colorMode !== "indexed") throw new ToolError("fx_generate needs an indexed sprite (ramps are palette indices).");
    const l = drawableLayer(s, i.layer);
    const ramp = s.palette.ramps.find((r) => r.name === i.ramp || r.id === i.ramp);
    if (!ramp) throw new ToolError(`Ramp "${i.ramp}" not found.`);
    const r = clampRegion(s, i.region);
    const missing = i.startFrame + i.frames - s.frames.length;
    if (missing > 0)
      host.apply(Array.from({ length: missing }, (_, k) => ({ t: "frame.add" as const, frame: { id: `frm_fx${Date.now().toString(36).slice(-4)}${k}`, durationMs: 70 }, index: s.frames.length + k })), "add fx frames");
    const edits = Array.from({ length: i.frames }, (_, k) => {
      const f = s.frames[i.startFrame + k]!;
      const pos = fxFrame(i.kind, r.w, r.h, k, i.frames, ramp.indices.length, i.seed);
      const before = readGrid(s, l.id, f.id);
      const after = before.slice() as Grid;
      for (let y = 0; y < r.h; y++)
        for (let x = 0; x < r.w; x++) {
          const v = pos[y * r.w + x]!;
          const p = (r.y + y) * s.width + r.x + x;
          after[p] = v ? ramp.indices[v - 1]! : 0;
        }
      return { layer: l, frameId: f.id, before, after };
    });
    const out = commitGrids(host, `fx ${i.kind}`, edits, false);
    return ok(...out, text(`Drew ${i.kind} on frames ${i.startFrame}..${i.startFrame + i.frames - 1}. Check with contact_sheet.`));
  },
});

export const lightingTools = [normalMapTool, fxGenerate];
