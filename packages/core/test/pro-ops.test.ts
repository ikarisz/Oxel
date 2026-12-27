import { describe, expect, it } from "vitest";
import {
  applyCommand,
  autoKeep,
  combineSelection,
  createBrushOxcel,
  createBrushPackOxcel,
  createPluginOxcel,
  createPresetOxcel,
  decodeOxcel,
  ellipseSelection,
  encodeOxcel,
  encodeOxcelString,
  extractSelectedPixels,
  glyph3x5,
  groupMaterials,
  invertSelection,
  magicWandSelection,
  MATERIALS,
  mergeLayersCommands,
  mergeLayersGrid,
  moveSelection,
  normalSheet,
  OXCEL_MAGIC,
  OxcelError,
  packSheet,
  polygonSelection,
  rasterizeBrushTip,
  rect,
  rectSelection,
  reshadeGrid,
  roughenGrid,
  selectionBounds,
  spriteFingerprint,
  textMask,
  textureGrid,
} from "../src/index";
import { addLayer, makeDoc, PALETTE, plot } from "./helpers";

describe("restyle", () => {
  it("autoKeep, groupMaterials, and reshadeGrid work cleanly and handle contrast<=0", () => {
    const W = 12, H = 12;
    const g = new Uint8Array(W * H);
    for (let y = 2; y < 10; y++)
      for (let x = 2; x < 10; x++) {
        g[y * W + x] = x === 2 || y === 2 || x === 9 || y === 9 ? 1 : 9;
      }
    g[5 * W + 5] = 8; // white glint

    const keep = new Set(autoKeep(PALETTE, [1, 8, 9]));
    expect(keep.has(1)).toBe(true);
    expect(keep.has(8)).toBe(true);
    expect(keep.has(9)).toBe(false);

    const mats = groupMaterials(g, PALETTE, keep);
    expect(mats).toHaveLength(1);
    expect(mats[0]!.indices).toContain(9);

    const rampOf = new Map<number, number[]>([[9, [3, 9, 15]]]);
    const out = reshadeGrid(g, W, H, { light: [-1, -1], keep, rampOf, contrast: 0 });
    expect(out[5 * W + 5]).toBe(8); // glint preserved
    expect(out[2 * W + 2]).toBe(1); // outline preserved
    expect(out.every((v) => !Number.isNaN(v))).toBe(true);
    expect([3, 9, 15]).toContain(out[4 * W + 4]);
  });
});

describe("texture", () => {
  it("generates all 10 materials within 1..n including odd-scale roof", () => {
    for (const mat of MATERIALS) {
      const g = textureGrid(mat, 16, 16, 4, { scale: 7, seed: 3 });
      expect(g).toHaveLength(256);
      for (const v of g) {
        expect(v).toBeGreaterThanOrEqual(1);
        expect(v).toBeLessThanOrEqual(4);
      }
    }
  });

  it("roughenGrid preserves Uint8Array type and supports amount=0", () => {
    const g = new Uint8Array(100);
    for (let y = 2; y < 8; y++) for (let x = 2; x < 8; x++) g[y * 10 + x] = 5;
    const same = roughenGrid(g, 10, 10, (v) => v > 0, 0);
    expect(same).toBeInstanceOf(Uint8Array);
    expect([...same]).toEqual([...g]);

    const rough = roughenGrid(g, 10, 10, (v) => v > 0, 2, 1, true);
    expect(rough).toBeInstanceOf(Uint8Array);
    expect(rough.some((v) => v > 0)).toBe(true);
  });
});

describe("font", () => {
  it("renders single-line, multi-line, unknown chars, and rejects bad scale", () => {
    expect(glyph3x5("a")).toEqual(glyph3x5("A"));
    expect(glyph3x5("§")).toBeNull();
    const m = textMask("HI\n1?", 1);
    expect(m.w).toBe(7);
    expect(m.h).toBe(11);
    expect(m.mask.some((v) => v === 1)).toBe(true);
    expect(() => textMask("A", 0)).toThrow();
    expect(() => textMask("A", -1)).toThrow();
  });
});

describe(".oxcel codec", () => {
  const sampleBrush = {
    id: "br_leaf",
    name: "Leaf Cluster",
    author: "oxel",
    version: "1.0.0",
    shape: "custom" as const,
    tip: { width: 3, height: 3, bitmap: [0, 1, 0, 1, 1, 1, 0, 1, 0] },
    size: 3,
    spacing: 1,
    scatter: 2,
    jitter: 0.25,
    ditherPattern: "bayer2" as const,
    shadeMode: "ramp-up" as const,
    symmetry: "x" as const,
    tags: ["foliage"],
  };

  it("round-trips brush, brush-pack, plugin, preset, and raw JSON", () => {
    const brushDoc = createBrushOxcel(sampleBrush);
    const bytes = encodeOxcel(brushDoc);
    const str = encodeOxcelString(brushDoc);
    expect(str.startsWith(`${OXCEL_MAGIC}\n`)).toBe(true);
    expect(decodeOxcel(bytes)).toEqual(brushDoc);
    expect(decodeOxcel(JSON.stringify(brushDoc))).toEqual(brushDoc);

    const pack = createBrushPackOxcel({ name: "Starter Pack" }, [sampleBrush]);
    expect(decodeOxcel(encodeOxcel(pack)).brushes).toHaveLength(1);

    const plugin = createPluginOxcel({ id: "plg_1", name: "Rim", author: "oxel", version: "1.0.0", description: "Rim light" });
    expect(decodeOxcel(encodeOxcel(plugin)).plugin?.id).toBe("plg_1");

    const preset = createPresetOxcel({ name: "GameBoy" }, { palette: ["#0f380f", "#306230"] });
    expect(decodeOxcel(encodeOxcel(preset)).kind).toBe("preset");
  });

  it("rasterizes circle/square/diamond/custom tips and rejects invalid input", () => {
    expect(rasterizeBrushTip({ shape: "square", size: 3 }).mask.every((v) => v === 1)).toBe(true);
    expect(rasterizeBrushTip({ shape: "circle", size: 3 }).mask[4]).toBe(1);
    expect(rasterizeBrushTip({ shape: "diamond", size: 3 }).mask[0]).toBe(0);
    expect(rasterizeBrushTip(sampleBrush).mask).toEqual(Uint8Array.from(sampleBrush.tip.bitmap));

    expect(() => decodeOxcel("not oxcel")).toThrow(OxcelError);
    expect(() => decodeOxcel('OXCEL1\n{"kind":"brush","name":"x"}')).toThrow(OxcelError);
    expect(() => decodeOxcel('OXCEL1\n{"kind":"brush","name":"x","brush":{"id":"b","name":"b","shape":"custom","size":64}}')).toThrow(OxcelError);
  });
});

describe("selection & layer merge helpers", () => {
  it("supports rect, ellipse, polygon, magic wand, combine, invert, extract, and move", () => {
    const r = rectSelection(8, 8, { x: 1, y: 1, w: 3, h: 3 });
    const e = ellipseSelection(8, 8, { x: 4, y: 4, w: 3, h: 3 });
    const union = combineSelection(r, e, "add");
    expect(selectionBounds(union, 8, 8)).toEqual({ x: 1, y: 1, w: 6, h: 6 });
    expect(selectionBounds(combineSelection(r, union, "intersect"), 8, 8)).toEqual({ x: 1, y: 1, w: 3, h: 3 });
    expect(selectionBounds(combineSelection(union, r, "subtract"), 8, 8)).toEqual({ x: 4, y: 4, w: 3, h: 3 });
    expect(invertSelection(r)[0]).toBe(1);

    const poly = polygonSelection(8, 8, [[1, 1], [6, 1], [3, 6]]);
    expect(poly[2 * 8 + 3]).toBe(1);

    const vals = new Uint8Array(16).fill(9);
    vals[0] = 2; vals[1] = 3;
    const wand = magicWandSelection(vals, 4, 4, 0, 0, { tolerance: 1 });
    expect(wand[0]).toBe(1);
    expect(wand[1]).toBe(1);
    expect(wand[4]).toBe(0);

    const g = new Uint8Array(64);
    g[1 * 8 + 1] = 7;
    const ext = extractSelectedPixels(g, 8, 8, r)!;
    expect(ext.region).toEqual({ x: 1, y: 1, w: 3, h: 3 });
    expect(ext.pixels[0]).toBe(7);

    const moved = moveSelection(g, 8, 8, r, 2, 1);
    expect(moved.grid[1 * 8 + 1]).toBe(0);
    expect(moved.grid[2 * 8 + 3]).toBe(7);
    expect(moved.mask[2 * 8 + 3]).toBe(1);
  });

  it("merges layers cleanly and undoes in one batch", () => {
    const doc = makeDoc(8, 8);
    const a = addLayer(doc, "a");
    const b = addLayer(doc, "b");
    plot(doc, a.id, rect({ x: 0, y: 0, w: 4, h: 4 }, true), 3);
    plot(doc, b.id, rect({ x: 2, y: 2, w: 4, h: 4 }, true), 9);

    const merged = mergeLayersGrid(doc.sprite!, [a.id, b.id], "f0");
    expect(merged[0]).toBe(3);
    expect(merged[3 * 8 + 3]).toBe(9);

    const before = spriteFingerprint(doc.sprite);
    const cmds = mergeLayersCommands(doc.sprite!, [a.id, b.id], { targetLayerId: a.id, targetName: "merged" });
    const { inverse } = applyCommand(doc, { t: "batch", label: "merge", cmds });
    expect(doc.sprite!.layers).toHaveLength(1);
    expect(doc.sprite!.layers[0]!.name).toBe("merged");
    applyCommand(doc, inverse);
    expect(spriteFingerprint(doc.sprite)).toBe(before);
  });

  it("normalSheet and packSheet trim produce valid sheets", () => {
    const doc = makeDoc(8, 8);
    const l = addLayer(doc, "body");
    plot(doc, l.id, rect({ x: 2, y: 2, w: 4, h: 4 }, true), 5);
    const trimmed = packSheet(doc.sprite!, { trim: true, scale: 2 });
    expect(trimmed.frames[0]!.trimmed).toBe(true);
    expect(trimmed.frames[0]!.rect).toEqual({ x: 0, y: 0, w: 8, h: 8 });
    expect(trimmed.frames[0]!.spriteSourceSize).toEqual({ x: 4, y: 4, w: 8, h: 8 });

    const norm = normalSheet(doc.sprite!);
    expect(norm.image.width).toBe(8);
    // Center normal pixel has positive Z (>128 in blue channel)
    expect(norm.image.data[(4 * 8 + 4) * 4 + 2]).toBeGreaterThan(128);
  });
});
