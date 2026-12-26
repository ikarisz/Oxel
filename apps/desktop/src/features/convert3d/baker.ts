import {
  makeLayer,
  newId,
  PaletteMatcher,
  regionPatch,
  rgba,
  suggestRamps,
  unpack,
  type Color,
  type ColorMode,
  type Command,
  type Document,
  type Ramp,
} from "@oxel/core";
import { clamp } from "./math";
import {
  buildUnifiedPalette,
  rasterizeScene,
  renderSceneToPixelArt,
  stylizeRasterBuffer,
} from "./renderer";
import type {
  BakeConfig,
  CameraConfig,
  LightConfig,
  RasterBuffer,
  RenderResult,
  Scene3D,
  StyleConfig,
} from "./types";

export interface BakePlanResult {
  commands: Command[];
  label: string;
  frameCount: number;
  width: number;
  height: number;
  layerId: string;
  normalLayerId?: string;
  tagName?: string;
  renders: RenderResult[];
}

export function defaultBakeConfig(scene?: Scene3D): BakeConfig {
  const firstClip = scene?.animations[0]?.name;
  return {
    mode: "static",
    animMode: firstClip ? "clip" : "turntable",
    clipName: firstClip,
    frameCount: 8,
    fps: 10,
    turntableSteps: 8,
    layerName: scene ? `3D ${scene.name}` : "3D Render",
    resizeCanvas: true,
    replacePalette: true,
  };
}

function indexedToRgbaArray(indexed: Uint8Array, palette: Color[]): Uint32Array {
  const out = new Uint32Array(indexed.length);
  for (let i = 0; i < indexed.length; i++) {
    const idx = indexed[i]!;
    out[i] = idx ? (palette[idx] ?? 0) : 0;
  }
  return out;
}

function normalsToIndexedArray(normals: Uint32Array, palette: Color[]): Uint8Array {
  const matcher = new PaletteMatcher(palette);
  const out = new Uint8Array(normals.length);
  for (let i = 0; i < normals.length; i++) {
    const c = normals[i]!;
    if (!c) continue;
    const [r, g, b] = unpack(c);
    out[i] = matcher.nearest(r, g, b);
  }
  return out;
}

/** Fit a rendered grid into the target sprite dimensions (centered if canvas wasn't resized). */
function fitValuesToSprite<T extends Uint8Array | Uint32Array>(
  src: T,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): { region: { x: number; y: number; w: number; h: number }; values: T } {
  if (srcW === dstW && srcH === dstH) {
    return { region: { x: 0, y: 0, w: dstW, h: dstH }, values: src };
  }
  const ox = Math.floor((dstW - srcW) / 2);
  const oy = Math.floor((dstH - srcH) / 2);
  const x0 = Math.max(0, ox);
  const y0 = Math.max(0, oy);
  const x1 = Math.min(dstW, ox + srcW);
  const y1 = Math.min(dstH, oy + srcH);
  const rw = Math.max(1, x1 - x0);
  const rh = Math.max(1, y1 - y0);
  const out = (src instanceof Uint8Array ? new Uint8Array(rw * rh) : new Uint32Array(rw * rh)) as T;
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const sx = x0 + x - ox;
      const sy = y0 + y - oy;
      if (sx >= 0 && sy >= 0 && sx < srcW && sy < srcH) {
        out[y * rw + x] = src[sy * srcW + sx]!;
      }
    }
  }
  return { region: { x: x0, y: y0, w: rw, h: rh }, values: out };
}

function makeRampsFromPalette(palette: Color[]): Ramp[] {
  return suggestRamps(palette).map((r) => ({
    id: newId("rmp"),
    name: r.name,
    indices: r.indices,
  }));
}

function ensureSpriteSetup(
  doc: Document,
  renderW: number,
  renderH: number,
  palette: Color[],
  bake: BakeConfig,
  style: StyleConfig,
): {
  setupCmds: Command[];
  colorMode: ColorMode;
  spriteW: number;
  spriteH: number;
  existingFrames: { id: string; durationMs: number }[];
  layerInsertIndex: number;
} {
  const setupCmds: Command[] = [];
  const sprite = doc.sprite;

  if (!sprite) {
    const frameId = newId("frm");
    const pal = palette.length > 1 ? palette : [0, rgba(200, 200, 200)];
    setupCmds.push({
      t: "sprite.create",
      width: renderW,
      height: renderH,
      colorMode: "indexed",
      palette: pal,
      frameId,
    });
    setupCmds.push({ t: "palette.ramps", ramps: makeRampsFromPalette(pal) });
    return {
      setupCmds,
      colorMode: "indexed",
      spriteW: renderW,
      spriteH: renderH,
      existingFrames: [{ id: frameId, durationMs: 100 }],
      layerInsertIndex: 0,
    };
  }

  let spriteW = sprite.width;
  let spriteH = sprite.height;
  if (bake.resizeCanvas && (sprite.width !== renderW || sprite.height !== renderH)) {
    setupCmds.push({ t: "sprite.resize", width: renderW, height: renderH, anchor: "c" });
    spriteW = renderW;
    spriteH = renderH;
  }

  if (bake.replacePalette && style.paletteMode === "extract" && palette.length > 1) {
    setupCmds.push({ t: "palette.set", colors: palette });
    setupCmds.push({ t: "palette.ramps", ramps: makeRampsFromPalette(palette) });
  }

  return {
    setupCmds,
    colorMode: sprite.colorMode,
    spriteW,
    spriteH,
    existingFrames: sprite.frames.map((f) => ({ id: f.id, durationMs: f.durationMs })),
    layerInsertIndex: sprite.layers.length,
  };
}

/**
 * Compile a single static 3D camera render into Oxel `Command[]`
 * (sprite.create/resize + palette.set + layer.add + cel.patch + optional normal layer).
 */
export function buildStaticBakeCommands(
  doc: Document,
  scene: Scene3D,
  camera: CameraConfig,
  light: LightConfig,
  style: StyleConfig,
  bake: BakeConfig,
  opts: { frameIndex?: number; clipName?: string; timeSec?: number } = {},
): BakePlanResult {
  const docPal = doc.sprite?.palette.colors;
  const render = renderSceneToPixelArt(scene, camera, light, style, {
    clipName: opts.clipName,
    timeSec: opts.timeSec ?? 0,
    documentPalette: docPal,
  });

  const { setupCmds, colorMode, spriteW, spriteH, existingFrames, layerInsertIndex } =
    ensureSpriteSetup(doc, render.width, render.height, render.palette, bake, style);

  const cmds: Command[] = [...setupCmds];
  const targetFrameIdx = clamp(opts.frameIndex ?? 0, 0, Math.max(0, existingFrames.length - 1));
  const frameId = existingFrames[targetFrameIdx]!.id;

  const baseLayer = makeLayer(bake.layerName.trim() || `3D ${scene.name}`, "base");
  cmds.push({ t: "layer.add", layer: baseLayer, index: layerInsertIndex });

  const pixelValues =
    colorMode === "indexed" ? render.indexed : indexedToRgbaArray(render.indexed, render.palette);
  const fitted = fitValuesToSprite(pixelValues, render.width, render.height, spriteW, spriteH);
  cmds.push(regionPatch(baseLayer.id, frameId, fitted.region, fitted.values));

  let normalLayerId: string | undefined;
  if (style.bakeNormalLayer) {
    const normalLayer = makeLayer(`${baseLayer.name} Normal`, "normal", { visible: false });
    normalLayerId = normalLayer.id;
    cmds.push({ t: "layer.add", layer: normalLayer, index: layerInsertIndex + 1 });
    const normValues =
      colorMode === "indexed"
        ? normalsToIndexedArray(render.normals, render.palette)
        : render.normals;
    const fittedNorm = fitValuesToSprite(normValues, render.width, render.height, spriteW, spriteH);
    cmds.push(regionPatch(normalLayer.id, frameId, fittedNorm.region, fittedNorm.values));
  }

  return {
    commands: cmds,
    label: `Bake 3D static (${scene.name})`,
    frameCount: 1,
    width: render.width,
    height: render.height,
    layerId: baseLayer.id,
    normalLayerId,
    renders: [render],
  };
}

/**
 * Compile a multi-frame 3D animation clip OR multi-direction turntable into
 * real Oxel frames, cels, unified palette, and animation tag (`Command[]`).
 */
export function buildAnimationBakeCommands(
  doc: Document,
  scene: Scene3D,
  camera: CameraConfig,
  light: LightConfig,
  style: StyleConfig,
  bake: BakeConfig,
): BakePlanResult {
  const w = clamp(Math.round(style.width), 8, 256);
  const h = clamp(Math.round(style.height), 8, 256);
  const ss = style.supersample === 2 ? 2 : 1;
  const softBands = style.dither !== "none" && style.ditherStrength > 0.05;

  const isTurntable = bake.animMode === "turntable" || scene.animations.length === 0;
  const clip = !isTurntable
    ? (scene.animations.find((a) => a.name === bake.clipName) ?? scene.animations[0])
    : undefined;

  const totalFrames = isTurntable
    ? bake.turntableSteps
    : clamp(Math.round(bake.frameCount), 2, 64);
  const fps = clamp(Math.round(bake.fps), 1, 60);
  const durationMs = Math.max(16, Math.round(1000 / fps));

  // Step 1: Rasterize every frame first so we can extract a unified palette (zero frame-to-frame flicker!)
  const rawBuffers: RasterBuffer[] = [];
  for (let f = 0; f < totalFrames; f++) {
    const frameCam: CameraConfig = isTurntable
      ? { ...camera, yaw: (camera.yaw + (f * 360) / totalFrames) % 360 }
      : camera;
    const tSec = clip ? (f / totalFrames) * clip.duration : 0;
    const hi = rasterizeScene(scene, frameCam, light, w * ss, h * ss, clip?.name, tSec, softBands);
    if (ss === 2) {
      // Reuse stylize via crisp 2x downsample through renderSceneToPixelArt? No, keep rasterize clean:
      rawBuffers.push(downsampleBuffer2x(hi, w, h));
    } else {
      rawBuffers.push(hi);
    }
  }

  // Step 2: Build unified palette and stylize all frames with it
  const unifiedPalette = buildUnifiedPalette(rawBuffers, style, doc.sprite?.palette.colors);
  const renders: RenderResult[] = rawBuffers.map((buf) =>
    stylizeRasterBuffer(buf, style, unifiedPalette),
  );

  // Step 3: Emit Oxel Command[] (sprite setup, frames, layers, cels, tag)
  const { setupCmds, colorMode, spriteW, spriteH, existingFrames, layerInsertIndex } =
    ensureSpriteSetup(doc, w, h, unifiedPalette, bake, style);

  const cmds: Command[] = [...setupCmds];
  const baseLayer = makeLayer(bake.layerName.trim() || `3D ${scene.name}`, "base");
  cmds.push({ t: "layer.add", layer: baseLayer, index: layerInsertIndex });

  let normalLayerId: string | undefined;
  if (style.bakeNormalLayer) {
    const normalLayer = makeLayer(`${baseLayer.name} Normal`, "normal", { visible: false });
    normalLayerId = normalLayer.id;
    cmds.push({ t: "layer.add", layer: normalLayer, index: layerInsertIndex + 1 });
  }

  // Reuse frame 0 if document was freshly created or has 1 frame; otherwise append new animation frames cleanly
  const startFrameIdx =
    !doc.sprite || existingFrames.length === 1 ? 0 : existingFrames.length;
  const frameIds: string[] = [];

  for (let f = 0; f < totalFrames; f++) {
    const targetIdx = startFrameIdx + f;
    if (targetIdx < existingFrames.length) {
      const fid = existingFrames[targetIdx]!.id;
      frameIds.push(fid);
      cmds.push({ t: "frame.update", id: fid, patch: { durationMs } });
    } else {
      const fid = newId("frm");
      frameIds.push(fid);
      cmds.push({ t: "frame.add", frame: { id: fid, durationMs }, index: targetIdx });
    }
  }

  for (let f = 0; f < totalFrames; f++) {
    const r = renders[f]!;
    const fid = frameIds[f]!;
    const pixelValues =
      colorMode === "indexed" ? r.indexed : indexedToRgbaArray(r.indexed, r.palette);
    const fitted = fitValuesToSprite(pixelValues, r.width, r.height, spriteW, spriteH);
    cmds.push(regionPatch(baseLayer.id, fid, fitted.region, fitted.values));

    if (normalLayerId) {
      const normValues =
        colorMode === "indexed" ? normalsToIndexedArray(r.normals, r.palette) : r.normals;
      const fittedNorm = fitValuesToSprite(normValues, r.width, r.height, spriteW, spriteH);
      cmds.push(regionPatch(normalLayerId, fid, fittedNorm.region, fittedNorm.values));
    }
  }

  const tagName =
    (bake.tagName && bake.tagName.trim()) ||
    (isTurntable ? `turntable-${totalFrames}dir` : (clip?.name ?? "anim"));
  cmds.push({
    t: "tag.set",
    tag: {
      id: newId("tag"),
      name: tagName,
      from: startFrameIdx,
      to: startFrameIdx + totalFrames - 1,
      direction: "forward",
      color: "#f2662e",
    },
  });

  return {
    commands: cmds,
    label: isTurntable
      ? `Bake 3D turntable (${totalFrames}-dir ${scene.name})`
      : `Bake 3D animation (${tagName}, ${totalFrames}f)`,
    frameCount: totalFrames,
    width: w,
    height: h,
    layerId: baseLayer.id,
    normalLayerId,
    tagName,
    renders,
  };
}

function downsampleBuffer2x(hi: RasterBuffer, w: number, h: number): RasterBuffer {
  const count = w * h;
  const rgbaBuf = new Uint8ClampedArray(count * 4);
  const normalsBuf = new Uint32Array(count);
  const depthBuf = new Float32Array(count);
  depthBuf.fill(Infinity);
  const solidBuf = new Uint8Array(count);
  const hw = hi.width;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let covered = 0;
      let bestIdx = -1;
      let bestZ = Infinity;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const si = (y * 2 + dy) * hw + (x * 2 + dx);
          if (hi.solid[si]) {
            covered++;
            const z = hi.depth[si]!;
            if (z < bestZ) {
              bestZ = z;
              bestIdx = si;
            }
          }
        }
      }
      if (covered >= 2 && bestIdx >= 0) {
        const di = y * w + x;
        solidBuf[di] = 1;
        depthBuf[di] = bestZ;
        normalsBuf[di] = hi.normals[bestIdx]!;
        rgbaBuf[di * 4] = hi.rgba[bestIdx * 4]!;
        rgbaBuf[di * 4 + 1] = hi.rgba[bestIdx * 4 + 1]!;
        rgbaBuf[di * 4 + 2] = hi.rgba[bestIdx * 4 + 2]!;
        rgbaBuf[di * 4 + 3] = 255;
      }
    }
  }
  return { width: w, height: h, rgba: rgbaBuf, normals: normalsBuf, depth: depthBuf, solid: solidBuf };
}
