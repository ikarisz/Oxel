/**
 * Golden images: each scene is rendered the way the AI sees it (renderForAI) and compared
 * pixel-for-pixel with test/golden/<name>.png.
 * Missing goldens are created. Set UPDATE_GOLDEN=1 to rewrite all of them.
 * On mismatch, <name>.actual.png is written next to the golden for inspection.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  applyCommand,
  composite,
  curve,
  decodeCharGrid,
  decodePng,
  ellipse,
  encodePng,
  floodMask,
  line,
  pixelPerfect,
  polygon,
  readRegion,
  rect,
  regionPatch,
  renderForAI,
  resolveCel,
  spriteRegion,
  celKey,
  crop,
  type Document,
  type Image,
} from "../src/index";
import { addLayer, makeDoc, plot } from "./helpers";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "golden");
mkdirSync(DIR, { recursive: true });

function check(name: string, img: Image) {
  const file = join(DIR, `${name}.png`);
  const png = encodePng(img);
  if (process.env.UPDATE_GOLDEN || !existsSync(file)) {
    writeFileSync(file, png);
    return;
  }
  const want = decodePng(new Uint8Array(readFileSync(file)));
  const same = want.width === img.width && want.height === img.height && want.data.every((v, i) => v === img.data[i]);
  if (!same) writeFileSync(join(DIR, `${name}.actual.png`), png);
  expect(same, `${name} differs from golden (see ${name}.actual.png)`).toBe(true);
}

const ai = (doc: Document, frame = "f0", scale = 8) =>
  renderForAI(composite(doc.sprite!, frame), { scale, grid: true, coords: true });

function blendScene(mode: "normal" | "multiply" | "screen" | "add" | "overlay") {
  const doc = makeDoc(16, 8);
  const base = addLayer(doc, "base");
  const top = addLayer(doc, "top", { blend: mode, opacity: 0.8 });
  for (let i = 0; i < 8; i++) plot(doc, base.id, rect({ x: i * 2, y: 0, w: 2, h: 8 }, true), i + 1);
  for (let i = 0; i < 4; i++) plot(doc, top.id, rect({ x: 0, y: i * 2, w: 16, h: 2 }, true), 9 + i * 2);
  return doc;
}

const SLIME = {
  legend: { o: 1, d: 4, g: 12, l: 11, w: 8, e: 2 },
  rows: [
    "................",
    "................",
    "................",
    "................",
    "......oooo......",
    "....oodggdoo....",
    "...odggggglgo...",
    "..odgggggggllo..",
    "..odgwogwogggo..",
    ".odggooggoogggo.",
    ".odgggggggggggo.",
    ".oddggggeegggdo.",
    ".odddggggggddddo".slice(0, 16),
    "..oddddddddddo..",
    "...oooooooooo...",
    "................",
  ],
};

const scenes: Record<string, () => Image> = {
  "01-lines": () => {
    const doc = makeDoc(16, 16);
    const l = addLayer(doc, "a");
    plot(doc, l.id, line(0, 0, 15, 5), 9);
    plot(doc, l.id, line(0, 15, 15, 8), 12);
    plot(doc, l.id, line(3, 2, 3, 13), 8);
    return ai(doc);
  },
  "02-pixel-perfect-curve": () => {
    const doc = makeDoc(16, 16);
    const l = addLayer(doc, "a");
    plot(doc, l.id, curve([[1, 14], [3, 1], [14, 2]]), 1);
    plot(doc, l.id, pixelPerfect(line(1, 1, 14, 14)), 8);
    return ai(doc);
  },
  "03-ellipses": () => {
    const doc = makeDoc(24, 16);
    const l = addLayer(doc, "a");
    plot(doc, l.id, ellipse({ x: 0, y: 0, w: 12, h: 12 }, true), 12);
    plot(doc, l.id, ellipse({ x: 0, y: 0, w: 12, h: 12 }, false), 1);
    plot(doc, l.id, ellipse({ x: 13, y: 2, w: 11, h: 7 }, false), 9);
    return ai(doc);
  },
  "04-polygon": () => {
    const doc = makeDoc(16, 16);
    const l = addLayer(doc, "a");
    plot(doc, l.id, polygon([[8, 0], [15, 6], [12, 15], [3, 15], [0, 6]]), 10);
    return ai(doc);
  },
  "05-flood-fill": () => {
    const doc = makeDoc(16, 16);
    const l = addLayer(doc, "a");
    plot(doc, l.id, ellipse({ x: 1, y: 1, w: 14, h: 14 }, false), 1);
    const s = doc.sprite!;
    const values = readRegion(s, resolveCel(s, celKey(l.id, "f0")), spriteRegion(s));
    const mask = floodMask(values, 16, 16, 8, 8);
    const fill = new Uint8Array(256).fill(15);
    applyCommand(doc, regionPatch(l.id, "f0", spriteRegion(s), fill, mask));
    return ai(doc);
  },
  "06-blend-normal": () => ai(blendScene("normal")),
  "07-blend-multiply": () => ai(blendScene("multiply")),
  "08-blend-screen": () => ai(blendScene("screen")),
  "09-blend-add": () => ai(blendScene("add")),
  "10-blend-overlay": () => ai(blendScene("overlay")),
  "11-clip-shading": () => {
    const doc = makeDoc(16, 16);
    const base = addLayer(doc, "base");
    const shade = addLayer(doc, "shade", { role: "shade", clipToBelow: true, blend: "multiply", opacity: 0.6 });
    plot(doc, base.id, ellipse({ x: 2, y: 2, w: 12, h: 12 }, true), 12);
    plot(doc, shade.id, rect({ x: 8, y: 0, w: 8, h: 16 }, true), 2);
    return ai(doc);
  },
  "12-group-opacity": () => {
    const doc = makeDoc(16, 8);
    const bg = addLayer(doc, "bg");
    const g = addLayer(doc, "g", { kind: "group", opacity: 0.5 });
    const a = addLayer(doc, "a", { parentId: g.id });
    const b = addLayer(doc, "b", { parentId: g.id });
    plot(doc, bg.id, rect({ x: 0, y: 0, w: 16, h: 8 }, true), 8);
    plot(doc, a.id, rect({ x: 2, y: 1, w: 8, h: 6 }, true), 13);
    plot(doc, b.id, rect({ x: 6, y: 2, w: 8, h: 4 }, true), 11);
    return ai(doc);
  },
  "13-onion-skin": () => {
    const doc = makeDoc(16, 8);
    const l = addLayer(doc, "a");
    for (let f = 1; f < 3; f++) applyCommand(doc, { t: "frame.add", frame: { id: `f${f}`, durationMs: 100 }, index: f });
    for (let f = 0; f < 3; f++) plot(doc, l.id, rect({ x: 2 + f * 4, y: 2, w: 4, h: 4 }, true), 12, `f${f}`);
    return renderForAI(composite(doc.sprite!, "f1", { onion: { prev: 1, next: 1, opacity: 0.4 } }), { scale: 8, grid: true, coords: true });
  },
  "14-chargrid-slime": () => {
    const doc = makeDoc(16, 16);
    const l = addLayer(doc, "slime");
    const g = decodeCharGrid(SLIME, "indexed", 17);
    applyCommand(doc, regionPatch(l.id, "f0", { x: 0, y: 0, w: g.w, h: g.h }, g.values as Uint8Array, g.mask));
    return ai(doc, "f0", 12);
  },
  "15-cropped-origin-labels": () => {
    const doc = makeDoc(32, 32);
    const l = addLayer(doc, "a");
    plot(doc, l.id, ellipse({ x: 4, y: 4, w: 24, h: 24 }, false), 3);
    const img = crop(composite(doc.sprite!, "f0"), 16, 8, 12, 12);
    return renderForAI(img, { scale: 12, grid: true, coords: true, origin: [16, 8] });
  },
  "16-rgba-gradient": () => {
    const doc = makeDoc(16, 16, "rgba");
    const l = addLayer(doc, "a");
    const px = new Uint32Array(256);
    for (let y = 0; y < 16; y++)
      for (let x = 0; x < 16; x++) px[y * 16 + x] = (((x * 17) << 24) | ((y * 17) << 16) | (128 << 8) | (255 - x * 8)) >>> 0;
    applyCommand(doc, regionPatch(l.id, "f0", spriteRegion(doc.sprite!), px));
    return ai(doc);
  },
  "17-multi-tile-80": () => {
    const doc = makeDoc(80, 80);
    const l = addLayer(doc, "a");
    plot(doc, l.id, ellipse({ x: 10, y: 10, w: 60, h: 60 }, false), 9);
    plot(doc, l.id, line(0, 79, 79, 0), 12);
    plot(doc, l.id, rect({ x: 60, y: 60, w: 10, h: 10 }, true), 3);
    return ai(doc, "f0", 4);
  },
  "18-resize-center": () => {
    const doc = makeDoc(8, 8);
    const l = addLayer(doc, "a");
    plot(doc, l.id, rect({ x: 0, y: 0, w: 8, h: 8 }, false), 9);
    applyCommand(doc, { t: "sprite.resize", width: 14, height: 12, anchor: "c" });
    return ai(doc);
  },
  "19-hidden-and-reference": () => {
    const doc = makeDoc(16, 8);
    const ref = addLayer(doc, "ref", { role: "reference", kind: "reference", exportable: false });
    const hidden = addLayer(doc, "hidden", { visible: false });
    const ink = addLayer(doc, "ink");
    plot(doc, ref.id, rect({ x: 0, y: 0, w: 16, h: 8 }, true), 13);
    plot(doc, hidden.id, rect({ x: 4, y: 0, w: 4, h: 8 }, true), 9);
    plot(doc, ink.id, line(0, 4, 15, 4), 1);
    return renderForAI(composite(doc.sprite!, "f0", { includeNonExportable: false }), { scale: 8, grid: true, coords: true });
  },
  "20-large-labels-128": () => {
    const doc = makeDoc(128, 128);
    const l = addLayer(doc, "a");
    for (let i = 0; i < 128; i += 16) plot(doc, l.id, rect({ x: i, y: i, w: 16, h: 16 }, true), (i / 16) + 2);
    return ai(doc, "f0", 6);
  },
};

describe("golden images", () => {
  for (const [name, render] of Object.entries(scenes)) it(name, () => check(name, render()));
});
