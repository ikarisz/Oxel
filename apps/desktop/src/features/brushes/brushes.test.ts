import {
  applyCommand,
  celKey,
  emptyDocument,
  makeLayer,
  parseHex,
  plotToPatch,
  readRegion,
  rect,
  resolveCel,
  spriteRegion,
  type Document,
} from "@oxel/core";
import { describe, expect, it } from "vitest";
import { computeBrushStroke, generateTipMask, sampleStrokePath } from "./brush-engine";
import { bitmapFromRows, DEFAULT_BRUSHES } from "./default-brushes";
import {
  createBrushOxcel,
  createBrushPackOxcel,
  decodeOxcel,
  encodeOxcel,
  encodeOxcelString,
  OXCEL_MAGIC,
  oxcelContainsCode,
} from "./oxcel-format";
import type { BrushDefinition } from "./types";

function makeTestDoc(): { doc: Document; layerId: string; frameId: string } {
  const doc = emptyDocument("test");
  const colors = [
    0x00000000,
    parseHex("#101018"), // 1 darkest outline
    parseHex("#303850"), // 2 slate dark
    parseHex("#586888"), // 3 slate mid
    parseHex("#90a8c8"), // 4 slate light
    parseHex("#d8e8ff"), // 5 slate bright
    parseHex("#f2662e"), // 6 ember accent
  ];
  const frameId = "frm_test000001";
  applyCommand(doc, { t: "sprite.create", width: 24, height: 24, colorMode: "indexed", palette: colors, frameId });
  applyCommand(doc, {
    t: "palette.ramps",
    ramps: [{ id: "rmp_slate", name: "Slate", indices: [1, 2, 3, 4, 5] }],
  });
  const layer = makeLayer("Base", "base");
  applyCommand(doc, { t: "layer.add", layer, index: 0 });
  return { doc, layerId: layer.id, frameId };
}

describe("oxcel-format (.oxcel codec)", () => {
  it("round-trips a single custom brush with OXCEL1 magic header", () => {
    const foliage = DEFAULT_BRUSHES.find((b) => b.id === "oxel-foliage-scatter")!;
    const pkg = createBrushOxcel(foliage);
    const bytes = encodeOxcel(pkg);
    const str = new TextDecoder().decode(bytes);
    expect(str.startsWith(`${OXCEL_MAGIC}\n`)).toBe(true);

    const decoded = decodeOxcel(bytes);
    expect(decoded.magic).toBe("OXCEL1");
    expect(decoded.kind).toBe("brush");
    expect(oxcelContainsCode(decoded)).toBe(false);
    expect(decoded.brushes).toHaveLength(1);
    expect(decoded.brushes![0]!.customTip?.width).toBe(5);
    expect(decoded.brushes![0]!.customTip?.pixels).toEqual(foliage.customTip?.pixels);
  });

  it("round-trips a brush pack and decodes raw JSON without magic prefix", () => {
    const pkg = createBrushPackOxcel("Starter Pack", "Artist", DEFAULT_BRUSHES.slice(0, 3));
    const decodedFromStr = decodeOxcel(encodeOxcelString(pkg));
    expect(decodedFromStr.kind).toBe("brush-pack");
    expect(decodedFromStr.brushes).toHaveLength(3);

    const rawJson = JSON.stringify(pkg);
    const decodedFromRaw = decodeOxcel(rawJson);
    expect(decodedFromRaw.brushes).toHaveLength(3);
  });

  it("rejects executable plugin payloads inside pure brush .oxcel files", () => {
    const malicious = JSON.stringify({
      magic: "OXCEL1",
      schemaVersion: 1,
      kind: "brush",
      name: "Trojan Brush",
      author: "Bad",
      version: "1.0.0",
      brushes: [{ id: "b1", name: "B1" }],
      plugins: [{ id: "p1", name: "P1", kind: "filter", source: "return { commands: [] };" }],
    });
    expect(() => decodeOxcel(malicious)).toThrow(/cannot carry executable plugin scripts/i);
  });

  it("strips prototype-pollution keys safely", () => {
    const raw = `OXCEL1\n{"magic":"OXCEL1","kind":"brush","name":"Safe","brushes":[{"id":"safe","name":"Safe","__proto__":{"polluted":true}}]}`;
    const pkg = decodeOxcel(raw);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(pkg.brushes![0]!.id).toBe("safe");
  });

  it("decodes @oxel/core OxcelDocument brush format seamlessly", () => {
    const coreEncoded = `OXCEL1\n${JSON.stringify({
      magic: "OXCEL1",
      formatVersion: 1,
      kind: "brush",
      name: "Core Custom Tip",
      author: "CoreArtist",
      version: "1.0.0",
      brush: {
        id: "core-leaf",
        name: "Core Leaf",
        author: "CoreArtist",
        version: "1.0.0",
        shape: "custom",
        tip: { width: 3, height: 3, bitmap: [0, 1, 0, 1, 1, 1, 0, 1, 0] },
        size: 3,
        spacing: 2,
        scatter: 1,
        jitter: 0.1,
        ditherPattern: "bayer4",
        shadeMode: "ramp-up",
        symmetry: "xy",
        tags: ["core"],
      },
    })}`;
    const pkg = decodeOxcel(coreEncoded);
    expect(pkg.kind).toBe("brush");
    expect(pkg.brushes).toHaveLength(1);
    const b = pkg.brushes![0]!;
    expect(b.tipKind).toBe("custom");
    expect(b.customTip?.pixels).toEqual([0, 1, 0, 1, 1, 1, 0, 1, 0]);
    expect(b.mode).toBe("shade");
    expect(b.shadeDirection).toBe("lighten");
    expect(b.symmetry).toEqual({ x: true, y: true });
  });
});

describe("brush-engine", () => {
  it("generates crisp tips for all built-in brushes", () => {
    expect(DEFAULT_BRUSHES.length).toBeGreaterThanOrEqual(7);
    for (const b of DEFAULT_BRUSHES) {
      const tip = generateTipMask(b);
      expect(tip.width).toBeGreaterThanOrEqual(1);
      expect(tip.height).toBeGreaterThanOrEqual(1);
      expect(tip.mask.some((v) => v === 1)).toBe(true);
    }
  });

  it("strips L-shaped doubles with pixel-perfect pen and applies X/Y symmetry", () => {
    const { doc, layerId, frameId } = makeTestDoc();
    const pen = DEFAULT_BRUSHES.find((b) => b.id === "oxel-pixel-perfect")!;
    const path = sampleStrokePath(
      [
        [2, 2],
        [3, 2],
        [3, 3],
        [4, 3],
      ],
      pen,
    );
    // L-corners stripped -> shorter than naive 4-point staircase
    expect(path.length).toBeLessThan(4);

    const res = computeBrushStroke(doc.sprite!, layerId, frameId, [[2, 2], [5, 5]], pen, {
      color: 6,
      symmetry: { x: true, y: true },
    });
    expect(res.command).not.toBeNull();
    applyCommand(doc, res.command!);
    const grid = readRegion(doc.sprite!, resolveCel(doc.sprite!, celKey(layerId, frameId)), spriteRegion(doc.sprite!));
    // All 4 quadrants painted symmetrically around 24x24
    expect(grid[2 * 24 + 2]).toBe(6);
    expect(grid[2 * 24 + 21]).toBe(6);
    expect(grid[21 * 24 + 2]).toBe(6);
    expect(grid[21 * 24 + 21]).toBe(6);
  });

  it("applies Bayer ordered dither deterministically", () => {
    const { doc, layerId, frameId } = makeTestDoc();
    const dither = DEFAULT_BRUSHES.find((b) => b.id === "oxel-soft-bayer")!;
    const res = computeBrushStroke(doc.sprite!, layerId, frameId, [[10, 10], [14, 10]], dither, { color: 6 });
    expect(res.command).not.toBeNull();
    // Density 0.5 should paint roughly half of stamped pixels, never 0 and never 100%
    expect(res.pixelCount).toBeGreaterThan(4);
    expect(res.pixelCount).toBeLessThan(45);
  });

  it("shifts colors along active palette ramps in shade mode without over-shifting", () => {
    const { doc, layerId, frameId } = makeTestDoc();
    // Fill a 10x10 block with index 3 (mid slate)
    const patch = plotToPatch(doc.sprite!, layerId, frameId, [{ points: rect({ x: 4, y: 4, w: 10, h: 10 }, true), value: 3 }]);
    applyCommand(doc, patch!);

    const lightShader = DEFAULT_BRUSHES.find((b) => b.id === "oxel-ramp-shader-light")!;
    // Repeatedly stroke over the same pixels in one stroke: should shift +1 (3 -> 4), NOT jump to 5!
    const res = computeBrushStroke(
      doc.sprite!,
      layerId,
      frameId,
      [
        [8, 8],
        [9, 8],
        [8, 8],
      ],
      lightShader,
      { color: 6 },
    );
    expect(res.command).not.toBeNull();
    applyCommand(doc, res.command!);
    const grid = readRegion(doc.sprite!, resolveCel(doc.sprite!, celKey(layerId, frameId)), spriteRegion(doc.sprite!));
    expect(grid[8 * 24 + 8]).toBe(4);
  });

  it("protects dark outline pixels in outline-aware mode and only replaces target in replace mode", () => {
    const { doc, layerId, frameId } = makeTestDoc();
    const patch = plotToPatch(doc.sprite!, layerId, frameId, [
      { points: rect({ x: 5, y: 5, w: 6, h: 6 }, true), value: 3 },
      { points: rect({ x: 4, y: 4, w: 8, h: 8 }, false), value: 1 }, // dark outline
    ]);
    applyCommand(doc, patch!);

    const outlineBrush = DEFAULT_BRUSHES.find((b) => b.id === "oxel-outline-aware")!;
    const res = computeBrushStroke(doc.sprite!, layerId, frameId, [[4, 6], [11, 6]], outlineBrush, { color: 6 });
    expect(res.command).not.toBeNull();
    applyCommand(doc, res.command!);
    const grid = readRegion(doc.sprite!, resolveCel(doc.sprite!, celKey(layerId, frameId)), spriteRegion(doc.sprite!));
    // Outline pixels at x=4 and x=11 remain 1; interior x=6 became 6; empty x=2 remains 0
    expect(grid[6 * 24 + 4]).toBe(1);
    expect(grid[6 * 24 + 11]).toBe(1);
    expect(grid[6 * 24 + 6]).toBe(6);
    expect(grid[6 * 24 + 2]).toBe(0);

    // Replace mode: replace index 6 with index 5 without touching index 3 or 1
    const replaceBrush: BrushDefinition = {
      ...DEFAULT_BRUSHES[1]!,
      id: "test-replace",
      mode: "replace",
      size: 5,
      replaceTarget: 6,
    };
    const repRes = computeBrushStroke(doc.sprite!, layerId, frameId, [[7, 6]], replaceBrush, { color: 5 });
    expect(repRes.command).not.toBeNull();
    applyCommand(doc, repRes.command!);
    const grid2 = readRegion(doc.sprite!, resolveCel(doc.sprite!, celKey(layerId, frameId)), spriteRegion(doc.sprite!));
    expect(grid2[6 * 24 + 6]).toBe(5);
    expect(grid2[9 * 24 + 6]).toBe(3); // untouched row outside prior color-6 stroke
    expect(grid2[4 * 24 + 6]).toBe(1); // outline untouched
  });

  it("supports custom 32x32 pixel bitmaps cleanly", () => {
    const { doc, layerId, frameId } = makeTestDoc();
    const custom: BrushDefinition = {
      ...DEFAULT_BRUSHES[0]!,
      id: "custom-cross",
      name: "Cross",
      tipKind: "custom",
      customTip: bitmapFromRows([".#.", "###", ".#."]),
      size: 3,
      pixelPerfect: false,
    };
    const res = computeBrushStroke(doc.sprite!, layerId, frameId, [[12, 12]], custom, { color: 6 });
    expect(res.pixelCount).toBe(5);
  });
});
