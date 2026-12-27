import { celKey, emptyDocument, readRegion, resolveCel, spriteRegion } from "@oxel/core";
import { describe, expect, it } from "vitest";
import { allTools, evalSafeExpr, executeTool, LocalHost, type ToolResult } from "../src/index";

const run = (host: LocalHost, name: string, input: unknown) => executeTool(allTools, host, name, input);
const txt = (r: ToolResult) => r.content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("\n");
async function must(host: LocalHost, name: string, input: unknown) {
  const r = await run(host, name, input);
  if (r.isError) throw new Error(`${name} failed: ${txt(r)}`);
  return r;
}
const grid = (host: LocalHost, layer: string, f = 0) => {
  const s = host.doc.sprite!;
  return readRegion(s, resolveCel(s, celKey(s.layers.find((x) => x.name === layer)!.id, s.frames[f]!.id)), spriteRegion(s));
};
const count = (g: ArrayLike<number>) => Array.from(g).filter(Boolean).length;

const SETUP = [
  { op: "create_sprite", width: 32, height: 32, palette: ["#14121d"] },
  { op: "palette_generate", ramps: [{ name: "steel", base: "#7a8aa8", steps: 5 }, { name: "red", base: "#b03040", steps: 5 }] },
  { op: "layer_add", name: "body" },
  { op: "layer_add", name: "line" },
];
async function setup() {
  const host = new LocalHost(emptyDocument("doc_h"));
  await must(host, "run_pixel_script", { steps: SETUP, preview: "none" });
  return host;
}
const ramp = (host: LocalHost, name: string) => host.doc.sprite!.palette.ramps.find((r) => r.name === name)!.indices;

describe("run_pixel_script", () => {
  it("builds a sprite with loops, expressions and mirroring in one undo step", async () => {
    const host = await setup();
    let applies = 0;
    const apply = host.apply.bind(host);
    host.apply = (cmds, label) => { applies++; apply(cmds, label); };
    await must(host, "run_pixel_script", {
      vars: { cx: 10 },
      steps: [{ op: "repeat", count: 3, body: [{ op: "px", layer: "body", at: [["=cx + i * 2", 5]], color: 1, mirror: "x" }] }],
      preview: "none",
    });
    expect([10, 12, 14, 21, 19, 17].map((x) => grid(host, "body")[5 * 32 + x])).toEqual([1, 1, 1, 1, 1, 1]);
    expect(applies).toBe(1);
  });

  it("changes nothing when any step fails", async () => {
    const host = await setup();
    const before = JSON.stringify(host.doc.sprite!.layers.map((l) => l.name)) + host.doc.version;
    const r = await run(host, "run_pixel_script", { steps: [{ op: "layer_add", name: "x" }, { op: "rect", layer: "ghost", region: { x: 0, y: 0, w: 2, h: 2 }, color: 1 }] });
    expect(r.isError).toBe(true);
    expect(txt(r)).toContain("steps[1]");
    expect(JSON.stringify(host.doc.sprite!.layers.map((l) => l.name)) + host.doc.version).toBe(before);
  });

  it("rejects code, runaway loops and unknown ops", async () => {
    const host = await setup();
    for (const e of ["constructor", "a.b", "alert(1)", "1/0", "x[0]"]) expect(() => evalSafeExpr(e, {})).toThrow();
    const px = { op: "px", layer: "body", at: [[0, 0]], color: 1 };
    expect((await run(host, "run_pixel_script", { steps: [{ op: "repeat", count: 100000, body: [px] }] })).isError).toBe(true);
    expect((await run(host, "run_pixel_script", { steps: [{ op: "repeat", count: 500, body: [{ op: "repeat", count: 500, var: "j", body: [px] }] }] })).isError).toBe(true);
    expect(txt(await run(host, "run_pixel_script", { steps: [{ op: "export_file" }] }))).toContain("Unknown script op");
    expect(count(grid(host, "body"))).toBe(0);
  });
});

describe("hand-drawn techniques in tools", () => {
  it("draws capsule, blade, clean curve, smear and ribbon with ramp colors only", async () => {
    for (const step of [
      { op: "capsule", spine: [[8, 6], [11, 14], [8, 24]], r: [3, 1.5], color: 3 },
      { op: "blade", pivot: [8, 24], angle: -45, length: 18, ramp: "steel" },
      { op: "clean_curve", points: [[2, 20], [14, 2], [29, 18]], color: 4 },
      { op: "smear_arc", pivot: [14, 16], rInner: 6, rOuter: 13, startDeg: -100, endDeg: 30, ramp: "steel" },
      { op: "draped_ribbon", top: [[6, 6], [14, 8], [22, 6]], bottom: [[5, 18], [14, 22], [24, 18]], ramp: "steel" },
    ]) {
      const host = await setup();
      const { op, ...rest } = step;
      await must(host, "run_pixel_script", { steps: [{ op, layer: "body", ...rest }], preview: "none" });
      const viaScript = [...grid(host, "body")];
      expect(count(viaScript), op).toBeGreaterThan(10);
      const direct = await setup();
      await must(direct, "draw", { layer: "body", ops: [step] });
      expect([...grid(direct, "body")], op).toEqual(viaScript);
      if ("ramp" in step) for (const v of viaScript) if (v) expect(ramp(host, "steel")).toContain(v);
    }
  });

  it("terminator shading lights the top-left and never invents colors", async () => {
    const host = await setup();
    const steel = ramp(host, "steel");
    await must(host, "draw", { layer: "body", ops: [{ op: "ellipse", region: { x: 6, y: 6, w: 20, h: 20 }, color: steel[2], filled: true }] });
    await must(host, "shade", { source: ["body"], target: "body", method: "terminator" });
    const g = grid(host, "body");
    expect(steel.indexOf(g[11 * 32 + 11]!)).toBeGreaterThan(steel.indexOf(g[21 * 32 + 21]!));
    for (const v of g) if (v) expect(steel).toContain(v);
  });

  it("outline styles follow the light and validate their inputs", async () => {
    const host = await setup();
    const steel = ramp(host, "steel");
    await must(host, "draw", { layer: "body", ops: [{ op: "ellipse", region: { x: 6, y: 6, w: 20, h: 20 }, color: steel[3], filled: true }] });
    const line = async (extra: object) => {
      await must(host, "auto_outline", { source: ["body"], target: "line", clearTarget: true, ...extra });
      return grid(host, "line");
    };
    const full = count(await line({ style: "selout" }));
    expect(count(await line({ style: "broken" }))).toBeLessThan(full);
    const ink = await line({ style: "ink-weighted", color: 1 });
    expect(ink[26 * 32 + 16]).toBe(1);
    expect(steel).toContain(ink[5 * 32 + 14]);
    expect((await run(host, "auto_outline", { source: ["body"], target: "line", style: "ink-weighted" })).isError).toBe(true);
    expect((await run(host, "auto_outline", { source: ["body"], target: "line", style: "broken", mode: "inside" })).isError).toBe(true);
  });

  it("cleanup rule aa is opt-in and leaves the silhouette alone", async () => {
    const host = await setup();
    const steel = ramp(host, "steel");
    await must(host, "draw", { layer: "body", ops: [{ op: "ellipse", region: { x: 2, y: 2, w: 28, h: 28 }, color: steel[0], filled: true }, { op: "ellipse", region: { x: 3, y: 3, w: 26, h: 26 }, color: steel[3], filled: true }] });
    const px = count(grid(host, "body"));
    await must(host, "cleanup", { layer: "body" });
    expect(grid(host, "body")).not.toContain(steel[2]);
    expect(txt(await must(host, "cleanup", { layer: "body", rules: ["aa"] }))).toContain("aa softened");
    expect(grid(host, "body")).toContain(steel[2]);
    expect(count(grid(host, "body"))).toBe(px);
  });

  it("follow_chain stays pinned to a rig part and refuses rig layers", async () => {
    const host = await setup();
    await must(host, "run_pixel_script", {
      preview: "none",
      steps: [
        { op: "layer_add", name: "cape" },
        { op: "rect", layer: "body", region: { x: 16, y: 8, w: 6, h: 18 }, color: 3, filled: true },
        { op: "rig_define", parts: [{ name: "body", layer: "body", pivot: [19, 25] }] },
        { op: "motion_template", template: "walk8", parts: { body: "body" } },
        { op: "rig_bake", groundLock: true },
        { op: "follow_chain", layer: "cape", tag: "walk", anchor: { part: "body", at: [16, 9] }, ramp: "red", length: 12, edge: [5, 0] },
      ],
    });
    const red = ramp(host, "red");
    for (let f = 1; f <= 8; f++) {
      const top = (g: ArrayLike<number>) => Math.floor(Array.from(g).findIndex(Boolean) / 32);
      expect(count(grid(host, "cape", f))).toBeGreaterThan(20);
      // attached 1px below the shoulder line, whatever the bob of this frame
      expect(Math.abs(top(grid(host, "cape", f)) - top(grid(host, "body", f)))).toBeLessThanOrEqual(2);
      for (const v of grid(host, "cape", f)) if (v) expect(red).toContain(v);
    }
    expect(count(grid(host, "cape", 0))).toBe(0);
    expect(txt(await run(host, "follow_chain", { layer: "body", tag: "walk", anchor: { part: "body", at: [16, 9] }, ramp: "red", length: 12 }))).toContain("rig part");
    expect((await run(host, "follow_chain", { layer: "cape", tag: "walk", anchors: [[1, 1]], ramp: "red", length: 12 })).isError).toBe(true);
  });

  it("subpixel motion and antiBoil keep the silhouette", async () => {
    const host = await setup();
    const steel = ramp(host, "steel");
    await must(host, "draw", { layer: "body", ops: [{ op: "rect", region: { x: 8, y: 8, w: 8, h: 12 }, color: steel[3], filled: true }, { op: "rect", region: { x: 12, y: 8, w: 4, h: 12 }, color: steel[1], filled: true }] });
    await must(host, "rig_define", { parts: [{ name: "body", layer: "body", pivot: [12, 19] }] });
    await must(host, "frame_add", { count: 1 });
    await must(host, "rig_pose", { frames: [1], poses: { body: { rot: 5 } } });
    const mask = (g: ArrayLike<number>) => Array.from(g, (v) => (v ? 1 : 0));
    await must(host, "rig_bake", { antiBoil: "subpixel" });
    expect(mask(grid(host, "body", 1))).toEqual(mask(grid(host, "body", 0)));
    expect([...grid(host, "body", 1)]).not.toEqual([...grid(host, "body", 0)]);
    await must(host, "subpixel_shift", { layer: "body", shift: [1, 0] });
    expect(mask(grid(host, "body", 0))).toEqual(mask(grid(host, "body", 1)));
  });

  it("fx smear sweeps from start to end inside the region", async () => {
    const host = await setup();
    const smear = { pivot: [8, 16], rInner: 8, rOuter: 14, startDeg: -80, endDeg: 60 };
    await must(host, "fx_generate", { layer: "line", kind: "smear", region: { x: 0, y: 0, w: 32, h: 32 }, ramp: "steel", frames: 3, smear });
    const cy = (g: ArrayLike<number>) => { let n = 0, sum = 0; Array.from(g).forEach((v, p) => { if (v) { n++; sum += Math.floor(p / 32); } }); return sum / n; };
    expect(cy(grid(host, "line", 0))).toBeLessThan(cy(grid(host, "line", 2)));
    expect((await run(host, "fx_generate", { layer: "line", kind: "smear", region: { x: 0, y: 0, w: 32, h: 32 }, ramp: "steel" })).isError).toBe(true);
  });
});
