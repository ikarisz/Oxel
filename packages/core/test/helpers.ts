import {
  applyCommand,
  emptyDocument,
  makeLayer,
  parseHex,
  plotToPatch,
  type Command,
  type ColorMode,
  type Document,
  type Layer,
  type Point,
} from "../src/index";

export const PICO = [
  "#000000", "#1d2b53", "#7e2553", "#008751", "#ab5236", "#5f574f", "#c2c3c7", "#fff1e8",
  "#ff004d", "#ffa300", "#ffec27", "#00e436", "#29adff", "#83769c", "#ff77a8", "#ffccaa",
].map(parseHex);

/** Palette with transparent at 0 followed by the 16 PICO colors (index 1..16). */
export const PALETTE = [0, ...PICO];

export function makeDoc(width = 16, height = 16, colorMode: ColorMode = "indexed"): Document {
  const doc = emptyDocument("doc_test");
  applyCommand(doc, { t: "sprite.create", width, height, colorMode, palette: PALETTE, frameId: "f0" });
  return doc;
}

export function addLayer(doc: Document, name: string, over: Partial<Layer> = {}): Layer {
  const layer = makeLayer(name, over.role ?? "base", { id: `lyr_${name}`, ...over });
  applyCommand(doc, { t: "layer.add", layer, index: doc.sprite!.layers.length });
  return layer;
}

export function plot(doc: Document, layerId: string, points: Point[], value: number, frameId = "f0"): Command {
  const cmd = plotToPatch(doc.sprite!, layerId, frameId, [{ points, value }])!;
  applyCommand(doc, cmd);
  return cmd;
}

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(arr: T[]): T => arr[Math.floor(next() * arr.length)]!,
  };
}
