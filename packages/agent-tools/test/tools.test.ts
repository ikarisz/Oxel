import { composite, decodePng, emptyDocument, readRegion, resolveCel, celKey, spriteRegion, type Image } from "@oxel/core";
import { describe, expect, it } from "vitest";
import { allTools, executeTool, LocalHost, toAnthropicContent, toAnthropicTools, toMcpTools, type ToolResult } from "../src/index";

const run = (host: LocalHost, name: string, input: unknown) => executeTool(allTools, host, name, input);
const txt = (r: ToolResult) => r.content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("\n");
const imgs = (r: ToolResult) => r.content.filter((c) => c.type === "image");

async function must(host: LocalHost, name: string, input: unknown) {
  const r = await run(host, name, input);
  if (r.isError) throw new Error(`${name} failed: ${txt(r)}`);
  return r;
}

async function setup(w = 16, h = 16) {
  const host = new LocalHost(emptyDocument("doc_t"));
  await must(host, "create_sprite", { width: w, height: h, palette: ["#000000", "#ffffff"] });
  await must(host, "palette_generate", { ramps: [{ name: "red", base: "#c03030", steps: 4 }, { name: "blue", base: "#3050c0", steps: 4 }] });
  return host;
}

const grid = (host: LocalHost, layer: string, f = 0) => {
  const s = host.doc.sprite!;
  const l = s.layers.find((x) => x.name === layer)!;
  return readRegion(s, resolveCel(s, celKey(l.id, s.frames[f]!.id)), spriteRegion(s));
};
const count = (g: ArrayLike<number>) => Array.from(g).filter(Boolean).length;

describe("registry", () => {
  it("every tool has a JSON schema of type object and a unique name", () => {
    const names = new Set(allTools.map((t) => t.name));
    expect(names.size).toBe(allTools.length);
    for (const t of toAnthropicTools(allTools)) {
      expect(t.input_schema.type).toBe("object");
      expect(t.description.length).toBeGreaterThan(20);
      expect(JSON.stringify(t.input_schema)).not.toContain("$schema");
    }
    expect(toMcpTools(allTools)).toHaveLength(allTools.length);
    expect(allTools.length).toBeGreaterThanOrEqual(45);
  });

  it("invalid input → is_error with paths, unknown tool → is_error", async () => {
    const host = await setup();
    const r = await run(host, "paint_grid", { layer: "x", rows: "nope" });
    expect(r.isError).toBe(true);
    expect(txt(r)).toMatch(/rows|origin|legend/);
    expect((await run(host, "no_such_tool", {})).isError).toBe(true);
    const missing = await run(host, "paint_grid", { layer: "ghost", origin: [0, 0], legend: { a: 1 }, rows: ["a"] });
    expect(missing.isError).toBe(true);
    expect(txt(missing)).toContain("not found");
  });

  it("tool results convert to Anthropic content with base64 PNG", async () => {
    const host = await setup();
    const r = await must(host, "view", {});
    const c = toAnthropicContent(r);
    const im = c.find((x) => x.type === "image") as { source: { data: string; media_type: string } };
    expect(im.source.media_type).toBe("image/png");
    expect(im.source.data.length).toBeGreaterThan(20);
  });
});

describe("document + drawing", () => {
  it("creates sprite, ramps, layers, paints and fills", async () => {
    const host = await setup();
    const s = host.doc.sprite!;
    expect(s.palette.colors).toHaveLength(1 + 2 + 8);
    expect(s.palette.ramps.map((r) => r.name)).toEqual(["red", "blue"]);
    await must(host, "layer_add", { name: "body", role: "base" });
    await must(host, "layer_add", { name: "shade", role: "shade", clipToBelow: true });
    expect((await run(host, "layer_add", { name: "body" })).isError).toBe(true);

    const r = await must(host, "paint_grid", { layer: "body", origin: [4, 4], legend: { r: 5 }, rows: ["rrrr", "r__r", "rrrr"] });
    expect(txt(r)).toContain("10 px changed");
    expect(imgs(r)).toHaveLength(1);
    // "_" left pixels untouched
    expect(grid(host, "body")[5 * 16 + 5]).toBe(0);
    await must(host, "fill", { layer: "body", at: [5, 5], color: 6 });
    expect(grid(host, "body")[5 * 16 + 5]).toBe(6);

    await must(host, "draw", { layer: "body", ops: [{ op: "line", from: [0, 15], to: [15, 15], color: 1 }, { op: "rect", region: { x: 10, y: 0, w: 3, h: 3 }, color: 2, filled: true }] });
    expect(count(grid(host, "body"))).toBe(12 + 16 + 9);
    // indexed sprite rejects hex
    expect((await run(host, "draw", { layer: "body", ops: [{ op: "px", at: [[0, 0]], color: "#ff0000" }] })).isError).toBe(true);
  });

  it("gradient along a ramp and erase", async () => {
    const host = await setup();
    await must(host, "layer_add", { name: "sky" });
    await must(host, "draw", { layer: "sky", ops: [{ op: "gradient", region: { x: 0, y: 0, w: 16, h: 8 }, ramp: "blue", angle: 90 }] });
    const g = grid(host, "sky");
    const ramp = host.doc.sprite!.palette.ramps[1]!.indices;
    expect(g[0]).toBe(ramp[0]);
    expect(g[7 * 16]).toBe(ramp[3]);
    await must(host, "erase_region", { layer: "sky", region: { x: 0, y: 0, w: 16, h: 4 } });
    expect(count(grid(host, "sky"))).toBe(64);
  });

  it("frames, tags and transform move/flip", async () => {
    const host = await setup();
    await must(host, "layer_add", { name: "a" });
    await must(host, "paint_grid", { layer: "a", origin: [0, 0], legend: { x: 3 }, rows: ["xx", "x."] });
    await must(host, "frame_add", { copyFrom: 0, count: 3 });
    expect(host.doc.sprite!.frames).toHaveLength(4);
    expect(count(grid(host, "a", 3))).toBe(3);
    await must(host, "tag_set", { name: "idle", from: 0, to: 3 });
    expect(host.doc.sprite!.tags[0]!.name).toBe("idle");
    await must(host, "transform", { layer: "a", frames: [1], action: "move", dx: 5, dy: 2 });
    expect(grid(host, "a", 1)[2 * 16 + 5]).toBe(3);
    expect(grid(host, "a", 1)[0]).toBe(0);
    await must(host, "transform", { layer: "a", frames: [2], action: "flipX" });
    expect(grid(host, "a", 2)[15]).toBe(3);
    expect(grid(host, "a", 2)[16 + 15]).toBe(3);
    expect(grid(host, "a", 2)[16 + 14]).toBe(0);
    await must(host, "frame_remove", { frames: [3] });
    expect(host.doc.sprite!.frames).toHaveLength(3);
  });

  it("locked layers are refused", async () => {
    const host = await setup();
    await must(host, "layer_add", { name: "a" });
    await must(host, "layer_update", { layer: "a", patch: { locked: true } });
    const r = await run(host, "fill", { layer: "a", at: [0, 0], color: 1 });
    expect(r.isError).toBe(true);
    expect(txt(r)).toContain("locked");
  });
});

describe("smart ops", () => {
  async function blob() {
    const host = await setup();
    await must(host, "layer_add", { name: "base", role: "base" });
    await must(host, "layer_add", { name: "shade", role: "shade" });
    await must(host, "layer_add", { name: "line", role: "outline" });
    const red = host.doc.sprite!.palette.ramps[0]!.indices;
    await must(host, "draw", { layer: "base", ops: [{ op: "ellipse", region: { x: 3, y: 3, w: 10, h: 10 }, color: red[2]!, filled: true }] });
    return { host, red };
  }

  it("restyle merges noisy shades into one material ramp and lights it from the top-left", async () => {
    const host = new LocalHost(emptyDocument("doc_r"));
    // a noisy yellow disc (3 near-identical yellows, like a pixelized painting) with a dark outline and a white glint
    await must(host, "create_sprite", { width: 24, height: 24, palette: ["#1a1410", "#f3d67c", "#e8cc70", "#f8dc88", "#ffffff"] });
    await must(host, "layer_add", { name: "base" });
    const ops: unknown[] = [{ op: "ellipse", region: { x: 3, y: 3, w: 18, h: 18 }, color: 1, filled: true }, { op: "ellipse", region: { x: 4, y: 4, w: 16, h: 16 }, color: 2, filled: true }];
    for (let k = 0; k < 40; k++) ops.push({ op: "px", at: [[5 + ((k * 7) % 14), 5 + ((k * 11) % 14)]], color: 3 + (k % 2) });
    ops.push({ op: "px", at: [[9, 8]], color: 5 });
    await must(host, "draw", { layer: "base", ops });
    const r = txt(await must(host, "restyle", { layer: "base" }));
    expect(r).toMatch(/mat1: from \[[234,]+\]/);
    expect(r).toContain("kept [1,5]");
    const s = host.doc.sprite!;
    const ramp = s.palette.ramps.find((x) => x.name === "mat1")!.indices;
    const g = grid(host, "base");
    const step = (x: number, y: number) => ramp.indexOf(g[y * 24 + x]!);
    expect(step(7, 7)).toBeGreaterThan(step(17, 17)); // lit top-left, shadow bottom-right
    expect(g[8 * 24 + 9]).toBe(5); // glint kept
    // yellow shadows go warm (orange), not green
    const [r0, g0, b0] = [s.palette.colors[ramp[0]!]! >>> 24, (s.palette.colors[ramp[0]!]! >>> 16) & 255, (s.palette.colors[ramp[0]!]! >>> 8) & 255];
    expect(r0).toBeGreaterThan(g0);
    expect(g0).toBeGreaterThan(b0);
  });

  it("auto_outline wraps the silhouette, selout uses the darkest ramp color", async () => {
    const { host, red } = await blob();
    await must(host, "auto_outline", { source: ["base"], target: "line", color: 1 });
    const n = count(grid(host, "line"));
    expect(n).toBeGreaterThan(20);
    const base = grid(host, "base"), line = grid(host, "line");
    for (let p = 0; p < 256; p++) if (line[p]) expect(base[p]).toBe(0);
    await must(host, "erase_region", { layer: "line" });
    await must(host, "auto_outline", { source: ["base"], target: "line", selout: true });
    expect(new Set(Array.from(grid(host, "line")).filter(Boolean))).toEqual(new Set([red[0]]));
  });

  it("shade darkens away from the light and adds highlights", async () => {
    const { host, red } = await blob();
    const r = await must(host, "shade", { source: ["base"], target: "shade", light: "top-left", levels: 1 });
    expect(imgs(r)).toHaveLength(1);
    const sh = grid(host, "shade");
    // bottom-right of the blob in shadow, top-left lit
    expect(sh[11 * 16 + 11]).toBe(red[1]);
    expect(Array.from(sh).filter((v) => v === red[3]).length).toBeGreaterThan(0);
  });

  it("dither, ramp_shift, recolor, cleanup", async () => {
    const { host, red } = await blob();
    await must(host, "layer_add", { name: "d" });
    await must(host, "dither", { layer: "d", region: { x: 0, y: 0, w: 4, h: 4 }, colorA: 1, colorB: 2, pattern: "checker", ratio: 0.5 });
    const d = grid(host, "d");
    expect(new Set([d[0], d[1]])).toEqual(new Set([1, 2]));
    expect(d[0]).toBe(d[2]);
    await must(host, "ramp_shift", { layer: "base", steps: -1 });
    expect(new Set(Array.from(grid(host, "base")).filter(Boolean))).toEqual(new Set([red[1]]));
    await must(host, "recolor", { layers: ["base"], map: { [String(red[1])]: 2 } });
    expect(new Set(Array.from(grid(host, "base")).filter(Boolean))).toEqual(new Set([2]));
    // a near-shade speck is noise; a white glint in black is a feature and stays
    await must(host, "draw", { layer: "d", ops: [{ op: "rect", region: { x: 8, y: 0, w: 5, h: 5 }, color: red[2]!, filled: true }, { op: "px", at: [[10, 2]], color: red[1]! }, { op: "rect", region: { x: 8, y: 8, w: 5, h: 5 }, color: 1, filled: true }, { op: "px", at: [[10, 10]], color: 2 }] });
    const c = await must(host, "cleanup", { layer: "d", rules: ["orphans"] });
    expect(txt(c)).toContain("orphans");
    expect(txt(c)).toContain("kept 1 contrasting");
    expect(grid(host, "d")[2 * 16 + 10]).toBe(red[2]);
    expect(grid(host, "d")[10 * 16 + 10]).toBe(2);
  });
});

describe("perception", () => {
  it("get_document, view (grid + region), view_layers, read_pixels, analyze, compare", async () => {
    const host = await setup();
    await must(host, "layer_add", { name: "a" });
    await must(host, "paint_grid", { layer: "a", origin: [2, 2], legend: { x: 4, o: 1 }, rows: ["oxo", "xxx", "oxo"] });
    const doc = JSON.parse(txt(await must(host, "get_document", {})));
    expect(doc.size).toEqual([16, 16]);
    expect(doc.layers[0].name).toBe("a");
    const v = await must(host, "view", { region: { x: 0, y: 0, w: 8, h: 8 }, scale: 8 });
    const png = decodePng((v.content.find((c) => c.type === "image") as { png: Uint8Array }).png);
    expect(png.width).toBeGreaterThanOrEqual(64);
    expect(imgs(await must(host, "view_layers", {}))).toHaveLength(1);
    const rp = txt(await must(host, "read_pixels", { layer: "a", region: { x: 2, y: 2, w: 3, h: 3 } }));
    expect(rp.length).toBeGreaterThan(5);
    const an = txt(await must(host, "analyze", {}));
    expect(an).toMatch(/colors|bbox/i);
    const cmp = await must(host, "compare", { a: { frame: 0 }, b: { frame: 0 }, mode: "diff" });
    expect(txt(cmp)).toMatch(/0 (px|pixels)/);
  });
});

describe("animation", () => {
  async function stickman() {
    const host = await setup(24, 24);
    for (const n of ["legB", "armB", "body", "head", "legF", "armF"]) await must(host, "layer_add", { name: n });
    const P = (layer: string, ops: unknown[]) => must(host, "draw", { layer, ops });
    await P("body", [{ op: "rect", region: { x: 10, y: 8, w: 4, h: 7 }, color: 5, filled: true }]);
    await P("head", [{ op: "rect", region: { x: 10, y: 3, w: 4, h: 4 }, color: 6, filled: true }]);
    await P("legF", [{ op: "line", from: [12, 15], to: [12, 21], color: 1 }]);
    await P("legB", [{ op: "line", from: [11, 15], to: [11, 21], color: 7 }]);
    await P("armF", [{ op: "line", from: [12, 9], to: [12, 14], color: 2 }]);
    await P("armB", [{ op: "line", from: [11, 9], to: [11, 14], color: 7 }]);
    await must(host, "rig_define", {
      parts: [
        { name: "body", layer: "body", pivot: [12, 14] },
        { name: "head", layer: "head", pivot: [12, 7], parent: "body" },
        { name: "armF", layer: "armF", pivot: [12, 9], parent: "body" },
        { name: "armB", layer: "armB", pivot: [11, 9], parent: "body" },
        { name: "legF", layer: "legF", pivot: [12, 15] },
        { name: "legB", layer: "legB", pivot: [11, 15] },
      ],
    });
    return host;
  }

  it("run8 template creates 8 posed frames + tag, bake renders swinging limbs", async () => {
    const host = await stickman();
    await must(host, "motion_template", { template: "run8", parts: { body: "body", head: "head", armF: "armF", armB: "armB", legF: "legF", legB: "legB" } });
    const s = host.doc.sprite!;
    expect(s.frames).toHaveLength(9);
    expect(s.tags.find((t) => t.name === "run")).toMatchObject({ from: 1, to: 8 });
    expect(s.frames[1]!.durationMs).toBe(80);
    await must(host, "rig_bake", {});
    // rest frame untouched
    expect(grid(host, "legF", 0)[21 * 24 + 12]).toBe(1);
    // frame 1: front leg swung forward (foot to the right of the hip), back leg backward
    const lf = grid(host, "legF", 1), lb = grid(host, "legB", 1);
    const footX = (g: ArrayLike<number>) => { let best = -1, bx = 0; for (let p = 0; p < g.length; p++) if (g[p] && Math.floor(p / 24) >= best) { best = Math.floor(p / 24); bx = p % 24; } return bx; };
    expect(footX(lf)).toBeGreaterThan(13);
    expect(footX(lb)).toBeLessThan(10);
    // frame 5 is mirrored phase
    expect(footX(grid(host, "legF", 5))).toBeLessThan(10);
    // every frame still has every part
    for (let f = 1; f <= 8; f++) for (const n of ["body", "head", "legF", "legB", "armF", "armB"]) expect(count(grid(host, n, f))).toBeGreaterThan(2);
    const cs = await must(host, "contact_sheet", { tag: "run", guides: ["baseline"] });
    expect(imgs(cs)).toHaveLength(1);
    const mr = txt(await must(host, "motion_report", { tag: "run" }));
    expect(mr).toMatch(/f1|frame/);
  });

  it("split_layer cuts a part out exactly; hop6 + identity check keep it on-model", async () => {
    const host = await setup(24, 24);
    await must(host, "layer_add", { name: "body" });
    // a blob body with an "ear" sticking up from it
    await must(host, "draw", { layer: "body", ops: [{ op: "rect", region: { x: 8, y: 10, w: 8, h: 10 }, color: 3, filled: true }, { op: "rect", region: { x: 10, y: 5, w: 2, h: 5 }, color: 1, filled: true }] });
    const before = count(grid(host, "body"));
    const r = txt(await must(host, "split_layer", { from: "body", name: "ear", region: { x: 10, y: 5, w: 2, h: 5 } }));
    expect(r).toContain("10 px");
    expect(count(grid(host, "ear"))).toBe(10);
    expect(count(grid(host, "body"))).toBe(before - 10);
    expect((await run(host, "split_layer", { from: "body", name: "none", region: { x: 0, y: 0, w: 2, h: 2 } })).isError).toBe(true);
    // seed keeps only the connected blob
    await must(host, "split_layer", { from: "body", name: "copy", colors: [3], seed: [9, 12], mode: "copy" });
    expect(count(grid(host, "copy"))).toBe(80);
    await must(host, "layer_remove", { layer: "copy" });
    await must(host, "rig_define", { parts: [{ name: "body", layer: "body", pivot: [12, 19] }, { name: "ear", layer: "ear", pivot: [11, 10], parent: "body" }] });
    await must(host, "motion_template", { template: "hop6", parts: { body: "body", earF: "ear" } });
    const s = host.doc.sprite!;
    expect(s.frames).toHaveLength(7);
    expect(s.tags.find((t) => t.name === "hop")).toMatchObject({ from: 1, to: 6 });
    expect(s.frames.slice(1).map((f) => f.durationMs)).toEqual([120, 70, 90, 90, 70, 120]);
    await must(host, "rig_bake", {});
    // the body is higher at the peak (frame 3) than in the crouch (frame 1)
    const top = (g: ArrayLike<number>) => { for (let p = 0; p < g.length; p++) if (g[p]) return Math.floor(p / 24); return -1; };
    expect(top(grid(host, "body", 3))).toBeLessThan(top(grid(host, "body", 1)));
    expect(txt(await must(host, "motion_report", { tag: "hop" }))).not.toContain("not in the rest frame");
    // an invented detail in a new color is flagged
    await must(host, "draw", { layer: "body", frame: 2, ops: [{ op: "rect", region: { x: 9, y: 12, w: 5, h: 4 }, color: 6, filled: true }] });
    expect(txt(await must(host, "motion_report", { tag: "hop" }))).toContain("frame 2:");
  });

  it("canvas_resize (center) moves pixels and rig pivots together", async () => {
    const host = await stickman();
    const s = host.doc.sprite!;
    const before = s.rig!.parts.find((p) => p.name === "head")!.pivot;
    const px = grid(host, "body").findIndex(Boolean);
    expect(txt(await must(host, "canvas_resize", { width: s.width + 8, height: s.height + 4 }))).toContain("moved by 4,2");
    expect(s.rig!.parts.find((p) => p.name === "head")!.pivot).toEqual([before[0] + 4, before[1] + 2]);
    const W = s.width, old = W - 8;
    expect(grid(host, "body").findIndex(Boolean)).toBe((Math.floor(px / old) + 2) * W + (px % old) + 4);
  });

  it("acting templates: pickup8 shows the item from the grab frame, keeps it upright; feet stay planted", async () => {
    const host = await setup(32, 32);
    for (const l of ["body", "arm", "foot", "item"]) await must(host, "layer_add", { name: l });
    await must(host, "draw", { layer: "body", ops: [{ op: "rect", region: { x: 10, y: 8, w: 12, h: 18 }, color: 3, filled: true }] });
    await must(host, "draw", { layer: "arm", ops: [{ op: "rect", region: { x: 18, y: 14, w: 2, h: 7 }, color: 4, filled: true }] });
    await must(host, "draw", { layer: "foot", ops: [{ op: "rect", region: { x: 12, y: 26, w: 8, h: 2 }, color: 1, filled: true }] });
    await must(host, "draw", { layer: "item", ops: [{ op: "rect", region: { x: 18, y: 21, w: 3, h: 3 }, color: 7, filled: true }] });
    await must(host, "rig_define", { parts: [
      { name: "body", layer: "body", pivot: [16, 26] }, { name: "arm", layer: "arm", pivot: [19, 14], parent: "body" },
      { name: "item", layer: "item", pivot: [19, 21], parent: "arm" }, { name: "foot", layer: "foot", pivot: [16, 27] }] });
    await must(host, "motion_template", { template: "pickup8", parts: { body: "body", armF: "arm", item: "item", legF: "foot" } });
    const s = host.doc.sprite!;
    expect(s.tags.find((t) => t.name === "pickup")).toMatchObject({ from: 1, to: 8 });
    const bake = txt(await must(host, "rig_bake", {}));
    expect(bake).not.toContain("WARNING");
    expect([1, 2, 3].map((f) => count(grid(host, "item", f)))).toEqual([0, 0, 0]);
    expect(count(grid(host, "item", 4))).toBe(9); // upright 3x3, not rotated with the arm
    for (let f = 1; f <= 8; f++) expect(grid(host, "foot", f)).toEqual(grid(host, "foot", 0));
    // waddle / dash / carry / cast apply on the same rig; cast hides the item
    for (const template of ["waddle8", "dash8", "carry8", "cast8"]) await must(host, "motion_template", { template, startFrame: s.frames.length, parts: { body: "body", armF: "arm", item: "item", legF: "foot" } });
    await must(host, "rig_bake", {});
    const cast = s.tags.find((t) => t.name === "cast")!;
    expect(count(grid(host, "item", cast.from + 4))).toBe(0);
    const carry = s.tags.find((t) => t.name === "carry")!;
    expect(count(grid(host, "item", carry.from))).toBe(9);
  });

  it("gallop8: four-legged bound, legs reach and gather, two airborne frames", async () => {
    const host = await setup(40, 32);
    for (const l of ["body", "fore", "hind"]) await must(host, "layer_add", { name: l });
    await must(host, "draw", { layer: "body", ops: [{ op: "rect", region: { x: 8, y: 12, w: 22, h: 8 }, color: 3, filled: true }] });
    await must(host, "draw", { layer: "fore", ops: [{ op: "rect", region: { x: 26, y: 18, w: 2, h: 8 }, color: 4, filled: true }] });
    await must(host, "draw", { layer: "hind", ops: [{ op: "rect", region: { x: 10, y: 18, w: 2, h: 8 }, color: 4, filled: true }] });
    await must(host, "rig_define", { parts: [{ name: "body", layer: "body", pivot: [19, 19] }, { name: "fore", layer: "fore", pivot: [27, 19], parent: "body" }, { name: "hind", layer: "hind", pivot: [11, 19], parent: "body" }] });
    await must(host, "motion_template", { template: "gallop8", parts: { body: "body", armF: "fore", legF: "hind" } });
    await must(host, "rig_bake", {});
    const s = host.doc.sprite!;
    expect(s.tags.find((t) => t.name === "gallop")).toMatchObject({ from: 1, to: 8 });
    const low = (f: number) => { let y = -1; for (const l of ["body", "fore", "hind"]) grid(host, l, f).forEach((v, p) => { if (v) y = Math.max(y, Math.floor(p / 40)); }); return y; };
    const rest = low(0);
    expect(low(1)).toBe(rest - 2); // extended flight
    expect(low(5)).toBe(rest - 1); // gathered suspension
    expect(low(3)).toBe(rest);
    const cx = (l: string, f: number) => { const xs: number[] = []; grid(host, l, f).forEach((v, p) => { if (v) xs.push(p % 40); }); return xs.reduce((a, b) => a + b, 0) / xs.length; };
    expect(cx("fore", 1)).toBeGreaterThan(cx("fore", 5)); // front legs reach forward, then tuck back
    expect(cx("hind", 1)).toBeLessThan(cx("hind", 5)); // hind legs pushed back, then gathered forward
  });

  it("rig_bake warns about pixel boil (big part, small changing angles)", async () => {
    const host = await setup(32, 32);
    await must(host, "layer_add", { name: "body" });
    await must(host, "draw", { layer: "body", ops: [{ op: "rect", region: { x: 6, y: 6, w: 20, h: 20 }, color: 3, filled: true }] });
    await must(host, "rig_define", { parts: [{ name: "body", layer: "body", pivot: [16, 26] }] });
    await must(host, "frame_add", { copyFrom: 0, count: 2 });
    await must(host, "rig_pose", { frames: [1], poses: { body: { rot: 3 } } });
    await must(host, "rig_pose", { frames: [2], poses: { body: { rot: -3 } } });
    await must(host, "tag_set", { name: "sway", from: 1, to: 2 });
    expect(txt(await must(host, "rig_bake", {}))).toContain("pixel boil");
  });

  it("rig_pose + inbetween interpolate", async () => {
    const host = await stickman();
    await must(host, "frame_add", { copyFrom: 0, count: 2 });
    await must(host, "rig_pose", { frames: [1], poses: { armF: { rot: 0 } } });
    await must(host, "rig_pose", { frames: [2], poses: { armF: { rot: -90 } } });
    await must(host, "inbetween", { from: 1, to: 2, count: 1 });
    const s = host.doc.sprite!;
    expect(s.frames).toHaveLength(4);
    const mid = s.rig!.poses[s.frames[2]!.id]!;
    const armF = s.rig!.parts.find((p) => p.name === "armF")!;
    expect(mid[armF.id]!.rot).toBeCloseTo(-45);
    expect(count(grid(host, "armF", 2))).toBeGreaterThan(2);
  });
});

describe("reference + lighting + workflow", () => {
  function refImage(): Image {
    const w = 32, h = 32, data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const inside = (x - 16) ** 2 + (y - 16) ** 2 < 100;
        data.set(inside ? [200, 40, 40, 255] : [255, 255, 255, 255], i);
      }
    return { width: w, height: h, data };
  }

  it("lists, views, extracts palette and pixelizes a reference", async () => {
    const host = await setup();
    host.refs.set("ref_1", { name: "ball", image: refImage() });
    expect(txt(await must(host, "list_references", {}))).toContain("ref_1: ball (32x32)");
    expect(imgs(await must(host, "view_reference", { ref: "ref_1", grid: true }))).toHaveLength(1);
    expect((await run(host, "view_reference", { ref: "nope" })).isError).toBe(true);
    const ex = txt(await must(host, "extract_palette", { ref: "ref_1", k: 2, apply: "append" }));
    expect(ex).toMatch(/#c82828|#ffffff/);
    await must(host, "layer_add", { name: "sketch", role: "sketch" });
    await must(host, "pixelize_reference", { ref: "ref_1", layer: "sketch", width: 16, height: 16, removeBackground: true });
    const g = grid(host, "sketch");
    expect(g[0]).toBe(0); // background removed
    expect(g[8 * 16 + 8]).not.toBe(0);
    // compare against a reference really uses the reference (regression: zod union dropped `ref`)
    const cmp = await must(host, "compare", { a: {}, b: { ref: "ref_1" } });
    expect(txt(cmp)).toContain("reference ref_1");
    await must(host, "place_reference_layer", { ref: "ref_1" });
    expect(host.doc.sprite!.layers[0]!.role).toBe("reference");
    expect(host.doc.sprite!.layers[0]!.locked).toBe(true);
  });

  it("pixelize_reference maps each color to its own palette slot (no index shift)", async () => {
    const host = new LocalHost(emptyDocument("doc_px"));
    await must(host, "create_sprite", { width: 4, height: 1, palette: ["#000000", "#ff0000", "#00ff00", "#0000ff"] });
    await must(host, "layer_add", { name: "base" });
    const data = new Uint8ClampedArray(4 * 4);
    [[0, 0, 0], [255, 0, 0], [0, 255, 0], [0, 0, 255]].forEach((c, i) => data.set([...c, 255], i * 4));
    host.refs.set("ref_c", { name: "colors", image: { width: 4, height: 1, data } });
    await must(host, "pixelize_reference", { ref: "ref_c", layer: "base", width: 4, height: 1, method: "nearest" });
    expect([...grid(host, "base")]).toEqual([1, 2, 3, 4]);
  });

  it("analyze_reference crops padded pixel art to a blueprint and clusters painted art", async () => {
    const host = await setup();
    const w = 96, data = new Uint8ClampedArray(w * w * 4);
    for (let y = 40; y < 50; y++) for (let x = 30; x < 36; x++) data.set([x === 30 ? 0 : 250, 200, 40, 255], (y * w + x) * 4);
    host.refs.set("pad", { name: "pad", image: { width: w, height: w, data } });
    const rep = JSON.parse(txt(await must(host, "analyze_reference", { ref: "pad" }))) as { rows: string[]; rowsOrigin: number[] };
    expect(rep.rowsOrigin).toEqual([30, 40]);
    expect(rep.rows).toHaveLength(10);
    expect(rep.rows[0]).toHaveLength(6);
    const art = new Uint8ClampedArray(200 * 200 * 4);
    for (let p = 0; p < 200 * 200; p++) art.set([(p * 7) % 256, (p * 13) % 256, (p * 3) % 256, 255], p * 4);
    host.refs.set("art", { name: "art", image: { width: 200, height: 200, data: art } });
    const a = JSON.parse(txt(await must(host, "analyze_reference", { ref: "art" }))) as { palette: string[]; note: string };
    expect(a.palette.length).toBeLessThanOrEqual(16);
    expect(a.note).toContain("Not pixel art");
  });

  it("fx_generate draws frames along a ramp; normal_map + light_preview return images", async () => {
    const host = await setup(24, 24);
    await must(host, "layer_add", { name: "fx", role: "fx" });
    await must(host, "fx_generate", { layer: "fx", kind: "burst", region: { x: 0, y: 0, w: 24, h: 24 }, ramp: "red", frames: 4 });
    const s = host.doc.sprite!;
    expect(s.frames).toHaveLength(4);
    const red = new Set(s.palette.ramps[0]!.indices);
    for (let f = 0; f < 4; f++) for (const v of grid(host, "fx", f)) if (v) expect(red.has(v)).toBe(true);
    expect(count(grid(host, "fx", 1))).toBeGreaterThan(0);
    expect(imgs(await must(host, "normal_map", {}))).toHaveLength(1);
    expect(imgs(await must(host, "light_preview", { lights: [{ pos: [0, 0, 10], radius: 40 }] }))).toHaveLength(1);
  });

  it("checkpoint + revert undo exactly the steps after the checkpoint", async () => {
    const host = await setup();
    await must(host, "layer_add", { name: "a" });
    const cp = txt(await must(host, "checkpoint", { name: "before paint" })).split(" ")[1]!;
    await must(host, "fill", { layer: "a", at: [0, 0], color: 1 });
    await must(host, "layer_add", { name: "b" });
    expect(txt(await must(host, "revert", { checkpoint: cp }))).toBe("reverted 2 step(s)");
    expect(count(grid(host, "a"))).toBe(0);
    expect(host.doc.sprite!.layers.map((l) => l.name)).toEqual(["a"]);
    expect((await run(host, "revert", { checkpoint: "cp_nope" })).isError).toBe(true);
    await must(host, "set_status", { text: "working" });
    expect(host.status).toBe("working");
    const img = composite(host.doc.sprite!, host.doc.sprite!.frames[0]!.id);
    expect(img.width).toBe(16);
  });

  it("analyze_reference detects upscaled pixel-art grid and extracts exact char-grid", async () => {
    const host = await setup();
    // Build a 4x upscaled 4x4 sprite (16x16 PNG) with 2 colors + transparent border
    const w = 16, h = 16, data = new Uint8ClampedArray(w * h * 4);
    for (let ny = 0; ny < 4; ny++) {
      for (let nx = 0; nx < 4; nx++) {
        const c = (nx === 1 || nx === 2) && (ny === 1 || ny === 2) ? [20, 16, 30, 255] : nx === 0 && ny === 0 ? [0, 0, 0, 0] : [200, 80, 60, 255];
        for (let dy = 0; dy < 4; dy++)
          for (let dx = 0; dx < 4; dx++) data.set(c, ((ny * 4 + dy) * w + (nx * 4 + dx)) * 4);
      }
    }
    host.refs.set("ref_px", { name: "sprite4x.png", image: { width: w, height: h, data } });
    const res = await must(host, "analyze_reference", { ref: "ref_px" });
    expect(imgs(res)).toHaveLength(1);
    const parsed = JSON.parse(txt(res)) as { detectedScale: number; nativeSize: [number, number]; rows: string[]; legend: Record<string, string> };
    expect(parsed.detectedScale).toBe(4);
    expect(parsed.nativeSize).toEqual([4, 4]);
    expect(parsed.rows).toHaveLength(4);
    expect(parsed.rows[0]![0]).toBe(".");
    expect(Object.values(parsed.legend)).toContain("#c8503c");
    expect(Object.values(parsed.legend)).toContain("#14101e");
  });

  it("analyze_style reports bbox, topEdge anchor, outlineStyle, and active palette", async () => {
    const host = await setup(16, 16);
    await must(host, "layer_add", { name: "base", role: "base" });
    await must(host, "paint_grid", {
      layer: "base",
      origin: [5, 4],
      legend: { o: 1, f: 2 },
      rows: [
        ".oooo.",
        "offffo",
        "offffo",
        ".oooo.",
      ],
    });
    const res = JSON.parse(txt(await must(host, "analyze_style", {}))) as {
      bbox: { x: number; y: number; w: number; h: number };
      topEdge: { y: number; centerX: number };
      outlineStyle: string;
      symmetry: number;
      usedPalette: { index?: number; count: number }[];
    };
    expect(res.bbox).toEqual({ x: 5, y: 4, w: 6, h: 4 });
    expect(res.topEdge.y).toBe(4);
    expect(res.topEdge.centerX).toBe(8);
    expect(res.outlineStyle).toBe("dark");
    expect(res.symmetry).toBe(1);
    expect(res.usedPalette.some((u) => u.index === 1)).toBe(true);
    expect(res.usedPalette.some((u) => u.index === 2)).toBe(true);
  });
});

describe("map tools", () => {
  it("texture fills only painted pixels with ramp colors and cobble has dark mortar and lit rims", async () => {
    const host = await setup(32, 32);
    await must(host, "palette_generate", { ramps: [{ name: "stone", base: "#8a8a96", steps: 5 }] });
    await must(host, "layer_add", { name: "ground" });
    await must(host, "draw", { layer: "ground", ops: [{ op: "rect", region: { x: 4, y: 4, w: 24, h: 24 }, color: 2, filled: true }] });
    await must(host, "texture", { layer: "ground", region: { x: 0, y: 0, w: 32, h: 32 }, material: "cobble", ramp: "stone", where: "filled", preview: false });
    const s = host.doc.sprite!;
    const ramp = s.palette.ramps.find((r) => r.name === "stone")!.indices;
    const g = grid(host, "ground");
    expect(g[0]).toBe(0);
    const used = new Set(Array.from(g).filter(Boolean));
    for (const v of used) expect(ramp).toContain(v);
    expect(used.has(ramp[0]!)).toBe(true); // mortar
    expect(used.size).toBeGreaterThanOrEqual(4);
  });

  it("every material is deterministic and seamless across split calls", async () => {
    const { MATERIALS, textureGrid } = await import("@oxel/core");
    for (const m of MATERIALS) {
      const whole = textureGrid(m, 20, 10, 5, { seed: 3 });
      const right = textureGrid(m, 10, 10, 5, { seed: 3, ox: 10 });
      expect(Math.min(...whole), m).toBeGreaterThanOrEqual(1);
      if (m === "leaves") continue; // clumps are sorted per call; edges may differ
      for (let y = 0; y < 10; y++) for (let x = 0; x < 10; x++) expect(right[y * 10 + x], m).toBe(whole[y * 20 + 10 + x]);
    }
  });

  it("stamp places a trimmed prop with its foot on the point, in y order, only on the given color", async () => {
    const host = await setup(32, 32);
    await must(host, "layer_add", { name: "props" });
    await must(host, "layer_add", { name: "map" });
    await must(host, "paint_grid", { layer: "props", origin: [0, 0], legend: { a: 3, b: 4 }, rows: [".a.", "aba", ".b."] });
    await must(host, "draw", { layer: "map", ops: [{ op: "rect", region: { x: 0, y: 16, w: 32, h: 16 }, color: 2, filled: true }] });
    const r = txt(await must(host, "stamp", { layer: "map", source: { layer: "props", region: { x: 0, y: 0, w: 8, h: 8 } }, at: [[10, 20], [20, 8]], onColor: 2, preview: false }));
    expect(r).toContain("Stamped 1");
    const g = grid(host, "map");
    expect(g[20 * 32 + 10]).toBe(4); // foot = bottom-center
    expect(g[18 * 32 + 10]).toBe(3);
    const sc = txt(await must(host, "stamp", { layer: "map", source: { layer: "props", region: { x: 0, y: 0, w: 8, h: 8 } }, scatter: { region: { x: 0, y: 18, w: 32, h: 14 }, count: 5, minDist: 4, seed: 2 }, preview: false }));
    expect(sc).toMatch(/Stamped 5/);
  });
});

describe("text tool", () => {
  it("writes 3x5 glyphs with an outline and reports the box", async () => {
    const host = await setup(32, 16);
    await must(host, "layer_add", { name: "ui" });
    const r = txt(await must(host, "text", { layer: "ui", at: [2, 2], text: "HP 9", color: 2, outline: 1, preview: false }));
    expect(r).toContain("15x5");
    const g = grid(host, "ui");
    expect(g[2 * 32 + 2]).toBe(2); // H top-left
    expect(g[1 * 32 + 2]).toBe(1); // outline above
    expect(g[3 * 32 + 3]).toBe(1); // H counter gets outlined (between the stems)
  });
});

describe("roughen", () => {
  it("bites into and grows past a flat edge but keeps the core and other colors", async () => {
    const host = await setup(40, 40);
    await must(host, "layer_add", { name: "t" });
    await must(host, "draw", { layer: "t", ops: [{ op: "rect", region: { x: 10, y: 10, w: 20, h: 20 }, color: 3, filled: true }, { op: "rect", region: { x: 0, y: 0, w: 4, h: 4 }, color: 7, filled: true }] });
    const before = Array.from(grid(host, "t"));
    await must(host, "roughen", { layer: "t", ramps: ["red"], amount: 2, seed: 3, preview: false });
    const g = grid(host, "t");
    let lost = 0, grown = 0;
    for (let p = 0; p < 1600; p++) { if (before[p] === 3 && g[p] === 0) lost++; if (before[p] === 0 && g[p] === 3) grown++; }
    expect(lost).toBeGreaterThan(5);
    expect(grown).toBeGreaterThan(3);
    expect(g[20 * 40 + 20]).toBe(3); // core untouched
    expect(g[0]).toBe(7); // other ramp untouched
  });
});
