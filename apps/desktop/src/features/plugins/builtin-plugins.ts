import {
  cleanupGrid,
  labDist2,
  labToLch,
  lchToRgbInGamut,
  LIGHT_DIRS,
  line,
  newId,
  oklabToRgb,
  outlineMask,
  PaletteMatcher,
  parseHex,
  rampIndex,
  rgba,
  rgbToOklab,
  shiftOnRamp,
  solidMask,
  suggestRamps,
  unpack,
  type Color,
  type Command,
  type Point,
  type Ramp,
} from "@oxel/core";
import { brushDitherThreshold } from "../brushes/brush-engine";
import type { OxelPlugin, PluginContext, PluginRunResult } from "./types";

const DIR_OPTIONS = [
  { value: "tl", label: "Top-Left" },
  { value: "t", label: "Top" },
  { value: "tr", label: "Top-Right" },
  { value: "l", label: "Left" },
  { value: "r", label: "Right" },
  { value: "bl", label: "Bottom-Left" },
  { value: "b", label: "Bottom" },
  { value: "br", label: "Bottom-Right" },
];

// Authentic curated retro hardware & pixel-art palettes
const RETRO_PALETTES: Record<string, string[]> = {
  gameboy: ["#0f380f", "#306230", "#8bac0f", "#9bbc0f"],
  pico8: [
    "#000000", "#1d2b53", "#7e2553", "#008751",
    "#ab5236", "#5f574f", "#c2c3c7", "#fff1e8",
    "#ff004d", "#ffa300", "#ffec27", "#00e436",
    "#29adff", "#83769c", "#ff77a8", "#ffccaa",
  ],
  snes: [
    "#101018", "#202030", "#383850", "#585878", "#8888a8", "#c0c0d8", "#f0f0f8",
    "#401820", "#802830", "#c84040", "#f07858", "#f8c088",
    "#203828", "#306838", "#58a048", "#a0d868",
    "#183058", "#285898", "#4890d0", "#88c8f0",
    "#482858", "#804090", "#c068c8", "#f0a8e8",
    "#583820", "#906030", "#c89048", "#f0c868",
  ],
  endesga32: [
    "#be4a2f", "#d77643", "#ead4aa", "#e4a672", "#b86f50", "#733e39", "#3e2731", "#a22633",
    "#e43b44", "#f77622", "#feae34", "#fee761", "#63c74d", "#3e8948", "#265c42", "#193c3e",
    "#124e89", "#0099db", "#2ce8f5", "#ffffff", "#c0cbdc", "#8b9bb4", "#5a6988", "#3a4466",
    "#262b44", "#181425", "#ff0044", "#68386c", "#b55088", "#f6757a", "#e8b796", "#c28569",
  ],
};

function dirVec(key: string): [number, number] {
  const raw = LIGHT_DIRS[key] ?? [-1, -1];
  const len = Math.hypot(raw[0], raw[1]) || 1;
  return [raw[0] / len, raw[1] / len];
}

function allocGrid(mode: "indexed" | "rgba", n: number): Uint8Array | Uint32Array {
  return mode === "indexed" ? new Uint8Array(n) : new Uint32Array(n);
}

function blendColorInOklab(base: Color, tint: Color, amount: number): Color {
  const [br, bg, bb, ba] = unpack(base);
  if (ba === 0) return 0;
  const [tr, tg, tb] = unpack(tint);
  const [L1, a1, b1] = rgbToOklab(br, bg, bb);
  const [L2, a2, b2] = rgbToOklab(tr, tg, tb);
  const t = Math.max(0, Math.min(1, amount));
  const [nr, ng, nb] = oklabToRgb([L1 + (L2 - L1) * t, a1 + (a2 - a1) * t, b1 + (b2 - b1) * t]);
  return rgba(nr, ng, nb, ba);
}

function resolvePixelColor(sprite: PluginContext["sprite"], val: number): Color {
  if (val === 0) return 0;
  return sprite.colorMode === "indexed" ? (sprite.palette.colors[val] ?? 0) : val;
}

// ---------------------------------------------------------------------------
// 1. Smart Rim-Light & Atmospheric Depth
// ---------------------------------------------------------------------------
const smartRimLightPlugin: OxelPlugin = {
  id: "smart-rim-light",
  name: "Smart Rim-Light & Atmospheric Depth",
  version: "1.0.0",
  author: "Oxel",
  description:
    "Adds directional pixel-art rim lighting along form silhouettes using active palette ramps, plus optional atmospheric depth tinting.",
  kind: "filter",
  builtin: true,
  enabled: true,
  params: [
    { key: "lightDir", label: "Light Direction", type: "select", default: "tl", options: DIR_OPTIONS },
    {
      key: "rimStyle",
      label: "Rim Placement",
      type: "select",
      default: "key-rim",
      options: [
        { value: "key-rim", label: "Key Edge (facing light)" },
        { value: "back-rim", label: "Backlight Rim (opposite)" },
      ],
    },
    { key: "rimWidth", label: "Rim Width (px)", type: "number", default: 1, min: 1, max: 3, step: 1 },
    { key: "rimSteps", label: "Highlight Steps", type: "number", default: 1, min: 1, max: 2, step: 1 },
    { key: "rimTint", label: "Rim Tint Color", type: "color", default: "#fff1d0" },
    { key: "rimTintMix", label: "Tint Mix", type: "number", default: 0.25, min: 0, max: 0.8, step: 0.05 },
    { key: "atmoDepth", label: "Atmospheric Depth", type: "number", default: 0.2, min: 0, max: 0.65, step: 0.05 },
    { key: "atmoTint", label: "Atmosphere Tint", type: "color", default: "#4b6b9e" },
    {
      key: "outputMode",
      label: "Output Target",
      type: "select",
      default: "dedicated-layer",
      options: [
        { value: "dedicated-layer", label: "New 'Rim Light' Layer" },
        { value: "modify-active", label: "Modify Active Layer" },
      ],
    },
    { key: "allFrames", label: "Apply to All Frames", type: "boolean", default: false },
  ],
  run(ctx): PluginRunResult {
    const { sprite, params, cmd } = ctx;
    const w = sprite.width;
    const h = sprite.height;
    const [lx, ly] = dirVec(String(params.lightDir ?? "tl"));
    const sign = params.rimStyle === "back-rim" ? -1 : 1;
    const rx = lx * sign;
    const ry = ly * sign;
    const rimWidth = Math.max(1, Math.min(3, Math.round(Number(params.rimWidth ?? 1))));
    const rimSteps = Math.max(1, Math.min(2, Math.round(Number(params.rimSteps ?? 1))));
    const rimTint = parseHex(String(params.rimTint ?? "#fff1d0"));
    const rimTintMix = Math.max(0, Math.min(0.8, Number(params.rimTintMix ?? 0.25)));
    const atmoDepth = Math.max(0, Math.min(0.65, Number(params.atmoDepth ?? 0.2)));
    const atmoTint = parseHex(String(params.atmoTint ?? "#4b6b9e"));
    const dedicated = params.outputMode !== "modify-active";
    const frames = params.allFrames ? sprite.frames : sprite.frames.filter((f) => f.id === sprite.activeFrameId);

    const rIdx = rampIndex(sprite.palette.ramps as Ramp[]);
    const matcher = sprite.colorMode === "indexed" ? new PaletteMatcher([...sprite.palette.colors]) : null;
    const cmds: Command[] = [];

    let targetLayerId = sprite.activeLayerId;
    if (dedicated) {
      const existing = sprite.layers.find((l) => l.name === "Rim Light" && l.kind === "raster");
      if (existing) {
        targetLayerId = existing.id;
      } else {
        const activeIdx = sprite.layers.findIndex((l) => l.id === sprite.activeLayerId);
        const added = cmd.addLayer("Rim Light", "highlight", {}, activeIdx >= 0 ? activeIdx + 1 : sprite.layers.length);
        targetLayerId = added.layer.id;
        cmds.push(added.cmd);
      }
    }

    let totalRim = 0;
    let totalAtmo = 0;

    for (const f of frames) {
      const src = sprite.readLayer(sprite.activeLayerId, f.id);
      const solid = solidMask(src);
      const out = dedicated ? allocGrid(sprite.colorMode, w * h) : (src.slice() as Uint8Array | Uint32Array);
      const mask = new Uint8Array(w * h);

      const isSolid = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && solid[y * w + x] === 1;

      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          const v = src[i]!;
          if (!v) continue;

          // Estimate silhouette normal pointing outward from empty neighbors
          let nx = 0;
          let ny = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              if (!isSolid(x + dx, y + dy)) {
                nx += dx;
                ny += dy;
              }
            }
          }

          // Check distance along rim direction to nearest empty pixel
          let distRim = rimWidth + 1;
          for (let d = 1; d <= rimWidth; d++) {
            if (!isSolid(Math.round(x + rx * d), Math.round(y + ry * d))) {
              distRim = d;
              break;
            }
          }

          const nLen = Math.hypot(nx, ny);
          const dot = nLen > 0 ? (nx / nLen) * rx + (ny / nLen) * ry : 0;

          if (distRim <= rimWidth && (dot > 0.15 || (nLen === 0 && distRim <= rimWidth))) {
            // Skip very dark outer outline pixels if they have a lit inner neighbor so we rim the form cleanly
            let nextVal = v;
            if (sprite.colorMode === "indexed") {
              const stepped = shiftOnRamp(v, rimSteps, rIdx);
              if (rimTintMix > 0.01 && matcher) {
                const baseCol = resolvePixelColor(sprite, stepped);
                const blended = blendColorInOklab(baseCol, rimTint, rimTintMix);
                const [br, bg, bb] = unpack(blended);
                nextVal = matcher.nearest(br, bg, bb);
              } else {
                nextVal = stepped;
              }
            } else {
              const baseCol = resolvePixelColor(sprite, v);
              const [r, g, b, a] = unpack(baseCol);
              const [L, oa, ob] = rgbToOklab(r, g, b);
              const [lr, lg, lb] = oklabToRgb([Math.min(0.98, L + rimSteps * 0.14), oa, ob]);
              nextVal = blendColorInOklab(rgba(lr, lg, lb, a), rimTint, rimTintMix);
            }
            if (nextVal !== v || dedicated) {
              out[i] = nextVal;
              mask[i] = 1;
              totalRim++;
            }
          } else if (atmoDepth > 0.01 && (dot < -0.25 || y > h * 0.6)) {
            // Subtle atmospheric depth tint on shadowed / lower pixels
            const depthWeight = atmoDepth * (dot < -0.25 ? 0.85 : ((y / Math.max(1, h)) - 0.5) * 0.6);
            if (depthWeight > 0.05 && brushDitherThreshold("bayer4", x, y) < depthWeight + 0.35) {
              const baseCol = resolvePixelColor(sprite, v);
              const tinted = blendColorInOklab(baseCol, atmoTint, depthWeight);
              let nextVal = tinted;
              if (sprite.colorMode === "indexed" && matcher) {
                const [tr, tg, tb] = unpack(tinted);
                nextVal = matcher.nearest(tr, tg, tb);
              }
              if (nextVal !== v) {
                out[i] = nextVal;
                mask[i] = 1;
                totalAtmo++;
              }
            }
          }
        }
      }

      if (mask.some((m) => m === 1)) {
        cmds.push(cmd.patchCel(targetLayerId, f.id, { x: 0, y: 0, w, h }, out, dedicated ? mask : undefined));
      }
    }

    return {
      commands: cmds,
      message: `Smart Rim-Light applied (${totalRim} rim px, ${totalAtmo} depth px across ${frames.length} frame${frames.length > 1 ? "s" : ""}).`,
    };
  },
};

// ---------------------------------------------------------------------------
// 2. Palette Harmonizer & Retro Consoles
// ---------------------------------------------------------------------------
const paletteHarmonizerPlugin: OxelPlugin = {
  id: "palette-harmonizer",
  name: "Palette Harmonizer & Retro Consoles",
  version: "1.0.0",
  author: "Oxel",
  description:
    "Harmonizes sprite palettes in OKLCh (warm/cool/hue-unified ramps) or remaps sprites into classic GameBoy, PICO-8, SNES, or Endesga-32 palettes.",
  kind: "palette",
  builtin: true,
  enabled: true,
  params: [
    {
      key: "preset",
      label: "Mode / Console",
      type: "select",
      default: "warm-harmonize",
      options: [
        { value: "warm-harmonize", label: "Warm Lights / Cool Shadows" },
        { value: "cool-harmonize", label: "Cool Atmospheric Harmonize" },
        { value: "hue-unify", label: "Hue-Unified Ramps" },
        { value: "gameboy", label: "GameBoy DMG (4 colors)" },
        { value: "pico8", label: "PICO-8 (16 colors)" },
        { value: "snes", label: "SNES 15-bit Console" },
        { value: "endesga32", label: "Endesga-32 Pro Pixel Art" },
      ],
    },
    { key: "strength", label: "Strength", type: "number", default: 0.65, min: 0.1, max: 1, step: 0.05 },
    { key: "targetHue", label: "Target Hue (Hue-Unify)", type: "number", default: 32, min: 0, max: 360, step: 5 },
    { key: "contrast", label: "Contrast", type: "number", default: 1.0, min: 0.6, max: 1.5, step: 0.05 },
    { key: "rebuildRamps", label: "Auto-Suggest Palette Ramps", type: "boolean", default: true },
  ],
  run(ctx): PluginRunResult {
    const { sprite, params, cmd } = ctx;
    const preset = String(params.preset ?? "warm-harmonize");
    const strength = Math.max(0.1, Math.min(1, Number(params.strength ?? 0.65)));
    const targetHueDeg = Number(params.targetHue ?? 32);
    const contrast = Math.max(0.6, Math.min(1.5, Number(params.contrast ?? 1)));
    const rebuildRamps = params.rebuildRamps !== false;

    const cmds: Command[] = [];
    const retroHex = RETRO_PALETTES[preset];

    if (retroHex) {
      const targetColors: Color[] = [0x00000000, ...retroHex.map((h) => parseHex(h))];
      const matcher = new PaletteMatcher(targetColors);

      if (sprite.colorMode === "indexed") {
        // Build index remap table from old palette -> new retro palette
        const oldColors = sprite.palette.colors;
        const remap = new Map<number, number>();
        for (let i = 1; i < oldColors.length; i++) {
          const [r, g, b, a] = unpack(oldColors[i]!);
          if (a === 0) {
            remap.set(i, 0);
            continue;
          }
          remap.set(i, matcher.nearest(r, g, b));
        }

        cmds.push(cmd.setPalette(targetColors));
        if (rebuildRamps) {
          const suggested = suggestRamps(targetColors).map((r) => ({ id: newId("rmp"), name: r.name, indices: r.indices }));
          cmds.push(cmd.setRamps(suggested));
        }

        // Remap every raster layer & frame so existing art snaps to the retro palette
        for (const l of sprite.layers) {
          if (l.kind !== "raster") continue;
          for (const f of sprite.frames) {
            const g = sprite.readLayer(l.id, f.id);
            let changed = false;
            const next = new Uint8Array(g.length);
            for (let p = 0; p < g.length; p++) {
              const v = g[p]!;
              const nv = v === 0 ? 0 : (remap.get(v) ?? 1);
              next[p] = nv;
              if (nv !== v) changed = true;
            }
            if (changed) cmds.push(cmd.patchCel(l.id, f.id, { x: 0, y: 0, w: sprite.width, h: sprite.height }, next));
          }
        }
      } else {
        // RGBA mode: snap every pixel directly to nearest retro color
        cmds.push(cmd.setPalette(targetColors));
        for (const l of sprite.layers) {
          if (l.kind !== "raster") continue;
          for (const f of sprite.frames) {
            const g = sprite.readLayer(l.id, f.id);
            let changed = false;
            const next = new Uint32Array(g.length);
            for (let p = 0; p < g.length; p++) {
              const v = g[p]!;
              if (!v) continue;
              const [r, g2, b, a] = unpack(v);
              if (a === 0) continue;
              const ni = matcher.nearest(r, g2, b);
              const [nr, ng, nb] = unpack(targetColors[ni]!);
              const nv = rgba(nr, ng, nb, a);
              next[p] = nv;
              if (nv !== v) changed = true;
            }
            if (changed) cmds.push(cmd.patchCel(l.id, f.id, { x: 0, y: 0, w: sprite.width, h: sprite.height }, next));
          }
        }
      }

      return {
        commands: cmds,
        message: `Remapped sprite to ${preset.toUpperCase()} (${targetColors.length - 1} colors).`,
      };
    }

    // Perceptual OKLCh Harmonizer
    const targetRad = ((targetHueDeg % 360) * Math.PI) / 180;
    const transformColor = (c: Color): Color => {
      const [r, g, b, a] = unpack(c);
      if (a === 0) return 0;
      const [L, C, h] = labToLch(rgbToOklab(r, g, b));
      const nextL = Math.max(0.05, Math.min(0.98, 0.5 + (L - 0.5) * contrast));

      let desiredHue = h;
      let nextC = C;
      if (preset === "warm-harmonize") {
        // Classic pixel-art hue shift: lights pull toward warm yellow (1.25 rad), shadows toward cool indigo (-1.75 rad)
        const goal = nextL >= 0.52 ? 1.25 : -1.75;
        const delta = Math.atan2(Math.sin(goal - h), Math.cos(goal - h));
        desiredHue = h + delta * strength * 0.42;
        nextC = C * (1 + (nextL < 0.45 ? 0.1 : 0.04) * strength);
      } else if (preset === "cool-harmonize") {
        const goal = nextL >= 0.65 ? -2.3 : -1.85;
        const delta = Math.atan2(Math.sin(goal - h), Math.cos(goal - h));
        desiredHue = h + delta * strength * 0.48;
        nextC = C * (1 - 0.12 * strength);
      } else {
        // hue-unify
        const delta = Math.atan2(Math.sin(targetRad - h), Math.cos(targetRad - h));
        desiredHue = h + delta * strength * 0.65;
      }

      const [nr, ng, nb] = lchToRgbInGamut([nextL, Math.max(0, Math.min(0.32, nextC)), desiredHue]);
      return rgba(nr, ng, nb, a);
    };

    const nextPalette = sprite.palette.colors.map((c, idx) => (idx === 0 ? 0 : transformColor(c)));
    cmds.push(cmd.setPalette(nextPalette));
    if (rebuildRamps && sprite.colorMode === "indexed") {
      const suggested = suggestRamps(nextPalette).map((r) => ({ id: newId("rmp"), name: r.name, indices: r.indices }));
      cmds.push(cmd.setRamps(suggested));
    }

    if (sprite.colorMode === "rgba") {
      for (const l of sprite.layers) {
        if (l.kind !== "raster") continue;
        for (const f of sprite.frames) {
          const g = sprite.readLayer(l.id, f.id);
          let changed = false;
          const next = new Uint32Array(g.length);
          for (let p = 0; p < g.length; p++) {
            const v = g[p]!;
            if (!v) continue;
            const nv = transformColor(v);
            next[p] = nv;
            if (nv !== v) changed = true;
          }
          if (changed) cmds.push(cmd.patchCel(l.id, f.id, { x: 0, y: 0, w: sprite.width, h: sprite.height }, next));
        }
      }
    }

    return {
      commands: cmds,
      message: `Harmonized ${nextPalette.length - 1} palette colors (${preset}, strength ${Math.round(strength * 100)}%).`,
    };
  },
};

// ---------------------------------------------------------------------------
// 3. Auto-Outline & Cluster Polish
// ---------------------------------------------------------------------------
const autoOutlinePolishPlugin: OxelPlugin = {
  id: "auto-outline-polish",
  name: "Auto-Outline & Cluster Polish",
  version: "1.0.0",
  author: "Oxel",
  description:
    "Runs a contrast-aware orphan & jaggy cluster cleanup pass, then generates a light-aware selective outline (selout) or crisp contour.",
  kind: "filter",
  builtin: true,
  enabled: true,
  params: [
    {
      key: "outlineStyle",
      label: "Outline Style",
      type: "select",
      default: "selout",
      options: [
        { value: "selout", label: "Light-Aware Selout (outside)" },
        { value: "inner-selout", label: "Inner Selout (inside)" },
        { value: "dark", label: "Dark Contour (outside)" },
        { value: "polish-only", label: "Cluster Polish Only (no outline)" },
      ],
    },
    { key: "lightDir", label: "Light Direction", type: "select", default: "tl", options: DIR_OPTIONS },
    { key: "corners", label: "Include Diagonal Corners", type: "boolean", default: false },
    { key: "cleanOrphans", label: "Remove Orphan Pixels", type: "boolean", default: true },
    { key: "cleanJaggies", label: "Clean Staircase Doubles", type: "boolean", default: true },
    {
      key: "orphanThreshold",
      label: "Feature Contrast Guard",
      type: "number",
      default: 0.3,
      min: 0.1,
      max: 0.6,
      step: 0.05,
    },
    {
      key: "outputLayer",
      label: "Outline Target",
      type: "select",
      default: "dedicated-layer",
      options: [
        { value: "dedicated-layer", label: "New 'Outline' Layer" },
        { value: "modify-active", label: "Merge onto Active Layer" },
      ],
    },
    { key: "allFrames", label: "Apply to All Frames", type: "boolean", default: false },
  ],
  run(ctx): PluginRunResult {
    const { sprite, params, cmd } = ctx;
    const w = sprite.width;
    const h = sprite.height;
    const style = String(params.outlineStyle ?? "selout");
    const [lx, ly] = dirVec(String(params.lightDir ?? "tl"));
    const corners = params.corners === true;
    const cleanOrphans = params.cleanOrphans !== false;
    const cleanJaggies = params.cleanJaggies !== false;
    const threshold = Math.max(0.1, Math.min(0.6, Number(params.orphanThreshold ?? 0.3)));
    const dedicated = params.outputLayer !== "modify-active" && style !== "polish-only" && style !== "inner-selout";
    const frames = params.allFrames ? sprite.frames : sprite.frames.filter((f) => f.id === sprite.activeFrameId);

    const rIdx = rampIndex(sprite.palette.ramps as Ramp[]);
    const matcher = sprite.colorMode === "indexed" ? new PaletteMatcher([...sprite.palette.colors]) : null;
    const darkestIdx =
      sprite.colorMode === "indexed"
        ? sprite.palette.colors.reduce(
            (best, c, i) => {
              if (i === 0) return best;
              const [r, g, b] = unpack(c);
              const L = rgbToOklab(r, g, b)[0];
              return L < best.L ? { i, L } : best;
            },
            { i: 1, L: Infinity },
          ).i
        : parseHex("#14121d");

    const cmds: Command[] = [];
    let outlineLayerId = sprite.activeLayerId;
    if (dedicated) {
      const existing = sprite.layers.find((l) => l.name === "Outline" && l.kind === "raster");
      if (existing) {
        outlineLayerId = existing.id;
      } else {
        const activeIdx = sprite.layers.findIndex((l) => l.id === sprite.activeLayerId);
        const added = cmd.addLayer("Outline", "outline", {}, activeIdx >= 0 ? activeIdx + 1 : sprite.layers.length);
        outlineLayerId = added.layer.id;
        cmds.push(added.cmd);
      }
    }

    let polishedCount = 0;
    let outlinedCount = 0;

    const N4: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const N8: [number, number][] = [...N4, [1, 1], [1, -1], [-1, 1], [-1, -1]];

    const darkenForSelout = (neighborVal: number, steps: number): number => {
      if (sprite.colorMode === "indexed") {
        const shifted = shiftOnRamp(neighborVal, -steps, rIdx);
        if (shifted !== neighborVal) return shifted;
        const [r, g, b] = unpack(sprite.palette.colors[neighborVal] ?? 0);
        const [L, a, bb] = rgbToOklab(r, g, b);
        const [nr, ng, nb] = oklabToRgb([Math.max(0.06, L - steps * 0.18), a, bb]);
        return matcher ? matcher.nearest(nr, ng, nb) : darkestIdx;
      }
      const [r, g, b, a] = unpack(neighborVal);
      const [L, oa, ob] = rgbToOklab(r, g, b);
      const [nr, ng, nb] = oklabToRgb([Math.max(0.05, L - steps * 0.2), oa, ob]);
      return rgba(nr, ng, nb, a);
    };

    for (const f of frames) {
      let grid = sprite.readLayer(sprite.activeLayerId, f.id);
      let activeDirty = false;

      // Pass 1: Contrast-aware orphan & jaggy polish
      if (cleanOrphans) {
        const next = grid.slice() as Uint8Array | Uint32Array;
        const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? grid[y * w + x]! : 0);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const v = at(x, y);
            if (!v) continue;
            let hasSame = false;
            const counts = new Map<number, number>();
            for (const [dx, dy] of N8) {
              const n = at(x + dx, y + dy);
              if (n === v) {
                hasSame = true;
                break;
              }
              counts.set(n, (counts.get(n) ?? 0) + 1);
            }
            if (hasSame) continue;
            const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
            if (best === 0 && (counts.get(0) ?? 0) >= 7) continue;
            if (best !== 0) {
              const [r1, g1, b1] = unpack(resolvePixelColor(sprite, v));
              const [r2, g2, b2] = unpack(resolvePixelColor(sprite, best));
              const dist = Math.sqrt(labDist2(rgbToOklab(r1, g1, b1), rgbToOklab(r2, g2, b2)));
              if (dist > threshold) continue; // Keep intentional high-contrast feature (eye, glint, rivet)
            }
            next[y * w + x] = best;
            polishedCount++;
            activeDirty = true;
          }
        }
        grid = next;
      }

      if (cleanJaggies) {
        const rep = cleanupGrid(grid, w, h, ["doubles"], { palette: [...sprite.palette.colors] });
        if (rep.fixed.length > 0) {
          grid = rep.grid;
          polishedCount += rep.fixed.length;
          activeDirty = true;
        }
      }

      // Pass 2: Light-aware selout or dark outline
      if (style !== "polish-only") {
        const solid = solidMask(grid);
        const mode = style === "inner-selout" ? "inside" : "outside";
        const edge = outlineMask(solid, w, h, mode, corners);
        const outGrid = dedicated ? allocGrid(sprite.colorMode, w * h) : (grid.slice() as Uint8Array | Uint32Array);
        const outMask = new Uint8Array(w * h);

        const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? grid[y * w + x]! : 0);

        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const i = y * w + x;
            if (!edge[i]) continue;

            // Find nearest solid neighbor and direction pointing outward
            let sampleVal = at(x, y);
            let outDx = 0;
            let outDy = 0;
            const dirs = corners ? N8 : N4;
            for (const [dx, dy] of dirs) {
              const nv = at(x + dx, y + dy);
              if (mode === "outside" && nv) {
                if (!sampleVal) sampleVal = nv;
                outDx -= dx;
                outDy -= dy;
              } else if (mode === "inside" && !nv) {
                outDx += dx;
                outDy += dy;
              }
            }

            let val: number;
            if (style === "dark") {
              val = darkestIdx;
            } else {
              const len = Math.hypot(outDx, outDy) || 1;
              const dot = (outDx / len) * lx + (outDy / len) * ly;
              // Lit edges step 1 darker (softer selout), shadow edges step 2 darker (crisp grounding)
              const steps = dot > 0.2 ? 1 : dot < -0.2 ? 2 : 2;
              val = sampleVal ? darkenForSelout(sampleVal, steps) : darkestIdx;
            }

            outGrid[i] = val;
            outMask[i] = 1;
            outlinedCount++;
          }
        }

        if (activeDirty && dedicated) {
          cmds.push(cmd.patchCel(sprite.activeLayerId, f.id, { x: 0, y: 0, w, h }, grid));
        }
        if (outMask.some((m) => m === 1)) {
          cmds.push(cmd.patchCel(outlineLayerId, f.id, { x: 0, y: 0, w, h }, outGrid, dedicated ? outMask : undefined));
        } else if (activeDirty) {
          cmds.push(cmd.patchCel(sprite.activeLayerId, f.id, { x: 0, y: 0, w, h }, grid));
        }
      } else if (activeDirty) {
        cmds.push(cmd.patchCel(sprite.activeLayerId, f.id, { x: 0, y: 0, w, h }, grid));
      }
    }

    return {
      commands: cmds,
      message: `Cluster Polish & Outline complete (${polishedCount} cleaned px, ${outlinedCount} outline px).`,
    };
  },
};

// ---------------------------------------------------------------------------
// 4. Seamless Tile & Isometric Helper
// ---------------------------------------------------------------------------
const seamlessIsoHelperPlugin: OxelPlugin = {
  id: "seamless-iso-helper",
  name: "Seamless Tile & Isometric Helper",
  version: "1.0.0",
  author: "Oxel",
  description:
    "Wraps textures toroidally with optional seam blending for seamless tiles, or generates pixel-perfect 2:1 isometric blocks and floor guides.",
  kind: "generator",
  builtin: true,
  enabled: true,
  params: [
    {
      key: "mode",
      label: "Operation",
      type: "select",
      default: "seamless-wrap",
      options: [
        { value: "seamless-wrap", label: "Seamless Wrap Offset" },
        { value: "seamless-mirror", label: "Seamless 4-Way Mirror" },
        { value: "iso-cube", label: "Generate 2:1 Isometric Block" },
        { value: "iso-tile-grid", label: "Generate 2:1 Iso Floor Guide" },
      ],
    },
    { key: "offsetX", label: "Wrap Offset X (0 = half)", type: "number", default: 0, min: -256, max: 256, step: 1 },
    { key: "offsetY", label: "Wrap Offset Y (0 = half)", type: "number", default: 0, min: -256, max: 256, step: 1 },
    { key: "blendEdge", label: "Seam Dither Blend (px)", type: "number", default: 0, min: 0, max: 6, step: 1 },
    { key: "isoWidth", label: "Iso Tile Width (even)", type: "number", default: 32, min: 8, max: 128, step: 2 },
    { key: "isoDepth", label: "Iso Block Height (px)", type: "number", default: 16, min: 4, max: 64, step: 1 },
  ],
  run(ctx): PluginRunResult {
    const { sprite, params, cmd } = ctx;
    const w = sprite.width;
    const h = sprite.height;
    const mode = String(params.mode ?? "seamless-wrap");

    if (mode === "seamless-wrap" || mode === "seamless-mirror") {
      const src = sprite.readLayer(sprite.activeLayerId, sprite.activeFrameId);
      const out = allocGrid(sprite.colorMode, w * h);

      if (mode === "seamless-wrap") {
        const rawOx = Math.round(Number(params.offsetX ?? 0));
        const rawOy = Math.round(Number(params.offsetY ?? 0));
        const ox = rawOx === 0 ? Math.floor(w / 2) : rawOx;
        const oy = rawOy === 0 ? Math.floor(h / 2) : rawOy;
        const blend = Math.max(0, Math.min(6, Math.round(Number(params.blendEdge ?? 0))));

        for (let y = 0; y < h; y++) {
          const sy = (((y - oy) % h) + h) % h;
          for (let x = 0; x < w; x++) {
            const sx = (((x - ox) % w) + w) % w;
            let val = src[sy * w + sx]!;
            if (blend > 0) {
              // Soft ordered dither stitching right along the wrapped seam centerline
              const dxSeam = Math.min(Math.abs(x - ((ox % w) + w) % w), w - Math.abs(x - ((ox % w) + w) % w));
              const dySeam = Math.min(Math.abs(y - ((oy % h) + h) % h), h - Math.abs(y - ((oy % h) + h) % h));
              const d = Math.min(dxSeam, dySeam);
              if (d < blend) {
                const mix = 1 - d / blend;
                if (brushDitherThreshold("bayer4", x, y) < mix * 0.5) {
                  val = src[y * w + x]! || val;
                }
              }
            }
            out[y * w + x] = val;
          }
        }
        return {
          commands: [cmd.patchCel(sprite.activeLayerId, sprite.activeFrameId, { x: 0, y: 0, w, h }, out)],
          message: `Wrapped tile seamlessly by (${ox}, ${oy})${blend ? ` with ${blend}px seam blend` : ""}.`,
        };
      }

      // seamless-mirror: mirror top-left quadrant across X and Y for guaranteed tileability
      const hw = Math.max(1, Math.floor(w / 2));
      const hh = Math.max(1, Math.floor(h / 2));
      for (let y = 0; y < h; y++) {
        const sy = y < hh ? y : Math.max(0, Math.min(hh - 1, h - 1 - y));
        for (let x = 0; x < w; x++) {
          const sx = x < hw ? x : Math.max(0, Math.min(hw - 1, w - 1 - x));
          out[y * w + x] = src[sy * w + sx]!;
        }
      }
      return {
        commands: [cmd.patchCel(sprite.activeLayerId, sprite.activeFrameId, { x: 0, y: 0, w, h }, out)],
        message: "Generated 4-way mirrored seamless tile from top-left quadrant.",
      };
    }

    // Isometric 2:1 Generator
    const rawIsoW = Math.max(8, Math.min(w, Math.round(Number(params.isoWidth ?? Math.min(32, w)))));
    const isoW = rawIsoW - (rawIsoW % 2); // force even for crisp 2:1 pixel steps
    const halfW = isoW / 2;
    const halfH = Math.max(2, Math.floor(isoW / 4));
    const depth = Math.max(4, Math.min(h - halfH * 2, Math.round(Number(params.isoDepth ?? halfH * 2))));

    const rIdx = rampIndex(sprite.palette.ramps as Ramp[]);
    const baseColor =
      sprite.activeColor || (sprite.colorMode === "indexed" ? Math.min(2, sprite.palette.colors.length - 1) : parseHex("#7e87a8"));

    const pickShade = (steps: number): number => {
      if (sprite.colorMode === "indexed") {
        const shifted = shiftOnRamp(baseColor, steps, rIdx);
        if (shifted !== baseColor) return shifted;
        const matcher = new PaletteMatcher([...sprite.palette.colors]);
        const [r, g, b] = unpack(sprite.palette.colors[baseColor] ?? parseHex("#8888a8"));
        const [L, a, bb] = rgbToOklab(r, g, b);
        const [nr, ng, nb] = oklabToRgb([Math.max(0.06, Math.min(0.96, L + steps * 0.14)), a, bb]);
        return matcher.nearest(nr, ng, nb);
      }
      const [r, g, b] = unpack(baseColor);
      const [L, a, bb] = rgbToOklab(r, g, b);
      const [nr, ng, nb] = oklabToRgb([Math.max(0.06, Math.min(0.96, L + steps * 0.14)), a, bb]);
      return rgba(nr, ng, nb, 255);
    };

    const topCol = pickShade(1);
    const leftCol = baseColor;
    const rightCol = pickShade(-1);
    const lineCol = pickShade(-2);

    const cmds: Command[] = [];
    const cx = Math.floor(w / 2);

    if (mode === "iso-cube") {
      const added = cmd.addLayer("Iso Block", "base", {}, sprite.layers.length);
      cmds.push(added.cmd);
      const out = allocGrid(sprite.colorMode, w * h);
      const totalH = halfH * 2 + depth;
      const topY = Math.max(0, Math.floor((h - totalH) / 2));

      const put = (x: number, y: number, val: number) => {
        if (x >= 0 && y >= 0 && x < w && y < h) out[y * w + x] = val;
      };

      // Top diamond face (crisp 2:1 pixel steps: each y step expands +/- 2 px horizontally)
      for (let dy = 0; dy < halfH * 2; dy++) {
        const span = dy < halfH ? (dy + 1) * 2 : (halfH * 2 - dy) * 2;
        const x0 = cx - span;
        const x1 = cx + span - 1;
        for (let x = x0; x <= x1; x++) put(x, topY + dy, topCol);
      }

      // Left (lit) and right (shadow) extruded walls
      for (let x = cx - halfW; x < cx + halfW; x++) {
        const dxFromEdge = x < cx ? x - (cx - halfW) : cx + halfW - 1 - x;
        const startY = topY + halfH + Math.floor(dxFromEdge / 2);
        const col = x < cx ? leftCol : rightCol;
        for (let d = 0; d < depth; d++) {
          put(x, startY + d, col);
        }
      }

      // Crisp 2:1 outer edge & center highlight seam
      for (let dy = 0; dy < halfH; dy++) {
        put(cx - (dy + 1) * 2, topY + dy, lineCol);
        put(cx - (dy + 1) * 2 + 1, topY + dy, lineCol);
        put(cx + (dy + 1) * 2 - 1, topY + dy, lineCol);
        put(cx + (dy + 1) * 2 - 2, topY + dy, lineCol);
      }
      for (let d = 0; d < depth; d++) {
        put(cx - halfW, topY + halfH + d, lineCol);
        put(cx + halfW - 1, topY + halfH + d, lineCol);
      }
      for (let dy = 0; dy < halfH; dy++) {
        const bx = cx - halfW + dy * 2;
        const by = topY + halfH + depth + dy;
        put(bx, by, lineCol);
        put(bx + 1, by, lineCol);
        const rx = cx + halfW - 1 - dy * 2;
        put(rx, by, lineCol);
        put(rx - 1, by, lineCol);
      }

      cmds.push(cmd.patchCel(added.layer.id, sprite.activeFrameId, { x: 0, y: 0, w, h }, out));
      return {
        commands: cmds,
        message: `Generated ${isoW}x${halfH * 2} 2:1 isometric block (depth ${depth}px) on layer "Iso Block".`,
      };
    }

    // iso-tile-grid: non-exportable sketch guide layer with crisp 2:1 isometric diamond grid
    const added = cmd.addLayer("Iso Guide", "sketch", { opacity: 0.45, exportable: false }, sprite.layers.length);
    cmds.push(added.cmd);
    const pts: Point[] = [];
    const tileW = Math.max(8, isoW);
    const tileH = Math.max(4, Math.floor(tileW / 2));

    for (let gy = -tileH; gy < h + tileH; gy += tileH) {
      for (let gx = -tileW; gx < w + tileW; gx += tileW) {
        const midX = gx + tileW / 2;
        const midY = gy + tileH / 2;
        pts.push(
          ...line(midX, gy, gx + tileW, midY),
          ...line(gx + tileW, midY, midX, gy + tileH),
          ...line(midX, gy + tileH, gx, midY),
          ...line(gx, midY, midX, gy),
        );
      }
    }
    const patch = cmd.plotPixels(added.layer.id, sprite.activeFrameId, [{ points: pts, value: lineCol }]);
    if (patch) cmds.push(patch);

    return {
      commands: cmds,
      message: `Generated ${tileW}x${tileH} 2:1 isometric floor guide on sketch layer "Iso Guide".`,
    };
  },
};

// ---------------------------------------------------------------------------
// 5. Drop Shadow & Cast Ground Shadow
// ---------------------------------------------------------------------------
const castGroundShadowPlugin: OxelPlugin = {
  id: "cast-ground-shadow",
  name: "Drop Shadow & Cast Ground Shadow",
  version: "1.0.0",
  author: "Oxel",
  description:
    "Generates grounded pixel-art contact shadows, directional cast ground shadows, or crisp drop shadows on a dedicated shadow layer across all animation frames.",
  kind: "generator",
  builtin: true,
  enabled: true,
  params: [
    {
      key: "shadowStyle",
      label: "Shadow Style",
      type: "select",
      default: "contact-ellipse",
      options: [
        { value: "contact-ellipse", label: "Contact Ground Ellipse" },
        { value: "cast-angled", label: "Directional Cast Shadow" },
        { value: "drop-offset", label: "Offset Drop Shadow" },
      ],
    },
    {
      key: "lightDir",
      label: "Light Direction",
      type: "select",
      default: "tl",
      options: [
        { value: "tl", label: "Top-Left" },
        { value: "t", label: "Top" },
        { value: "tr", label: "Top-Right" },
        { value: "l", label: "Left" },
        { value: "r", label: "Right" },
      ],
    },
    { key: "offsetX", label: "Offset X (px)", type: "number", default: 1, min: -16, max: 16, step: 1 },
    { key: "offsetY", label: "Offset Y (px)", type: "number", default: 2, min: -16, max: 16, step: 1 },
    { key: "squashY", label: "Ground Squash", type: "number", default: 0.3, min: 0.15, max: 0.6, step: 0.05 },
    { key: "ditherEdge", label: "Bayer Soft Edge", type: "boolean", default: true },
    { key: "opacity", label: "Shadow Layer Opacity", type: "number", default: 0.55, min: 0.2, max: 0.95, step: 0.05 },
    { key: "allFrames", label: "Generate Across All Frames", type: "boolean", default: true },
  ],
  run(ctx): PluginRunResult {
    const { sprite, params, cmd } = ctx;
    const w = sprite.width;
    const h = sprite.height;
    const style = String(params.shadowStyle ?? "contact-ellipse");
    const [lx] = dirVec(String(params.lightDir ?? "tl"));
    const offsetX = Math.round(Number(params.offsetX ?? 1));
    const offsetY = Math.round(Number(params.offsetY ?? 2));
    const squashY = Math.max(0.15, Math.min(0.6, Number(params.squashY ?? 0.3)));
    const ditherEdge = params.ditherEdge !== false;
    const opacity = Math.max(0.2, Math.min(0.95, Number(params.opacity ?? 0.55)));
    const frames = params.allFrames !== false ? sprite.frames : sprite.frames.filter((f) => f.id === sprite.activeFrameId);

    // Pick darkest palette index (or deep cool shadow RGBA)
    const shadowVal =
      sprite.colorMode === "indexed"
        ? sprite.palette.colors.reduce(
            (best, c, i) => {
              if (i === 0) return best;
              const [r, g, b] = unpack(c);
              const L = rgbToOklab(r, g, b)[0];
              return L < best.L ? { i, L } : best;
            },
            { i: 1, L: Infinity },
          ).i
        : parseHex("#121020");

    const cmds: Command[] = [];
    let shadowLayerId: string;
    const existing = sprite.layers.find((l) => l.name === "Shadow" && l.kind === "raster");
    if (existing) {
      shadowLayerId = existing.id;
      cmds.push(cmd.updateLayer(existing.id, { opacity, blend: "multiply" }));
    } else {
      // Insert shadow layer at bottom (index 0) so it always sits under the character
      const added = cmd.addLayer("Shadow", "shade", { opacity, blend: "multiply" }, 0);
      shadowLayerId = added.layer.id;
      cmds.push(added.cmd);
    }

    let renderedFrames = 0;

    for (const f of frames) {
      // Build silhouette from composited visible exportable layers (excluding existing Shadow layer)
      const silhouette = new Uint8Array(w * h);
      let minX = w;
      let maxX = -1;
      let minY = h;
      let maxY = -1;

      for (const l of sprite.layers) {
        if (l.kind !== "raster" || !l.visible || l.id === shadowLayerId) continue;
        const g = sprite.readLayer(l.id, f.id);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            if (g[y * w + x]) {
              silhouette[y * w + x] = 1;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
      }

      if (maxX < minX || maxY < minY) continue;

      const out = allocGrid(sprite.colorMode, w * h);
      const mask = new Uint8Array(w * h);

      if (style === "contact-ellipse") {
        // Compute grounded foot span near bottom 20% of silhouette
        const footTop = Math.max(minY, maxY - Math.max(2, Math.round((maxY - minY + 1) * 0.2)));
        let fx0 = w;
        let fx1 = -1;
        for (let y = footTop; y <= maxY; y++) {
          for (let x = minX; x <= maxX; x++) {
            if (silhouette[y * w + x]) {
              if (x < fx0) fx0 = x;
              if (x > fx1) fx1 = x;
            }
          }
        }
        const spanW = Math.max(3, (fx1 >= fx0 ? fx1 - fx0 + 1 : maxX - minX + 1) + 2);
        const rx = spanW / 2;
        const ry = Math.max(1.5, Math.round(rx * squashY));
        const cx = (fx1 >= fx0 ? (fx0 + fx1) / 2 : (minX + maxX) / 2) + offsetX;
        const cy = Math.min(h - 1, maxY + Math.max(0, offsetY - 1));

        for (let y = Math.max(0, Math.floor(cy - ry - 1)); y <= Math.min(h - 1, Math.ceil(cy + ry + 1)); y++) {
          for (let x = Math.max(0, Math.floor(cx - rx - 1)); x <= Math.min(w - 1, Math.ceil(cx + rx + 1)); x++) {
            const norm = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
            if (norm <= 1.0) {
              if (ditherEdge && norm > 0.68 && brushDitherThreshold("bayer2", x, y) > 0.5) continue;
              out[y * w + x] = shadowVal;
              mask[y * w + x] = 1;
            }
          }
        }
      } else if (style === "cast-angled") {
        // Project every solid pixel downward onto ground plane maxY with directional skew opposite light
        const skew = -lx * 0.75;
        for (let y = minY; y <= maxY; y++) {
          const heightAboveGround = maxY - y;
          const py = Math.min(h - 1, Math.round(maxY + heightAboveGround * squashY * 0.65 + Math.max(0, offsetY - 1)));
          for (let x = minX; x <= maxX; x++) {
            if (!silhouette[y * w + x]) continue;
            const px = Math.round(x + heightAboveGround * skew + offsetX);
            if (px < 0 || px >= w || py < 0 || py >= h) continue;
            if (ditherEdge && heightAboveGround > (maxY - minY) * 0.55 && brushDitherThreshold("bayer4", px, py) > 0.6) {
              continue;
            }
            out[py * w + px] = shadowVal;
            mask[py * w + px] = 1;
          }
        }
      } else {
        // drop-offset
        for (let y = minY; y <= maxY; y++) {
          for (let x = minX; x <= maxX; x++) {
            if (!silhouette[y * w + x]) continue;
            const px = x + offsetX;
            const py = y + offsetY;
            if (px < 0 || px >= w || py < 0 || py >= h) continue;
            if (ditherEdge && brushDitherThreshold("bayer4", px, py) > 0.78) continue;
            out[py * w + px] = shadowVal;
            mask[py * w + px] = 1;
          }
        }
      }

      if (mask.some((m) => m === 1)) {
        cmds.push(cmd.patchCel(shadowLayerId, f.id, { x: 0, y: 0, w, h }, out));
        renderedFrames++;
      }
    }

    return {
      commands: cmds,
      message: `Generated ${style} shadow on "Shadow" layer across ${renderedFrames} frame${renderedFrames === 1 ? "" : "s"}.`,
    };
  },
};

export const BUILTIN_PLUGINS: OxelPlugin[] = [
  smartRimLightPlugin,
  paletteHarmonizerPlugin,
  autoOutlinePolishPlugin,
  seamlessIsoHelperPlugin,
  castGroundShadowPlugin,
];
