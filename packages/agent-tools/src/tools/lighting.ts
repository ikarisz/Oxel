import { autoScale, composite, fxFrame, heightFromSilhouette, makeLayer, newId, normalMap, renderForAI, smearArc, type Command, type Grid } from "@oxel/core";
import { z } from "zod";
import {
  clampRegion,
  commitGrids,
  drawableLayer,
  emptyGrid,
  frameIndex,
  FrameRef,
  FramesRef,
  layer,
  LayerRef,
  PointSchema,
  readGrid,
  RegionSchema,
  resolveFrames,
  sprite,
} from "../helpers";
import { defineTool, image, ok, text, ToolError } from "../registry";

export const normalMapTool = defineTool({
  name: "normal_map",
  group: "lighting",
  description:
    "Generate a normal map from the silhouette of source layers (rounded-volume estimate). In rgba sprites it is written atomically to a layer with role 'normal' (created if missing, not exported with the color sheet); in indexed sprites it is only previewed and generated again at export. Accepts `frame` or `frames`.",
  input: z.object({
    source: z.array(LayerRef).optional(),
    frame: FrameRef.optional(),
    frames: FramesRef,
    strength: z.number().min(0.5).max(8).default(2),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const fs = resolveFrames(s, i);
    const src = i.source?.map((r) => layer(s, r).id);
    const maps = fs.map((f) => {
      const img = composite(s, f.id, src ? { layers: src, ignoreHidden: true } : { includeNonExportable: false });
      const solid = new Uint8Array(s.width * s.height);
      for (let p = 0; p < solid.length; p++) solid[p] = img.data[p * 4 + 3]! > 0 ? 1 : 0;
      return { f, nm: normalMap(heightFromSilhouette(solid, s.width, s.height), solid, s.width, s.height, i.strength) };
    });
    const out = [];
    if (s.colorMode === "rgba") {
      const existing = s.layers.find((l) => l.role === "normal");
      const nl = existing ?? makeLayer("normal", "normal", { visible: false, exportable: false });
      const preCmds: Command[] = existing ? [] : [{ t: "layer.add", layer: nl, index: s.layers.length }];
      const edits = maps.map(({ f, nm }) => ({
        layer: nl,
        frameId: f.id,
        before: existing ? readGrid(s, nl.id, f.id) : emptyGrid(s),
        after: nm as Grid,
      }));
      out.push(...commitGrids(host, "normal map", edits, false, { preCmds }));
    }
    const first = maps[0]!;
    const data = new Uint8ClampedArray(s.width * s.height * 4);
    first.nm.forEach((v, p) => {
      data[p * 4] = v >>> 24;
      data[p * 4 + 1] = (v >>> 16) & 255;
      data[p * 4 + 2] = (v >>> 8) & 255;
      data[p * 4 + 3] = v & 255;
    });
    const k = Math.min(16, autoScale(s.width, s.height, 384));
    out.push(text(`normal map frame ${frameIndex(s, first.f)} (R=x, G=y, B=z):`), image(renderForAI({ width: s.width, height: s.height, data }, { scale: k, grid: false })));
    return ok(...out);
  },
});

/** Swing head runs ahead, tail follows and thins out; the last frame is only the tail end of the arc. */
function smearFrame(
  a: { pivot: [number, number]; rInner: number; rOuter: number; startDeg: number; endDeg: number },
  r: { x: number; y: number; w: number; h: number },
  k: number,
  n: number,
  steps: number,
): Uint8Array {
  const t = n === 1 ? 1 : ((k + 1) / n) * 1.4;
  const span = a.endDeg - a.startDeg;
  const head = Math.min(1, t), tail = n === 1 ? 0 : Math.max(0, t - 0.7);
  return smearArc(r.w, r.h, {
    pivot: [a.pivot[0] + 0.5 - r.x, a.pivot[1] + 0.5 - r.y],
    rInner: a.rInner,
    rOuter: a.rOuter,
    startDeg: a.startDeg + span * tail,
    endDeg: a.startDeg + span * head,
    ramp: Array.from({ length: steps }, (_, j) => j + 1),
  });
}

export const fxGenerate = defineTool({
  name: "fx_generate",
  group: "lighting",
  description:
    "Procedurally draw an effect animation onto a layer across consecutive frames using a palette ramp (dark→bright): burst, slash, smoke, spark, glow, magic-circle, bolt, smear. Region = effect bounds. smear = a clean weapon-swing arc around a pivot (pass `smear`), for attack frames. Creates frames atomically if needed. Preserves existing pixels outside active FX unless clearRegion:true.",
  input: z.object({
    layer: LayerRef,
    kind: z.enum(["burst", "slash", "smoke", "spark", "glow", "magic-circle", "bolt", "smear"]),
    region: RegionSchema,
    smear: z
      .object({ pivot: PointSchema, rInner: z.number().min(0), rOuter: z.number().min(2), startDeg: z.number(), endDeg: z.number() })
      .optional()
      .describe("kind smear: swing around pivot (sprite px). Degrees: 0 = right, 90 = down, -90 = up"),
    ramp: z.string(),
    startFrame: z.number().int().min(0).default(0),
    frames: z.number().int().min(1).max(32).default(6),
    seed: z.number().int().default(1),
    clearRegion: z.boolean().default(false).describe("Clear existing pixels inside region before drawing each FX frame"),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    if (s.colorMode !== "indexed") throw new ToolError("fx_generate needs an indexed sprite (ramps are palette indices).");
    const l = drawableLayer(s, i.layer);
    const ramp = s.palette.ramps.find((r) => r.name === i.ramp || r.id === i.ramp);
    if (!ramp) throw new ToolError(`Ramp "${i.ramp}" not found.`);
    const r = clampRegion(s, i.region);

    if ((i.kind === "smear") !== Boolean(i.smear)) throw new ToolError('Pass `smear` {pivot,rInner,rOuter,startDeg,endDeg} with kind "smear" (and only then).');

    const missing = Math.max(0, i.startFrame + i.frames - s.frames.length);
    const newFrameIds = Array.from({ length: missing }, () => newId("frm"));
    const preCmds: Command[] = newFrameIds.map((id, k) => ({
      t: "frame.add",
      frame: { id, durationMs: 70 },
      index: s.frames.length + k,
    }));

    const frameIds: string[] = [];
    for (let k = 0; k < i.frames; k++) {
      const idx = i.startFrame + k;
      frameIds.push(idx < s.frames.length ? s.frames[idx]!.id : newFrameIds[idx - s.frames.length]!);
    }

    const edits = frameIds.map((fid, k) => {
      const isNew = i.startFrame + k >= s.frames.length;
      const pos = i.kind === "smear"
        ? smearFrame(i.smear!, r, k, i.frames, ramp.indices.length)
        : fxFrame(i.kind, r.w, r.h, k, i.frames, ramp.indices.length, i.seed);
      const before = isNew ? emptyGrid(s) : readGrid(s, l.id, fid);
      const after = before.slice() as Grid;
      for (let y = 0; y < r.h; y++)
        for (let x = 0; x < r.w; x++) {
          const v = pos[y * r.w + x]!;
          const p = (r.y + y) * s.width + r.x + x;
          if (v) after[p] = ramp.indices[v - 1]!;
          else if (i.clearRegion) after[p] = 0;
        }
      return { layer: l, frameId: fid, before, after };
    });

    const out = commitGrids(host, `fx ${i.kind}`, edits, false, { preCmds });
    return ok(...out, text(`Drew ${i.kind} on frames ${i.startFrame}..${i.startFrame + i.frames - 1}. Check with contact_sheet.`));
  },
});

export const lightingTools = [normalMapTool, fxGenerate];
