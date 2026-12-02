import { describe, expect, it } from "vitest";
import { deflateSync } from "zlib";
import {
  applyCommand,
  autoScale,
  colorStats,
  composite,
  crop,
  decodePng,
  diffImages,
  encodePng,
  findOrphans,
  rect,
  renderForAI,
  scaleNearest,
  silhouette,
  type Image,
} from "../src/index";
import { addLayer, makeDoc, plot } from "./helpers";

const px = (img: Image, x: number, y: number) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];

function twoLayerDoc(blend: "normal" | "multiply" | "screen" | "add" | "overlay", opacity = 1) {
  const doc = makeDoc(4, 4, "rgba");
  const bottom = addLayer(doc, "bottom");
  const top = addLayer(doc, "top", { blend, opacity });
  plot(doc, bottom.id, rect({ x: 0, y: 0, w: 4, h: 4 }, true), 0x804020ff);
  plot(doc, top.id, rect({ x: 0, y: 0, w: 2, h: 4 }, true), 0x40c0ffff);
  return doc;
}

describe("composite", () => {
  it("normal blend and opacity", () => {
    expect(px(composite(twoLayerDoc("normal").sprite!, "f0"), 0, 0)).toEqual([0x40, 0xc0, 0xff, 255]);
    expect(px(composite(twoLayerDoc("normal").sprite!, "f0"), 3, 0)).toEqual([0x80, 0x40, 0x20, 255]);
    const half = px(composite(twoLayerDoc("normal", 0.5).sprite!, "f0"), 0, 0);
    [0x60, 0x80, 0x90, 255].forEach((v, i) => expect(Math.abs(half[i]! - v)).toBeLessThanOrEqual(1));
  });
  it.each([
    ["multiply", [32, 48, 32]],
    ["screen", [160, 208, 255]],
    ["add", [192, 255, 255]],
    ["overlay", [64, 96, 64]],
  ] as const)("%s blend", (mode, rgb) => {
    const c = px(composite(twoLayerDoc(mode).sprite!, "f0"), 0, 0);
    c.slice(0, 3).forEach((v, i) => expect(Math.abs(v - rgb[i]!)).toBeLessThanOrEqual(1));
    expect(c[3]).toBe(255);
  });
  it("blend over transparent behaves like normal", () => {
    const doc = makeDoc(2, 1, "rgba");
    const l = addLayer(doc, "m", { blend: "multiply" });
    plot(doc, l.id, [[0, 0]], 0x40c0ffff);
    expect(px(composite(doc.sprite!, "f0"), 0, 0)).toEqual([0x40, 0xc0, 0xff, 255]);
  });
  it("indexed palette lookup and semi-transparent colors", () => {
    const doc = makeDoc(2, 1);
    const l = addLayer(doc, "a");
    applyCommand(doc, { t: "palette.set", colors: [0, 0xff000080] });
    plot(doc, l.id, [[0, 0]], 1);
    expect(px(composite(doc.sprite!, "f0"), 0, 0)).toEqual([255, 0, 0, 128]);
    expect(px(composite(doc.sprite!, "f0"), 1, 0)).toEqual([0, 0, 0, 0]);
  });
  it("clipToBelow masks by the base layer", () => {
    const doc = makeDoc(4, 1);
    const base = addLayer(doc, "base");
    const shade = addLayer(doc, "shade", { clipToBelow: true });
    plot(doc, base.id, [[0, 0], [1, 0]], 3);
    plot(doc, shade.id, [[1, 0], [2, 0]], 9);
    const img = composite(doc.sprite!, "f0");
    expect(px(img, 1, 0)[3]).toBe(255);
    expect(px(img, 2, 0)[3]).toBe(0); // clipped away
    const orphanClip = makeDoc(2, 1);
    const c = addLayer(orphanClip, "c", { clipToBelow: true });
    plot(orphanClip, c.id, [[0, 0]], 3);
    expect(px(composite(orphanClip.sprite!, "f0"), 0, 0)[3]).toBe(0);
  });
  it("groups, hidden, layer filter and non-exportable", () => {
    const doc = makeDoc(3, 1);
    const g = addLayer(doc, "g", { kind: "group", opacity: 0.5 });
    const inner = addLayer(doc, "inner", { parentId: g.id });
    const hidden = addLayer(doc, "hidden", { visible: false });
    const ref = addLayer(doc, "ref", { role: "reference", kind: "reference", exportable: false, opacity: 1 });
    plot(doc, inner.id, [[0, 0]], 8);
    plot(doc, hidden.id, [[1, 0]], 8);
    plot(doc, ref.id, [[2, 0]], 8);
    const s = doc.sprite!;
    expect(px(composite(s, "f0"), 0, 0)[3]).toBe(128);
    expect(px(composite(s, "f0"), 1, 0)[3]).toBe(0);
    expect(px(composite(s, "f0", { ignoreHidden: true }), 1, 0)[3]).toBe(255);
    expect(px(composite(s, "f0"), 2, 0)[3]).toBe(255);
    expect(px(composite(s, "f0", { includeNonExportable: false }), 2, 0)[3]).toBe(0);
    expect(px(composite(s, "f0", { layers: [ref.id] }), 0, 0)[3]).toBe(0);
    expect(px(composite(s, "f0", { layers: [g.id] }), 0, 0)[3]).toBe(128);
    expect(px(composite(s, "f0", { layers: [inner.id] }), 0, 0)[3]).toBe(128);
  });
  it("onion skin tints neighbor frames", () => {
    const doc = makeDoc(2, 1);
    const l = addLayer(doc, "a");
    applyCommand(doc, { t: "frame.add", frame: { id: "f1", durationMs: 100 }, index: 1 });
    plot(doc, l.id, [[0, 0]], 8, "f0");
    const img = composite(doc.sprite!, "f1", { onion: { prev: 1, next: 1 } });
    const [r, , , a] = px(img, 0, 0);
    expect(a).toBeGreaterThan(0);
    expect(r).toBe(255);
    expect(() => composite(doc.sprite!, "nope")).toThrow(/not found/);
  });
});

describe("png", () => {
  it("round trips RGBA", () => {
    const img = composite(twoLayerDoc("normal").sprite!, "f0");
    const back = decodePng(encodePng(img));
    expect(back.width).toBe(4);
    expect([...back.data]).toEqual([...img.data]);
  });

  function rawPng(w: number, h: number, colorType: number, rows: number[][], extra: [string, number[]][] = [], depth = 8) {
    const crcTable = Array.from({ length: 256 }, (_, n) => {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      return c >>> 0;
    });
    const crc = (b: Buffer) => {
      let c = 0xffffffff;
      for (const x of b) c = crcTable[(c ^ x) & 255]! ^ (c >>> 8);
      return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type: string, body: Buffer) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(body.length);
      const tb = Buffer.concat([Buffer.from(type), body]);
      const c = Buffer.alloc(4);
      c.writeUInt32BE(crc(tb));
      return Buffer.concat([len, tb, c]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = depth;
    ihdr[9] = colorType;
    return new Uint8Array(Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", ihdr),
      ...extra.map(([t, b]) => chunk(t, Buffer.from(b))),
      chunk("IDAT", deflateSync(Buffer.from(rows.flat()))),
      chunk("IEND", Buffer.alloc(0)),
    ]));
  }

  it("decodes filters Up/Average/Paeth and gray/rgb/palette types", () => {
    // RGB 2x3, rows using filters 0, 2 (Up), 3 (Average) — all producing the same pixels.
    const rgb = decodePng(rawPng(2, 3, 2, [
      [0, 10, 20, 30, 40, 50, 60],
      [2, 0, 0, 0, 0, 0, 0],
      [3, 5, 10, 15, (40 - ((10 + 40) >> 1)) & 255, (50 - ((20 + 50) >> 1)) & 255, (60 - ((30 + 60) >> 1)) & 255],
    ]));
    expect(px(rgb, 1, 2)).toEqual([40, 50, 60, 255]);
    expect(px(rgb, 0, 2)).toEqual([10, 20, 30, 255]);
    const paeth = decodePng(rawPng(2, 2, 0, [[0, 100, 120], [4, 0, 0]]));
    expect(px(paeth, 1, 1)).toEqual([120, 120, 120, 255]);
    const ga = decodePng(rawPng(1, 1, 4, [[0, 50, 128]]));
    expect(px(ga, 0, 0)).toEqual([50, 50, 50, 128]);
    const pal = decodePng(rawPng(2, 1, 3, [[0, 0, 1]], [["PLTE", [255, 0, 0, 0, 255, 0]], ["tRNS", [0]]]));
    expect(px(pal, 0, 0)).toEqual([255, 0, 0, 0]);
    expect(px(pal, 1, 0)).toEqual([0, 255, 0, 255]);
  });
  it("decodes low bit-depth palette and gray PNGs (common for pixel-art sprites)", () => {
    // 3x1 palette at 4 bits: indices 1,2,0 packed as 0x12 0x00
    const pal4 = decodePng(rawPng(3, 1, 3, [[0, 0x12, 0x00]], [["PLTE", [0, 0, 0, 255, 0, 0, 0, 0, 255]], ["tRNS", [0]]], 4));
    expect(px(pal4, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(px(pal4, 1, 0)).toEqual([0, 0, 255, 255]);
    expect(px(pal4, 2, 0)[3]).toBe(0);
    // 1-bit gray, filter Sub on the packed byte: 0b10100000 → white, black, white
    const g1 = decodePng(rawPng(3, 1, 0, [[0, 0b10100000]], [], 1));
    expect([px(g1, 0, 0)[0], px(g1, 1, 0)[0], px(g1, 2, 0)[0]]).toEqual([255, 0, 255]);
    // 16-bit RGB keeps the high byte
    const c16 = decodePng(rawPng(1, 1, 2, [[0, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc]], [], 16));
    expect(px(c16, 0, 0)).toEqual([0x12, 0x56, 0x9a, 255]);
  });
  it("rejects unsupported files", () => {
    expect(() => decodePng(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow(/not a PNG/);
  });
});

describe("overlay", () => {
  const img = composite(twoLayerDoc("normal").sprite!, "f0");
  it("scales, crops and picks auto scale", () => {
    const s = scaleNearest(img, 3);
    expect(s.width).toBe(12);
    expect(px(s, 5, 5)).toEqual(px(img, 1, 1));
    expect(() => scaleNearest(img, 0)).toThrow();
    expect(crop(img, 2, 2, 4, 4).width).toBe(4);
    expect(px(crop(img, 2, 2, 4, 4), 3, 3)).toEqual([0, 0, 0, 0]);
    expect(autoScale(32, 16)).toBe(24);
    expect(autoScale(2000, 10)).toBe(1);
  });
  it("adds margin for coordinate labels", () => {
    const out = renderForAI(img, { scale: 10, grid: true, coords: true });
    expect(out.width).toBeGreaterThan(40);
    expect(out.width).toBe(out.height);
    const plain = renderForAI(img, { scale: 2, checker: false });
    expect(plain.width).toBe(8);
    expect(px(plain, 7, 0)).toEqual([0x80, 0x40, 0x20, 255]);
  });
});

describe("analyze", () => {
  it("color stats and orphans", () => {
    const v = [0, 1, 1, 0, 2, 0, 0, 0, 0];
    expect(colorStats(v)).toEqual([{ value: 1, count: 2 }, { value: 2, count: 1 }]);
    expect(findOrphans(v, 3, 3)).toEqual([[1, 1]]);
    expect(findOrphans([5], 1, 1)).toEqual([[0, 0]]);
  });
  it("silhouette and diff", () => {
    const doc = makeDoc(6, 6);
    const l = addLayer(doc, "a");
    plot(doc, l.id, rect({ x: 1, y: 1, w: 2, h: 2 }, true), 3);
    plot(doc, l.id, [[5, 5]], 3);
    const a = composite(doc.sprite!, "f0");
    expect(silhouette(a)).toEqual({ bbox: { x: 1, y: 1, w: 5, h: 5 }, area: 5, fill: 0.2, islands: 2 });
    expect(silhouette(composite(makeDoc(2, 2).sprite!, "f0")).islands).toBe(0);
    plot(doc, l.id, [[0, 0]], 4);
    const b = composite(doc.sprite!, "f0");
    expect(diffImages(a, b)).toEqual({ changed: 1, bbox: { x: 0, y: 0, w: 1, h: 1 } });
    expect(diffImages(a, a).bbox).toBeNull();
    expect(() => diffImages(a, composite(makeDoc(2, 2).sprite!, "f0"))).toThrow();
  });
});
