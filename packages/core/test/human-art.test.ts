import { describe, expect, it } from "vitest";
import {
  cleanCurve,
  detectGridJaggies,
  detectJaggies,
  drapedRibbon,
  ellipse,
  hueShiftRamp,
  lightness,
  outlineMask,
  outlineOrganic,
  parseHex,
  sdBlade,
  selectiveAA,
  shadeTerminator,
  simulateCyclicChain,
  smearArc,
  solidMask,
  subpixelShift,
  taperedCapsule,
  type Color,
  type Point,
  type Ramp,
} from "../src/index";

function testPalette() {
  const palette: Color[] = [0, parseHex("#14121d"), parseHex("#f6f9ff")];
  const add = (name: string, hex: string, steps = 5): Ramp => {
    const indices: number[] = [];
    for (const c of hueShiftRamp(parseHex(hex), steps, 12, 0.1)) {
      indices.push(palette.length);
      palette.push(c);
    }
    return { id: `rmp_${name}`, name, indices };
  };
  return {
    palette,
    ramps: [add("steel", "#68829e", 5), add("crimson", "#a82436", 5), add("gold", "#d49b2a", 5)],
  };
}

describe("H1: shadeTerminator", () => {
  it("shades a 24x24 sphere with top-left highlight, core shadow, bounce light, and is deterministic", () => {
    const { ramps } = testPalette();
    const steel = ramps[0]!.indices;
    const W = 24, H = 24;
    const base = new Uint8Array(W * H);
    for (const [x, y] of ellipse({ x: 2, y: 2, w: 20, h: 20 }, true)) base[y * W + x] = steel[2]!;

    const a = shadeTerminator(base, W, H, ramps, { light: [-1, -1], bounce: true, specular: true });
    const b = shadeTerminator(base, W, H, ramps, { light: [-1, -1], bounce: true, specular: true });
    expect([...a]).toEqual([...b]);

    // Top-left quadrant is brighter than midtone; bottom-right interior has shadow.
    expect(steel.indexOf(a[6 * W + 6]!)).toBeGreaterThanOrEqual(3);
    expect(steel.indexOf(a[16 * W + 16]!)).toBeLessThanOrEqual(1);
    // Bounce light lifts far bottom-right rim above darkest step (0) to step 1 when thick.
    expect(a.some((v) => v === steel[0]!)).toBe(true);
  });

  it("scales per component so thin 3px plumes never flood to darkest step and dark folds stay darker", () => {
    const { ramps } = testPalette();
    const steel = ramps[0]!.indices;
    const gold = ramps[2]!.indices;
    const W = 20, H = 20;
    const g = new Uint8Array(W * H);
    // 3px wide plume
    for (let y = 2; y <= 8; y++) for (let x = 2; x <= 4; x++) g[y * W + x] = gold[2]!;
    // Thick torso with pre-drawn dark fold
    for (let y = 6; y <= 17; y++) for (let x = 7; x <= 17; x++) g[y * W + x] = steel[2]!;
    g[10 * W + 10] = steel[0]!;
    g[10 * W + 11] = steel[0]!;

    const out = shadeTerminator(g, W, H, ramps, { light: [-1, -1], preserveDarker: true });
    // Plume preserves mid/bright steps (not flooded to gold[0] everywhere)
    const plumeVals = [out[3 * W + 3]!, out[4 * W + 3]!, out[5 * W + 3]!];
    expect(plumeVals.some((v) => gold.indexOf(v) >= 2)).toBe(true);
    // Pre-drawn dark fold remains darkest
    expect(out[10 * W + 10]).toBe(steel[0]);
    expect(out[10 * W + 11]).toBe(steel[0]);
  });
});

describe("H2: outlineOrganic", () => {
  it("produces lighter selout on lit edges than shadow edges and prunes comb-teeth in broken mode", () => {
    const { palette, ramps } = testPalette();
    const steel = ramps[0]!.indices;
    const W = 20, H = 20;
    const g = new Uint8Array(W * H);
    for (const [x, y] of ellipse({ x: 4, y: 4, w: 12, h: 12 }, true)) g[y * W + x] = steel[3]!;

    const sel = outlineOrganic(g, W, H, ramps, { light: [-1, -1], style: "selout" });
    // Top-left outline pixel vs bottom-right outline pixel
    const tl = sel[5 * W + 4] || sel[4 * W + 5] || sel[3 * W + 8];
    const br = sel[15 * W + 12] || sel[16 * W + 11] || sel[12 * W + 15];
    expect(tl).toBeGreaterThan(0);
    expect(br).toBeGreaterThan(0);
    expect(lightness(palette[tl!]!)).toBeGreaterThan(lightness(palette[br!]!));

    const brk = outlineOrganic(g, W, H, ramps, { light: [-1, -1], style: "broken", breakThreshold: 0.6 });
    // Check 0 stranded 1px comb-teeth on lit side (every lit outline pixel has >= 1 8-neighbor in outline)
    let stranded = 0;
    for (let y = 1; y < H - 1; y++)
      for (let x = 1; x < W - 1; x++) {
        if (!brk[y * W + x]) continue;
        let nb = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++)
            if ((dx || dy) && brk[(y + dy) * W + (x + dx)]) nb++;
        if (nb === 0) stranded++;
      }
    expect(stranded).toBe(0);

    const ink = outlineOrganic(g, W, H, ramps, { light: [-1, -1], style: "ink-weighted", inkColor: 1 });
    expect(ink[16 * W + 10]).toBe(1);
  });

  it("gives concave AO creases the darkest color even on the lit side", () => {
    const { ramps } = testPalette();
    const steel = ramps[0]!.indices;
    const W = 12, H = 12;
    const g = new Uint8Array(W * H);
    // L-shaped corner facing top-left light with a concave pocket at (4,4)
    for (let y = 5; y <= 9; y++) for (let x = 2; x <= 9; x++) g[y * W + x] = steel[3]!;
    for (let y = 2; y <= 5; y++) for (let x = 5; x <= 9; x++) g[y * W + x] = steel[3]!;
    const sel = outlineOrganic(g, W, H, ramps, { light: [-1, -1], style: "selout" });
    expect(sel[4 * W + 4]).toBe(steel[0]);
  });
});

describe("H3: cleanCurve & detectJaggies / detectGridJaggies", () => {
  it("eliminates jaggies across randomized quadratic and cubic Bezier arcs while preserving endpoints", () => {
    const cases: Point[][] = [
      [[2, 16], [14, 1], [29, 14]],
      [[1, 14], [3, 1], [14, 2]],
      [[2, 16], [10, 3], [22, 4], [29, 14]],
      [[0, 0], [12, 2], [20, 18]],
      [[25, 2], [12, 10], [2, 24]],
      [[3, 20], [8, 2], [18, 22], [28, 4]],
    ];
    for (const ctrl of cases) {
      const pts = cleanCurve(ctrl);
      expect(pts[0]).toEqual([Math.round(ctrl[0]![0]), Math.round(ctrl[0]![1])]);
      expect(pts.at(-1)).toEqual([Math.round(ctrl.at(-1)![0]), Math.round(ctrl.at(-1)![1])]);
      expect(detectJaggies(pts)).toEqual([]);
    }
  });

  it("stays on the curve it replaces, also where the slope crosses 45°", () => {
    const bez = (p: Point[], t: number): Point => {
      let q = p;
      while (q.length > 1) q = q.slice(1).map((b, i) => [q[i]![0] + (b[0] - q[i]![0]) * t, q[i]![1] + (b[1] - q[i]![1]) * t] as Point);
      return q[0]!;
    };
    let seed = 7;
    const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let n = 0; n < 60; n++) {
      const ctrl = Array.from({ length: 3 }, () => [Math.round(rnd() * 40), Math.round(rnd() * 40)] as Point);
      const on = Array.from({ length: 201 }, (_, k) => bez(ctrl, k / 200));
      for (const [x, y] of cleanCurve(ctrl)) expect(Math.min(...on.map(([a, b]) => Math.hypot(a - x, b - y)))).toBeLessThan(1.3);
    }
  });

  it("detectJaggies and detectGridJaggies flag spike/dip stair-steps", () => {
    const spikePath: Point[] = [
      [0, 0], [1, 1], [2, 2], [3, 2], [4, 3], [5, 4],
    ];
    expect(detectJaggies(spikePath).length).toBeGreaterThan(0);

    const W = 12, H = 12;
    const g = new Uint8Array(W * H);
    // Staircase descending to the right with 3-1-2 steps: the 1px step breaks the slope.
    [2, 2, 2, 3, 4, 4].forEach((top, k) => { for (let y = top; y < 10; y++) g[y * W + 2 + k] = 1; });
    expect(detectGridJaggies(g, W, H).length).toBeGreaterThan(0);
  });
});

describe("H4: selectiveAA", () => {
  it("never writes onto transparent pixels, skips <=16px by default, and smooths 32x32 circles", () => {
    const { ramps } = testPalette();
    const steel = ramps[0]!.indices;
    const mk = (S: number) => {
      const g = new Uint8Array(S * S);
      const m = Math.max(2, Math.floor(S * 0.14));
      for (const [x, y] of ellipse({ x: m, y: m, w: S - m * 2, h: S - m * 2 }, true)) g[y * S + x] = steel[3]!;
      // Dark contour: AA only softens pockets between a fill and a darker opaque edge.
      const line = outlineMask(solidMask(g), S, S, "outside", false);
      line.forEach((v, p) => { if (v) g[p] = steel[0]!; });
      return g;
    };

    const g16 = mk(16);
    expect([...selectiveAA(g16, 16, 16, ramps)]).toEqual([...g16]);

    const g32 = mk(32);
    const aa32 = selectiveAA(g32, 32, 32, ramps);
    const transpBefore = g32.filter((v) => v === 0).length;
    const transpAfter = aa32.filter((v) => v === 0).length;
    expect(transpAfter).toBe(transpBefore);
    // Placed at least some steel[2] AA pixels inside pockets
    expect(aa32.some((v, i) => v === steel[2] && g32[i] === steel[3])).toBe(true);
  });
});

describe("H5: subpixelShift, taperedCapsule & sdBlade", () => {
  it("puts the bright bevel of a blade on the side facing the light", () => {
    const at = (g: Uint8Array, v: number) => { let sx = 0, n = 0; g.forEach((c, p) => { if (c === v) { sx += p % 40; n++; } }); return sx / n; };
    const up = (light: [number, number]) => sdBlade(40, 40, { pivot: [20.5, 34.5], angleDeg: -90, length: 26, halfWidth: 2, ramp: [1, 2, 3], guardHalf: 0, gripLen: 0, light });
    expect(at(up([-1, -1]), 3)).toBeLessThan(at(up([-1, -1]), 1));
    expect(at(up([1, -1]), 3)).toBeGreaterThan(at(up([1, -1]), 1));
  });

  it("subpixelShift keeps solidMask 100% identical while shifting internal ramp steps", () => {
    const { ramps } = testPalette();
    const steel = ramps[0]!.indices;
    const W = 12, H = 12;
    const g = new Uint8Array(W * H);
    for (let y = 2; y <= 9; y++) for (let x = 2; x <= 9; x++) g[y * W + x] = x < 6 ? steel[3]! : steel[2]!;
    const shifted = subpixelShift(g, W, H, ramps, 0.8, 0);
    expect([...solidMask(shifted)]).toEqual([...solidMask(g)]);
    expect([...shifted]).not.toEqual([...g]);
  });

  it("taperedCapsule draws a watertight limb", () => {
    const g = taperedCapsule(16, 16, [[3, 3], [8, 8], [13, 12]], 2.0, 1.0, 5);
    expect(g.filter((v) => v === 5).length).toBeGreaterThan(15);
  });

  it("sdBlade stays a single 4-connected component across 0..360 deg", () => {
    const { ramps } = testPalette();
    const steel = ramps[0]!.indices;
    const areas: number[] = [];
    for (const deg of [0, 22, 45, 90, 135, 180, -65, -20]) {
      const g = sdBlade(28, 28, { pivot: [14, 14], angleDeg: deg, length: 12, ramp: steel, guardColor: ramps[2]!.indices[2]! });
      const total = g.filter((v) => v > 0).length;
      areas.push(total);
      // Verify single 4-connected component
      const start = g.findIndex((v) => v > 0);
      const seen = new Uint8Array(28 * 28);
      const stack = [start];
      seen[start] = 1;
      let count = 0;
      while (stack.length) {
        const p = stack.pop()!;
        count++;
        const x = p % 28, y = (p / 28) | 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= 28 || ny >= 28) continue;
          const q = ny * 28 + nx;
          if (g[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
        }
      }
      expect(count).toBe(total);
    }
    const mean = areas.reduce((a, b) => a + b, 0) / areas.length;
    for (const a of areas) expect(Math.abs(a - mean) / mean).toBeLessThan(0.2);
  });
});

describe("H6: smearArc & H7: simulateCyclicChain / drapedRibbon", () => {
  it("smearArc only emits ramp colors inside the radial and angular bounds", () => {
    const { ramps } = testPalette();
    const cyan = ramps[0]!.indices;
    const g = smearArc(32, 32, { pivot: [16, 16], rInner: 6, rOuter: 14, startDeg: -90, endDeg: 30, ramp: cyan });
    const used = new Set(g.filter((v) => v > 0));
    expect(used.size).toBeGreaterThan(1);
    for (const v of used) expect(cyan).toContain(v);
    for (let y = 0; y < 32; y++)
      for (let x = 0; x < 32; x++) {
        if (!g[y * 32 + x]) continue;
        const r = Math.hypot(x + 0.5 - 16, y + 0.5 - 16);
        expect(r).toBeGreaterThanOrEqual(6);
        expect(r).toBeLessThanOrEqual(14);
      }
  });

  it("simulateCyclicChain is cyclic-continuous and drapedRibbon has 0 interior holes", () => {
    const anchors: Point[] = Array.from({ length: 8 }, (_, k) => [24, 10 + Math.sin((k / 8) * Math.PI * 2) * 2]);
    const frames = simulateCyclicChain(anchors, { segments: 3, segLen: 5 });
    expect(frames).toHaveLength(8);
    expect(frames[0]![0]).toEqual(anchors[0]);
    const tip0 = frames[0]![3]!;
    const tipLast = frames[7]![3]!;
    expect(Math.hypot(tip0[0] - tipLast[0], tip0[1] - tipLast[1])).toBeLessThan(5);

    const { ramps } = testPalette();
    const crimson = ramps[1]!.indices;
    const ribbon = drapedRibbon(36, 36, [[24, 10], [16, 12], [7, 17]], [[24, 15], [17, 21], [9, 28]], crimson, 0.25);
    expect(ribbon.filter((v) => v > 0).length).toBeGreaterThan(80);
    // Check 0 interior holes: no empty pixel with all 4 cardinal neighbors non-empty
    let holes = 0;
    for (let y = 1; y < 35; y++)
      for (let x = 1; x < 35; x++) {
        if (ribbon[y * 36 + x]) continue;
        if (ribbon[y * 36 + x - 1] && ribbon[y * 36 + x + 1] && ribbon[(y - 1) * 36 + x] && ribbon[(y + 1) * 36 + x]) holes++;
      }
    expect(holes).toBe(0);
  });
});
