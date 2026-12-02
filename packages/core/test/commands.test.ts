import { describe, expect, it } from "vitest";
import {
  applyCommand,
  celKey,
  CommandError,
  encodePixels,
  getPixel,
  makeLayer,
  rect,
  resolveCel,
  serializeSprite,
  spriteFingerprint,
  type Command,
  type Document,
} from "../src/index";
import { addLayer, makeDoc, plot, rng } from "./helpers";

/** Apply cmd, then its inverse, and expect the original document back. */
function roundTrip(doc: Document, cmd: Command) {
  const before = spriteFingerprint(doc.sprite);
  const { inverse } = applyCommand(doc, cmd);
  const after = spriteFingerprint(doc.sprite);
  const { inverse: redo } = applyCommand(doc, inverse);
  expect(spriteFingerprint(doc.sprite)).toBe(before);
  applyCommand(doc, redo);
  expect(spriteFingerprint(doc.sprite)).toBe(after);
  return after;
}

function richDoc(): Document {
  const doc = makeDoc(16, 12);
  const a = addLayer(doc, "a");
  const b = addLayer(doc, "b", { role: "shade" });
  applyCommand(doc, { t: "frame.add", frame: { id: "f1", durationMs: 120 }, index: 1 });
  applyCommand(doc, { t: "frame.add", frame: { id: "f2", durationMs: 80 }, index: 2 });
  plot(doc, a.id, rect({ x: 2, y: 2, w: 6, h: 5 }, true), 3);
  plot(doc, b.id, rect({ x: 4, y: 1, w: 3, h: 3 }, false), 9, "f1");
  applyCommand(doc, { t: "tag.set", tag: { id: "tag_run", name: "run", from: 0, to: 2, direction: "forward" } });
  return doc;
}

describe("applyCommand round trips", () => {
  const cases: [string, (d: Document) => Command][] = [
    ["sprite.create over existing", () => ({ t: "sprite.create", width: 8, height: 8, colorMode: "rgba", palette: [0], frameId: "fx" })],
    ["sprite.resize tl", () => ({ t: "sprite.resize", width: 10, height: 20, anchor: "tl" })],
    ["sprite.resize c", () => ({ t: "sprite.resize", width: 32, height: 32, anchor: "c" })],
    ["palette.set", () => ({ t: "palette.set", colors: [0, 0xff0000ff, 0x00ff00ff] })],
    ["palette.ramps", () => ({ t: "palette.ramps", ramps: [{ id: "r1", name: "skin", indices: [5, 15, 16] }] })],
    ["layer.add", () => ({ t: "layer.add", layer: makeLayer("new", "fx", { id: "lyr_new" }), index: 1 })],
    ["layer.update", () => ({ t: "layer.update", id: "lyr_a", patch: { opacity: 0.5, blend: "multiply", name: "A!" } })],
    ["layer.move", () => ({ t: "layer.move", id: "lyr_a", index: 1 })],
    ["layer.remove", () => ({ t: "layer.remove", id: "lyr_a" })],
    ["frame.add copy", () => ({ t: "frame.add", frame: { id: "f9", durationMs: 50 }, index: 1, copyFrom: "f0" })],
    ["frame.update", () => ({ t: "frame.update", id: "f1", patch: { durationMs: 300 } })],
    ["frame.move", () => ({ t: "frame.move", id: "f0", index: 2 })],
    ["frame.remove", () => ({ t: "frame.remove", id: "f1" })],
    ["frame.remove first (shrinks tag)", () => ({ t: "frame.remove", id: "f0" })],
    ["tag.set new", () => ({ t: "tag.set", tag: { id: "tag_idle", name: "idle", from: 1, to: 1, direction: "pingpong" } })],
    ["tag.set existing", () => ({ t: "tag.set", tag: { id: "tag_run", name: "run2", from: 1, to: 2, direction: "reverse" } })],
    ["tag.remove", () => ({ t: "tag.remove", id: "tag_run" })],
    ["cel.patch unmasked", () => ({ t: "cel.patch", layerId: "lyr_a", frameId: "f0", region: { x: 0, y: 0, w: 4, h: 4 }, data: encodePixels(new Uint8Array(16).fill(7)) })],
    ["cel.clear", () => ({ t: "cel.clear", layerId: "lyr_a", frameId: "f0" })],
    ["cel.clear empty", () => ({ t: "cel.clear", layerId: "lyr_a", frameId: "f2" })],
    ["cel.link", () => ({ t: "cel.link", layerId: "lyr_a", frameId: "f2", to: celKey("lyr_a", "f0") })],
    ["rig.set", () => ({ t: "rig.set", rig: { parts: [{ id: "p1", name: "head", layerId: "lyr_a", pivot: [4, 4] }], poses: { f1: { p1: { dx: 1, dy: 0, rot: 0 } } } } })],
    ["slice.set", () => ({ t: "slice.set", slice: { id: "s1", name: "feet", kind: "pivot", rect: { x: 8, y: 11, w: 1, h: 1 } } })],
    ["batch", () => ({ t: "batch", label: "multi", cmds: [{ t: "layer.update", id: "lyr_b", patch: { visible: false } }, { t: "frame.remove", id: "f2" }] })],
    ["doc.restore null", () => ({ t: "doc.restore", sprite: null })],
  ];
  for (const [name, make] of cases) {
    it(name, () => {
      const doc = richDoc();
      roundTrip(doc, make(doc));
    });
  }
});

describe("command semantics", () => {
  it("palette index 0 is forced transparent", () => {
    const doc = makeDoc();
    applyCommand(doc, { t: "palette.set", colors: [0xffffffff, 0x112233ff] });
    expect(doc.sprite!.palette.colors).toEqual([0, 0x112233ff]);
  });

  it("frame.add with copyFrom copies pixels independently", () => {
    const doc = richDoc();
    applyCommand(doc, { t: "frame.add", frame: { id: "fc", durationMs: 100 }, index: 3, copyFrom: "f0" });
    const s = doc.sprite!;
    expect(getPixel(s, resolveCel(s, celKey("lyr_a", "fc")), 3, 3)).toBe(3);
    plot(doc, "lyr_a", [[3, 3]], 1, "fc");
    expect(getPixel(s, resolveCel(s, celKey("lyr_a", "f0")), 3, 3)).toBe(3);
  });

  it("frame.add/remove shift tags", () => {
    const doc = richDoc();
    applyCommand(doc, { t: "frame.add", frame: { id: "fz", durationMs: 100 }, index: 0 });
    expect(doc.sprite!.tags[0]).toMatchObject({ from: 1, to: 3 });
    applyCommand(doc, { t: "frame.remove", id: "fz" });
    expect(doc.sprite!.tags[0]).toMatchObject({ from: 0, to: 2 });
  });

  it("linked cels share writes", () => {
    const doc = richDoc();
    applyCommand(doc, { t: "cel.link", layerId: "lyr_a", frameId: "f2", to: celKey("lyr_a", "f0") });
    plot(doc, "lyr_a", [[0, 0]], 12, "f2");
    const s = doc.sprite!;
    expect(getPixel(s, resolveCel(s, celKey("lyr_a", "f0")), 0, 0)).toBe(12);
  });

  it("masked patch only writes masked pixels", () => {
    const doc = richDoc();
    plot(doc, "lyr_a", [[2, 2], [7, 6]], 1);
    const s = doc.sprite!;
    const cel = resolveCel(s, celKey("lyr_a", "f0"));
    expect(getPixel(s, cel, 2, 2)).toBe(1);
    expect(getPixel(s, cel, 3, 3)).toBe(3);
    expect(getPixel(s, cel, 7, 6)).toBe(1);
  });

  it("resize with center anchor shifts pixels", () => {
    const doc = richDoc();
    applyCommand(doc, { t: "sprite.resize", width: 20, height: 16, anchor: "c" });
    const s = doc.sprite!;
    expect(getPixel(s, resolveCel(s, celKey("lyr_a", "f0")), 4, 4)).toBe(3); // was (2,2)
  });

  it("sprite.create without a sprite inverts to null", () => {
    const doc: Document = { id: "x", version: 0, sprite: null };
    const { inverse } = applyCommand(doc, { t: "sprite.create", width: 4, height: 4, colorMode: "indexed", palette: [0], frameId: "f" });
    applyCommand(doc, inverse);
    expect(doc.sprite).toBeNull();
  });
});

describe("invalid commands throw and leave the document unchanged", () => {
  const bad: [string, Command][] = [
    ["unknown layer", { t: "layer.update", id: "nope", patch: { visible: false } }],
    ["bad opacity", { t: "layer.update", id: "lyr_a", patch: { opacity: 2 } }],
    ["parent via update", { t: "layer.update", id: "lyr_a", patch: { parentId: "x" } as never }],
    ["dup layer", { t: "layer.add", layer: makeLayer("a", "base", { id: "lyr_a" }), index: 0 }],
    ["bad index", { t: "layer.add", layer: makeLayer("z", "base", { id: "lyr_z" }), index: 99 }],
    ["parent not group", { t: "layer.add", layer: makeLayer("z", "base", { id: "lyr_z", parentId: "lyr_a" }), index: 0 }],
    ["patch out of bounds", { t: "cel.patch", layerId: "lyr_a", frameId: "f0", region: { x: 14, y: 0, w: 4, h: 1 }, data: encodePixels(new Uint8Array(4)) }],
    ["patch size mismatch", { t: "cel.patch", layerId: "lyr_a", frameId: "f0", region: { x: 0, y: 0, w: 2, h: 2 }, data: encodePixels(new Uint8Array(3)) }],
    ["patch unknown frame", { t: "cel.patch", layerId: "lyr_a", frameId: "nope", region: { x: 0, y: 0, w: 1, h: 1 }, data: encodePixels(new Uint8Array(1)) }],
    ["tag out of range", { t: "tag.set", tag: { id: "t", name: "x", from: 2, to: 5, direction: "forward" } }],
    ["remove missing tag", { t: "tag.remove", id: "nope" }],
    ["resize too big", { t: "sprite.resize", width: 4096, height: 4, anchor: "tl" }],
    ["frame duration", { t: "frame.update", id: "f0", patch: { durationMs: 0 } }],
    ["link to self", { t: "cel.link", layerId: "lyr_a", frameId: "f0", to: celKey("lyr_a", "f0") }],
    ["link non-empty cel", { t: "cel.link", layerId: "lyr_a", frameId: "f0", to: celKey("lyr_b", "f1") }],
    ["rig bad layer", { t: "rig.set", rig: { parts: [{ id: "p", name: "p", layerId: "nope", pivot: [0, 0] }], poses: {} } }],
    ["ramp bad index", { t: "palette.ramps", ramps: [{ id: "r", name: "r", indices: [99] }] }],
    ["batch fails midway", { t: "batch", label: "x", cmds: [{ t: "layer.update", id: "lyr_a", patch: { name: "changed" } }, { t: "tag.remove", id: "nope" }] }],
  ];
  for (const [name, cmd] of bad) {
    it(name, () => {
      const doc = richDoc();
      const before = spriteFingerprint(doc.sprite);
      expect(() => applyCommand(doc, cmd)).toThrow(CommandError);
      expect(spriteFingerprint(doc.sprite)).toBe(before);
    });
  }

  it("cannot remove last frame or non-empty group or linked target", () => {
    const doc = makeDoc();
    expect(() => applyCommand(doc, { t: "frame.remove", id: "f0" })).toThrow(/last frame/);
    const g = addLayer(doc, "g", { kind: "group" });
    addLayer(doc, "child", { parentId: g.id });
    expect(() => applyCommand(doc, { t: "layer.remove", id: g.id })).toThrow(/not empty/);
    expect(() => applyCommand(doc, { t: "layer.move", id: g.id, index: 0, parentId: g.id })).toThrow(/itself/);
  });

  it("commands without a sprite fail", () => {
    const doc: Document = { id: "x", version: 0, sprite: null };
    expect(() => applyCommand(doc, { t: "palette.set", colors: [0] })).toThrow(/no sprite/);
  });
});

describe("property: random command sequences fully undo", () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    it(`seed ${seed}`, () => {
      const r = rng(seed);
      const doc = richDoc();
      const start = JSON.stringify(serializeSprite(doc.sprite!));
      const inverses: Command[] = [];
      for (let step = 0; step < 60; step++) {
        const s = doc.sprite!;
        const layer = r.pick(s.layers.filter((l) => l.kind !== "group"));
        const frame = r.pick(s.frames);
        const options: (() => Command)[] = [
          () => {
            const x = r.int(0, s.width - 1), y = r.int(0, s.height - 1);
            const w = r.int(1, s.width - x), h = r.int(1, s.height - y);
            const data = new Uint8Array(w * h).map(() => r.int(0, 16));
            return { t: "cel.patch", layerId: layer.id, frameId: frame.id, region: { x, y, w, h }, data: encodePixels(data) };
          },
          () => ({ t: "frame.add", frame: { id: `f_${step}`, durationMs: 100 }, index: r.int(0, s.frames.length), copyFrom: frame.id }),
          () => ({ t: "frame.remove", id: frame.id }),
          () => ({ t: "frame.move", id: frame.id, index: r.int(0, s.frames.length - 1) }),
          () => ({ t: "layer.add", layer: makeLayer(`l${step}`, "base", { id: `lyr_${step}` }), index: r.int(0, s.layers.length) }),
          () => ({ t: "layer.move", id: layer.id, index: r.int(0, s.layers.length - 1) }),
          () => ({ t: "layer.remove", id: layer.id }),
          () => ({ t: "cel.clear", layerId: layer.id, frameId: frame.id }),
          () => ({ t: "tag.set", tag: { id: "tag_rand", name: "r", from: 0, to: r.int(0, s.frames.length - 1), direction: "forward" } }),
        ];
        const cmd = r.pick(options)();
        try {
          inverses.push(applyCommand(doc, cmd).inverse);
        } catch (e) {
          if (!(e instanceof CommandError)) throw e;
        }
      }
      for (let i = inverses.length - 1; i >= 0; i--) applyCommand(doc, inverses[i]!);
      expect(JSON.stringify(serializeSprite(doc.sprite!))).toBe(start);
    });
  }
});
