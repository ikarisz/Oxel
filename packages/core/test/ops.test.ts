import { describe, expect, it } from "vitest";
import {
  applyCommand,
  asepriteJson,
  bakeRigFrame,
  cleanupGrid,
  composite,
  contactSheet,
  ditherFill,
  ditherThreshold,
  encodeGif,
  extractPalette,
  flipGrid,
  fxFrame,
  godotSpriteFrames,
  heightFromSilhouette,
  hueShiftRamp,
  labDist2,
  lightImage,
  lightness,
  motionReport,
  normalMap,
  oklabToRgb,
  outlineMask,
  packSheet,
  PaletteMatcher,
  phaserFiles,
  pixelize,
  range,
  rect,
  recolorGrid,
  removeBackground,
  rgbToOklab,
  rotateGrid,
  scale2x,
  scaleGrid,
  shadeGrid,
  shiftGrid,
  overlayGrid,
  solidMask,
  suggestRamps,
  unitySlices,
  worldPose,
  ellipse,
  type Image,
  type Ramp,
} from "../src/index";
import { addLayer, makeDoc, PALETTE, plot } from "./helpers";

const grid = (rows: string[]) => {
  const w = rows[0]!.length;
  const g = new Uint8Array(w * rows.length);
  rows.forEach((r, y) => [...r].forEach((c, x) => (g[y * w + x] = c === "." ? 0 : parseInt(c, 36))));
  return { g, w, h: rows.length };
};
const show = (g: ArrayLike<number>, w: number) => {
  const rows: string[] = [];
  for (let i = 0; i < g.length; i += w) rows.push([...Array.from(g).slice(i, i + w)].map((v) => (v ? v.toString(36) : ".")).join(""));
  return rows;
};

describe("color", () => {
  it("OKLab round trips sRGB", () => {
    for (const c of [[0, 0, 0], [255, 255, 255], [200, 30, 90], [12, 180, 240]] as [number, number, number][]) {
      const back = oklabToRgb(rgbToOklab(...c));
      back.forEach((v, i) => expect(Math.abs(v - c[i]!)).toBeLessThanOrEqual(1));
    }
    expect(labDist2(rgbToOklab(0, 0, 0), rgbToOklab(255, 255, 255))).toBeGreaterThan(0.9);
  });
  it("matcher finds nearest palette color and pairs", () => {
    const m = new PaletteMatcher(PALETTE);
    expect(m.nearest(255, 0, 77)).toBe(9); // #ff004d
    expect(m.nearest(255, 0, 77)).toBe(9); // cached
    const [a, b, t] = m.nearestPair(250, 10, 80);
    expect(a).toBe(9);
    expect(b).not.toBe(9);
    expect(t).toBeGreaterThanOrEqual(0);
    expect(t).toBeLessThan(0.5);
  });
  it("extracts a palette sorted dark → light", () => {
    const img: Image = { width: 4, height: 1, data: new Uint8ClampedArray([255, 0, 0, 255, 250, 5, 5, 255, 0, 0, 255, 255, 0, 0, 0, 0]) };
    const pal = extractPalette(img, 2);
    expect(pal).toHaveLength(2);
    expect(lightness(pal[0]!)).toBeLessThanOrEqual(lightness(pal[1]!));
    expect(extractPalette({ width: 1, height: 1, data: new Uint8ClampedArray(4) }, 3)).toEqual([]);
  });
  it("hue-shifted ramps get lighter and ramps group by hue", () => {
    const ramp = hueShiftRamp(0x3a8c3fff, 5);
    expect(ramp).toHaveLength(5);
    for (let i = 1; i < 5; i++) expect(lightness(ramp[i]!)).toBeGreaterThan(lightness(ramp[i - 1]!));
    const groups = suggestRamps([0, ...ramp, 0x808080ff, 0x202020ff]);
    expect(groups.find((g) => g.name === "neutral")?.indices).toEqual([7, 6]);
  });
});

describe("grid ops", () => {
  const blob = grid(["......", ".1111.", ".1111.", ".1111.", "......"]);
  it("outline outside / inside / corners", () => {
    const s = solidMask(blob.g);
    expect(show(outlineMask(s, blob.w, blob.h, "outside", false), blob.w)).toEqual([".1111.", "1....1", "1....1", "1....1", ".1111."]);
    expect(show(outlineMask(s, blob.w, blob.h, "outside", true), blob.w)[0]).toBe("111111");
    expect(show(outlineMask(s, blob.w, blob.h, "inside", false), blob.w)[2]).toBe(".1..1.");
  });
  it("shades away from the light along ramps", () => {
    const ramps: Ramp[] = [{ id: "r", name: "g", indices: [2, 3, 4] }];
    const b = grid(["........", ".333333.", ".333333.", ".333333.", ".333333.", "........"]);
    const out = shadeGrid(b.g, b.w, b.h, ramps, { light: [-1, -1], levels: 1, style: "cel", band: 1 });
    const rows = show(out, b.w);
    expect(rows[4]![6]).toBe("2"); // bottom-right in shadow
    expect(rows[1]![1]).toBe("4"); // top-left highlight
    const dither = shadeGrid(b.g, b.w, b.h, ramps, { light: [-1, -1], levels: 2, style: "dither", band: 1, rim: true, ao: true, height: new Uint8Array(48).fill(128) });
    expect(dither.some((v) => v === 2)).toBe(true);
    const soft = shadeGrid(b.g, b.w, b.h, ramps, { light: [1, 0], levels: 1, style: "soft", highlight: false });
    expect(soft.every((v) => v !== 4)).toBe(true);
  });
  it("dither patterns and fills", () => {
    expect(ditherThreshold("checker", 0, 0)).toBe(0.25);
    for (const p of ["bayer2", "bayer4", "lines-h", "lines-v"] as const) expect(ditherThreshold(p, 1, 1)).toBeLessThan(1);
    const mask = new Uint8Array(4).fill(1);
    expect([...ditherFill(mask, 2, 2, 1, 2, "checker", 0.5, new Uint8Array(1))]).toEqual([2, 1, 1, 2]);
    expect([...ditherFill(mask, 2, 2, 1, 2, "checker", () => 1, new Uint8Array(1))]).toEqual([2, 2, 2, 2]);
  });
  it("cleanup removes orphans and L doubles", () => {
    const o = grid(["333", "353", "333"]);
    const r = cleanupGrid(o.g, 3, 3, ["orphans"]);
    expect(r.grid[4]).toBe(3);
    expect(r.fixed).toEqual([{ rule: "orphans", at: [1, 1] }]);
    // with a palette, a dark pupil in a light face is a feature and stays; a near-shade speck is noise and goes
    const pal = [0, 0x000000ff, 0xf3d67cff, 0xe2c271ff];
    const eye = grid(["222", "212", "222"]);
    const ek = cleanupGrid(eye.g, 3, 3, ["orphans"], { palette: pal });
    expect(ek.grid[4]).toBe(1);
    expect(ek.kept).toEqual([[1, 1]]);
    expect(cleanupGrid(grid(["222", "232", "222"]).g, 3, 3, ["orphans"], { palette: pal }).grid[4]).toBe(2);
    const sparkle = grid([".....", ".....", "..5..", ".....", "....."]);
    expect(cleanupGrid(sparkle.g, 5, 5, ["orphans"]).fixed).toEqual([]);
    const l = grid(["1...", "11..", ".11.", "..1."]);
    const d = cleanupGrid(l.g, 4, 4, ["doubles"]);
    expect(d.fixed.length).toBeGreaterThan(0);
    expect(show(d.grid, 4)).toEqual(["1...", ".1..", "..1.", "..1."]);
  });
  it("recolor, flip, shift, scale, overlay", () => {
    const g = grid(["12", "34"]);
    expect([...recolorGrid(g.g, new Map([[1, 9]]))]).toEqual([9, 2, 3, 4]);
    expect([...flipGrid(g.g, 2, 2, "x")]).toEqual([2, 1, 4, 3]);
    expect([...flipGrid(g.g, 2, 2, "y")]).toEqual([3, 4, 1, 2]);
    expect([...shiftGrid(g.g, 2, 2, 1, 0)]).toEqual([0, 1, 0, 3]);
    expect([...scaleGrid(g.g, 2, 2, 4, 2)]).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
    expect([...overlayGrid(g.g, new Uint8Array([0, 7, 0, 0]))]).toEqual([1, 7, 3, 4]);
  });
  it("scale2x keeps diagonals sharp and rotation by 90° is exact", () => {
    const dot = grid(["...", ".1.", "..."]);
    expect(scale2x(dot.g, 3, 3).filter((v) => v).length).toBe(4);
    const diag = grid(["1...", ".1..", "..1.", "...1"]);
    const up = scale2x(diag.g, 4, 4);
    expect(up.filter((v) => v).length).toBeGreaterThan(8);
    const g = grid(["1.....", "1.....", "111...", "......", "......", "......"]);
    const r = rotateGrid(g.g, 6, 6, 90, 3, 3);
        expect(r.filter((v) => v).length).toBe(5);
    expect([...rotateGrid(g.g, 6, 6, 360)]).toEqual([...g.g]);
    const r45 = rotateGrid(new Uint8Array(64).fill(2), 8, 8, 45);
    expect(r45[4 * 8 + 4]).toBe(2);
    expect(r45[0]).toBe(0);
  });
});

describe("pixelize", () => {
  // 8x8 image: left half red, right half blue, with a 1px black vertical line at x=3.
  const img: Image = { width: 8, height: 8, data: new Uint8ClampedArray(256) };
  for (let i = 0; i < 64; i++) {
    const x = i % 8;
    const c = x === 3 ? [0, 0, 0] : x < 4 ? [255, 0, 77] : [41, 173, 255];
    img.data.set([...c, 255], i * 4);
  }
  it("majority / nearest / edge-aware", () => {
    const base = { width: 2, height: 2, fit: "stretch" as const, dither: "none" as const };
    expect([...pixelize(img, PALETTE, { ...base, method: "majority" })]).toEqual([9, 13, 9, 13]);
    expect([...pixelize(img, PALETTE, { ...base, method: "nearest" })]).toEqual([13, 13, 13, 13].map((v, i) => (i % 2 ? 13 : pixelize(img, PALETTE, { ...base, method: "nearest" })[0]!)));
    const edge = pixelize(img, PALETTE, { width: 4, height: 1, fit: "stretch", method: "edge-aware", dither: "none" });
    expect(edge[1]).toBe(1); // thin black line survives
  });
  it("contain fit leaves margins transparent, dither and background removal work", () => {
    const wide: Image = { width: 8, height: 4, data: img.data.slice(0, 128) };
    const out = pixelize(wide, PALETTE, { width: 4, height: 4, fit: "contain", method: "majority", dither: "bayer2" });
    expect(out[0]).toBe(0);
    expect(out[4]).not.toBe(0);
    const bg: Image = { width: 3, height: 3, data: new Uint8ClampedArray(36).fill(255) };
    bg.data.set([255, 0, 0, 255], 16);
    const cleaned = removeBackground(bg);
    expect(cleaned.data[3]).toBe(0);
    expect(cleaned.data[19]).toBe(255);
  });
});

describe("lighting & fx", () => {
  const solid = new Uint8Array(81);
  for (let y = 1; y < 8; y++) for (let x = 1; x < 8; x++) solid[y * 9 + x] = 1;
  it("height peaks in the middle; normals face outward", () => {
    const h = heightFromSilhouette(solid, 9, 9);
    expect(h[4 * 9 + 4]).toBe(255);
    expect(h[1 * 9 + 1]!).toBeLessThan(h[4 * 9 + 4]!);
    expect(h[0]).toBe(0);
    const n = normalMap(h, solid, 9, 9);
    expect(n[0]).toBe(0);
    expect((n[4 * 9 + 1]! >>> 24) & 255).toBeLessThan(128); // left edge points left
    expect((n[1 * 9 + 4]! >>> 16) & 255).toBeGreaterThan(128); // top edge points up (green)
    const diffuse: Image = { width: 9, height: 9, data: new Uint8ClampedArray(324).fill(200) };
    const lit = lightImage(diffuse, n, [{ pos: [0, 4.5, 4], color: [255, 255, 255], radius: 30 }]);
    expect(lit.data[(4 * 9 + 1) * 4]!).toBeGreaterThan(lit.data[(4 * 9 + 7) * 4]!);
  });
  it.each(["burst", "slash", "smoke", "spark", "glow", "magic-circle", "bolt"] as const)("fx %s draws within range", (kind) => {
    let any = 0;
    for (let f = 0; f < 6; f++) {
      const g = fxFrame(kind, 24, 24, f, 6, 4, 3);
      expect(Math.max(...g)).toBeLessThanOrEqual(4);
      any += g.filter((v) => v).length;
    }
    expect(any).toBeGreaterThan(0);
  });
});

describe("rig", () => {
  it("parent rotation carries children; bake moves pixels", () => {
    const doc = makeDoc(16, 16);
    const body = addLayer(doc, "body");
    const arm = addLayer(doc, "arm");
    plot(doc, body.id, rect({ x: 6, y: 4, w: 4, h: 8 }, true), 5);
    plot(doc, arm.id, rect({ x: 10, y: 5, w: 1, h: 5 }, true), 9);
    applyCommand(doc, { t: "frame.add", frame: { id: "f1", durationMs: 100 }, index: 1 });
    const rig = {
      parts: [
        { id: "body", name: "body", layerId: body.id, pivot: [8, 12] as [number, number] },
        { id: "arm", name: "arm", layerId: arm.id, pivot: [10, 5] as [number, number], parentId: "body" },
      ],
      poses: { f1: { body: { dx: 0, dy: -1, rot: 0 }, arm: { dx: 0, dy: 0, rot: 90 } } },
    };
    expect(worldPose(rig, "f1", "arm")).toMatchObject({ dx: 0, dy: -1, rot: 90 });
    expect(() => worldPose(rig, "f1", "nope")).toThrow();
    const baked = bakeRigFrame(doc.sprite!, rig, "f0", "f1");
    const armGrid = baked.find((b) => b.partId === "arm")!.grid;
    // Arm pointing down from (10,5) rotated 90° clockwise now points left from the pivot (moved up 1).
    expect(armGrid.filter((v) => v).length).toBeGreaterThanOrEqual(4);
    const ys = [...armGrid.keys()].filter((i) => armGrid[i]).map((i) => Math.floor(i / 16));
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThanOrEqual(1);
    const flip = bakeRigFrame(doc.sprite!, { ...rig, poses: { f1: { body: { dx: 0, dy: 0, rot: 0, flipX: true } } } }, "f0", "f1");
    expect(flip[0]!.grid.filter((v) => v).length).toBe(32);
  });
});

describe("sheets, motion and exports", () => {
  function anim() {
    const doc = makeDoc(8, 8);
    const l = addLayer(doc, "a");
    for (let f = 1; f < 4; f++) applyCommand(doc, { t: "frame.add", frame: { id: `f${f}`, durationMs: 80 + f * 10 }, index: f });
    for (let f = 0; f < 4; f++) plot(doc, l.id, ellipse({ x: f, y: 2, w: 4, h: 4 }, true), 12, `f${f}`);
    plot(doc, l.id, rect({ x: 0, y: 0, w: 8, h: 8 }, true), 9, "f3");
    applyCommand(doc, { t: "tag.set", tag: { id: "t", name: "run", from: 0, to: 3, direction: "pingpong" } });
    return doc;
  }
  it("packs sheets and contact sheets", () => {
    const s = anim().sprite!;
    const sheet = packSheet(s, { columns: 2, scale: 2, padding: 1 });
    expect(sheet.image.width).toBe(33);
    expect(sheet.frames[3]!.rect).toEqual({ x: 17, y: 17, w: 16, h: 16 });
    expect(() => packSheet(s, { frames: [9] })).toThrow();
    const cs = contactSheet(s, [0, 1, 2, 3], { onion: true, guides: ["baseline", "center", "bbox"] });
    expect(cs.width).toBeGreaterThan(cs.height);
    expect(() => contactSheet(s, [7])).toThrow();
  });
  it("motion report warns about volume and jitter", () => {
    const r = motionReport(anim().sprite!, [0, 1, 2, 3]);
    expect(r.frames[1]!.dx).toBeCloseTo(1, 0);
    expect(r.warnings.some((w) => w.includes("area"))).toBe(true);
    expect(() => motionReport(anim().sprite!, [9])).toThrow();
  });
  it("engine formats", () => {
    const s = anim().sprite!;
    const sheet = packSheet(s);
    const hash = asepriteJson(s, sheet, "hero.png");
    expect(Object.keys(hash.frames)).toHaveLength(4);
    expect(hash.meta.frameTags[0]).toMatchObject({ name: "run", direction: "pingpong" });
    expect(Array.isArray(asepriteJson(s, sheet, "hero.png", "array").frames)).toBe(true);
    const tres = godotSpriteFrames(s, sheet, "res://hero.png");
    expect(tres).toContain('[gd_resource type="SpriteFrames"');
    expect(tres.match(/AtlasTexture/g)).toHaveLength(4);
    expect(tres).toContain('&"run"');
    const ph = phaserFiles(s, sheet, "hero.png", "hero");
    expect(ph.anims.anims[0]!.frames).toHaveLength(6);
    expect(unitySlices(s, sheet, "hero.png").sprites[0]!.rect.y).toBe(8);
    expect(range(1, 3, "reverse")).toEqual([3, 2, 1]);
    const noTags = makeDoc(4, 4).sprite!;
    expect(godotSpriteFrames(noTags, packSheet(noTags), "x.png")).toContain('&"default"');
    expect(phaserFiles(noTags, packSheet(noTags), "x.png", "x").anims.anims[0]!.key).toBe("x_default");
  });
});

/** Minimal GIF decoder (first frame + frame count) to verify the encoder. */
function decodeGif(b: Uint8Array) {
  const w = b[6]! | (b[7]! << 8), h = b[8]! | (b[9]! << 8);
  const gct = 3 * (1 << ((b[10]! & 7) + 1));
  const pal = b.subarray(13, 13 + gct);
  let p = 13 + gct;
  const frames: Uint8Array[] = [];
  while (b[p] !== 0x3b) {
    if (b[p] === 0x21) {
      p += 2;
      while (b[p]) p += b[p]! + 1;
      p++;
    } else if (b[p] === 0x2c) {
      p += 10;
      const minBits = b[p++]!;
      const data: number[] = [];
      while (b[p]) { data.push(...b.subarray(p + 1, p + 1 + b[p]!)); p += b[p]! + 1; }
      p++;
      frames.push(unlzw(data, minBits, w * h));
    } else throw new Error(`bad block ${b[p]}`);
  }
  return { w, h, pal, frames };
}
function unlzw(data: number[], minBits: number, n: number) {
  const clear = 1 << minBits, eoi = clear + 1;
  let size = minBits + 1, dict: number[][] = [], prev: number[] | null = null;
  const reset = () => { dict = Array.from({ length: eoi + 1 }, (_, i) => [i]); size = minBits + 1; prev = null; };
  reset();
  const out: number[] = [];
  let bit = 0;
  while (out.length < n) {
    let code = 0;
    for (let i = 0; i < size; i++, bit++) code |= ((data[bit >> 3]! >> (bit & 7)) & 1) << i;
    if (code === clear) { reset(); continue; }
    if (code === eoi) break;
    const entry: number[] = code < dict.length ? dict[code]! : [...prev!, prev![0]!];
    out.push(...entry);
    if (prev) dict.push([...prev, entry[0]!]);
    prev = entry;
    if (dict.length === 1 << size && size < 12) size++;
  }
  return Uint8Array.from(out.slice(0, n));
}

describe("gif", () => {
  it("encodes frames that decode back to the same pixels", () => {
    const doc = makeDoc(20, 20);
    const l = addLayer(doc, "a");
    applyCommand(doc, { t: "frame.add", frame: { id: "f1", durationMs: 100 }, index: 1 });
    for (let i = 0; i < 20; i++) plot(doc, l.id, rect({ x: 0, y: i, w: 20, h: 1 }, true), (i % 16) + 1);
    plot(doc, l.id, ellipse({ x: 2, y: 2, w: 10, h: 10 }, true), 8, "f1");
    const s = doc.sprite!;
    const img0 = composite(s, "f0");
    const gif = encodeGif([{ image: img0, delayMs: 100 }, { image: composite(s, "f1"), delayMs: 120 }], { scale: 2 });
    const d = decodeGif(gif);
    expect([d.w, d.h, d.frames.length]).toEqual([40, 40, 2]);
    for (const [x, y] of [[0, 0], [10, 7], [19, 19]] as const) {
      const idx = d.frames[0]![(y * 2) * 40 + x * 2]!;
      expect([d.pal[idx * 3], d.pal[idx * 3 + 1], d.pal[idx * 3 + 2]]).toEqual([...img0.data.subarray((y * 20 + x) * 4, (y * 20 + x) * 4 + 3)]);
    }
    expect(d.frames[1]![0]).toBe(0); // transparent
    expect(() => encodeGif([])).toThrow();
  });
  it("reduces >255 colors", () => {
    const data = new Uint8ClampedArray(32 * 32 * 4);
    for (let i = 0; i < 1024; i++) data.set([i & 255, (i >> 2) & 255, (i * 7) & 255, 255], i * 4);
    const gif = encodeGif([{ image: { width: 32, height: 32, data }, delayMs: 50 }], { loop: false });
    expect(decodeGif(gif).frames[0]!.length).toBe(1024);
  });
});
