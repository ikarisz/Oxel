import { describe, expect, it } from "vitest";
import {
  CharGridError,
  decodeCharGrid,
  decodeMask,
  decodePixels,
  decodePxl,
  encodeCharGrid,
  encodeMask,
  encodePixels,
  encodePxl,
  fromBase64,
  newId,
  parseHex,
  rgba,
  spriteFingerprint,
  toBase64,
  toHex,
  unpack,
} from "../src/index";
import { addLayer, makeDoc, plot, rng } from "./helpers";

describe("base64", () => {
  it("matches Node's Buffer for all tail lengths", () => {
    const r = rng(42);
    for (let n = 0; n < 40; n++) {
      const bytes = new Uint8Array(n).map(() => r.int(0, 255));
      const b64 = toBase64(bytes);
      expect(b64).toBe(Buffer.from(bytes).toString("base64"));
      expect([...fromBase64(b64)]).toEqual([...bytes]);
    }
  });
});

describe("pixel patches", () => {
  it("round trips indexed and rgba", () => {
    const idx = new Uint8Array([0, 1, 2, 255, 7]);
    expect([...decodePixels(encodePixels(idx), "indexed", 5)]).toEqual([...idx]);
    const px = new Uint32Array([0, 0xff0000ff, 0x12345678, 0xffffffff]);
    expect([...decodePixels(encodePixels(px), "rgba", 4)]).toEqual([...px]);
  });
  it("rejects size mismatches", () => {
    expect(() => decodePixels(encodePixels(new Uint8Array(4)), "indexed", 5)).toThrow(/mismatch/);
    expect(() => decodePixels(encodePixels(new Uint32Array(4)), "rgba", 5)).toThrow(/mismatch/);
  });
  it("round trips masks", () => {
    const m = [1, 0, 0, 1, 1, 1, 0, 1, 0, 1, 1];
    expect([...decodeMask(encodeMask(m), m.length)]).toEqual(m);
  });
});

describe("colors", () => {
  it("parses and formats hex", () => {
    expect(parseHex("#f00")).toBe(0xff0000ff);
    expect(parseHex("12345678")).toBe(0x12345678);
    expect(toHex(0xff0000ff)).toBe("#ff0000");
    expect(toHex(0x12345678)).toBe("#12345678");
    expect(unpack(rgba(1, 2, 3, 4))).toEqual([1, 2, 3, 4]);
    expect(() => parseHex("#12")).toThrow();
  });
  it("makes prefixed ids", () => {
    expect(newId("lyr")).toMatch(/^lyr_[0-9a-zA-Z]{10}$/);
  });
});

describe("char-grid", () => {
  it("decodes with transparent, skip and legend chars", () => {
    const g = decodeCharGrid({ legend: { o: 1, s: 5, x: null }, rows: ["o.s", "_xo"] }, "indexed", 17);
    expect(g).toMatchObject({ w: 3, h: 2 });
    expect([...g.values]).toEqual([1, 0, 5, 0, 0, 1]);
    expect([...g.mask]).toEqual([1, 1, 1, 0, 1, 1]);
  });
  it("decodes rgba legends", () => {
    const g = decodeCharGrid({ legend: { r: "#ff0000" }, rows: ["r."] }, "rgba", 0);
    expect([...g.values]).toEqual([0xff0000ff, 0]);
  });
  const errors: [string, Parameters<typeof decodeCharGrid>[0], RegExp][] = [
    ["empty", { legend: {}, rows: [] }, /empty/],
    ["ragged", { legend: { a: 1 }, rows: ["aa", "a"] }, /row 1/],
    ["unknown char", { legend: {}, rows: ["z"] }, /not in the legend/],
    ["index out of palette", { legend: { a: 99 }, rows: ["a"] }, /palette index/],
    ["reserved _", { legend: { _: 1 }, rows: ["_"] }, /reserved/],
    ["multi-char key", { legend: { ab: 1 }, rows: ["a"] }, /one character/],
    ["too big", { legend: { a: 1 }, rows: Array(65).fill("a") }, /max 64/],
  ];
  for (const [name, grid, re] of errors) {
    it(`error: ${name}`, () => {
      expect(() => decodeCharGrid(grid, "indexed", 17)).toThrow(CharGridError);
      expect(() => decodeCharGrid(grid, "indexed", 17)).toThrow(re);
    });
  }
  it("rgba legend errors", () => {
    expect(() => decodeCharGrid({ legend: { a: 1 }, rows: ["a"] }, "rgba", 0)).toThrow(/rgba/);
    expect(() => decodeCharGrid({ legend: { a: "#zz" }, rows: ["a"] }, "rgba", 0)).toThrow(/invalid color/);
  });
  it("encode → decode round trips", () => {
    const values = new Uint8Array([0, 3, 3, 0, 9, 3, 16, 0, 0]);
    const grid = encodeCharGrid(values, 3, 3, "indexed");
    expect(grid.rows).toEqual([".aa", ".ba", "c.."]);
    expect([...decodeCharGrid(grid, "indexed", 17).values]).toEqual([...values]);
    const rgbaGrid = encodeCharGrid(new Uint32Array([0xff0000ff, 0]), 2, 1, "rgba");
    expect(rgbaGrid.legend).toEqual({ a: "#ff0000" });
  });
  it("encode fails on too many colors", () => {
    const values = new Uint8Array(100).map((_, i) => i + 1);
    expect(() => encodeCharGrid(values, 100, 1, "indexed")).toThrow(/more than/);
  });
});

describe(".pxl", () => {
  it("round trips a document", () => {
    const doc = makeDoc(70, 70); // spans multiple tiles
    const l = addLayer(doc, "a");
    plot(doc, l.id, [[0, 0], [69, 69], [64, 3]], 4);
    const back = decodePxl(encodePxl(doc));
    expect(back.id).toBe(doc.id);
    expect(spriteFingerprint(back.sprite)).toBe(spriteFingerprint(doc.sprite));
  });
  it("round trips an empty document", () => {
    expect(decodePxl(encodePxl({ id: "e", version: 3, sprite: null }))).toEqual({ id: "e", version: 3, sprite: null });
  });
});
