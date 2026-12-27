import { describe, expect, it } from "vitest";
import {
  aaEllipse,
  aaLine,
  applyCommand,
  celKey,
  curve,
  ellipse,
  floodMask,
  line,
  pixelPerfect,
  plotToPatch,
  polygon,
  polyline,
  readRegion,
  rect,
  resolveCel,
  rgba,
  softBrushStroke,
  type Point,
} from "../src/index";
import { addLayer, makeDoc } from "./helpers";

const key = (pts: Point[]) => new Set(pts.map(([x, y]) => `${x},${y}`));

describe("line", () => {
  it("includes both endpoints and is 8-connected", () => {
    for (const [x0, y0, x1, y1] of [[0, 0, 7, 3], [5, 5, 0, 0], [2, 9, 2, 1], [0, 0, 6, 6], [3, 1, -4, 2]] as const) {
      const pts = line(x0, y0, x1, y1);
      expect(pts[0]).toEqual([x0, y0]);
      expect(pts.at(-1)).toEqual([x1, y1]);
      for (let i = 1; i < pts.length; i++) {
        expect(Math.abs(pts[i]![0] - pts[i - 1]![0])).toBeLessThanOrEqual(1);
        expect(Math.abs(pts[i]![1] - pts[i - 1]![1])).toBeLessThanOrEqual(1);
      }
      expect(pts.length).toBe(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) + 1);
    }
  });
});

describe("pixelPerfect", () => {
  it("removes L corners", () => {
    const path: Point[] = [[0, 0], [1, 0], [1, 1], [2, 1], [2, 2]];
    expect(pixelPerfect(path)).toEqual([[0, 0], [1, 1], [2, 2]]);
  });
  it("keeps straight lines and dedupes", () => {
    expect(pixelPerfect([[0, 0], [0, 0], [1, 0], [2, 0]])).toEqual([[0, 0], [1, 0], [2, 0]]);
    expect(pixelPerfect([[1, 1]])).toEqual([[1, 1]]);
  });
});

describe("shapes", () => {
  it("rect outline vs filled", () => {
    expect(rect({ x: 0, y: 0, w: 4, h: 3 }, true)).toHaveLength(12);
    expect(rect({ x: 0, y: 0, w: 4, h: 3 }, false)).toHaveLength(10);
  });
  it("ellipse is symmetric and outline ⊂ filled", () => {
    for (const r of [{ x: 0, y: 0, w: 9, h: 9 }, { x: 2, y: 1, w: 12, h: 7 }, { x: 0, y: 0, w: 1, h: 1 }]) {
      const filled = key(ellipse(r, true));
      const outline = ellipse(r, false);
      for (const p of outline) expect(filled.has(`${p[0]},${p[1]}`)).toBe(true);
      for (const s of filled) {
        const [x, y] = s.split(",").map(Number) as [number, number];
        const mx = 2 * r.x + r.w - 1 - x, my = 2 * r.y + r.h - 1 - y;
        expect(filled.has(`${mx},${y}`)).toBe(true);
        expect(filled.has(`${x},${my}`)).toBe(true);
      }
    }
  });
  it("polygon fills a triangle including edges", () => {
    const pts = key(polygon([[0, 0], [8, 0], [0, 8]]));
    expect(pts.has("0,0")).toBe(true);
    expect(pts.has("8,0")).toBe(true);
    expect(pts.has("2,2")).toBe(true);
    expect(pts.has("7,7")).toBe(false);
  });
  it("polyline joins segments without duplicates", () => {
    expect(polyline([[0, 0], [3, 0], [3, 2]])).toEqual([[0, 0], [1, 0], [2, 0], [3, 0], [3, 1], [3, 2]]);
    expect(polyline([[4, 4]])).toEqual([[4, 4]]);
    expect(polyline([[0, 0], [2, 0], [2, 2]], true).at(-1)).toEqual([0, 0]);
  });
  it("curve hits its endpoints", () => {
    const c = curve([[0, 10], [5, 0], [10, 10]]);
    expect(c[0]).toEqual([0, 10]);
    expect(c.at(-1)).toEqual([10, 10]);
    expect(curve([[0, 0], [3, 9], [7, -2], [10, 5]]).at(-1)).toEqual([10, 5]);
    expect(curve([[1.4, 2.6]])).toEqual([[1, 3]]);
  });
});

describe("floodMask", () => {
  const w = 5, h = 4;
  // prettier-ignore
  const v = [
    0, 0, 1, 0, 0,
    0, 1, 1, 0, 0,
    1, 1, 0, 0, 1,
    0, 0, 0, 1, 0,
  ];
  it("contiguous 4-connected", () => {
    const m = floodMask(v, w, h, 0, 0);
    expect([...m].reduce((a, b) => a + b, 0)).toBe(3);
    const m2 = floodMask(v, w, h, 4, 0);
    expect(m2[2 * w + 2]).toBe(1);
    expect(m2[3 * w + 0]).toBe(1);
    expect(m2[3 * w + 4]).toBe(0);
  });
  it("global and out of bounds", () => {
    expect([...floodMask(v, w, h, 2, 0, false)].reduce((a, b) => a + b, 0)).toBe(7);
    expect([...floodMask(v, w, h, -1, 0)].every((x) => x === 0)).toBe(true);
  });
});

describe("plotToPatch", () => {
  it("clips to the sprite and returns null when nothing lands", () => {
    const doc = makeDoc(8, 8);
    expect(plotToPatch(doc.sprite!, "l", "f0", [{ points: [[-1, -1], [20, 3]], value: 1 }])).toBeNull();
    const cmd = plotToPatch(doc.sprite!, "l", "f0", [{ points: [[-2, 0], [3, 2]], value: 1 }]);
    expect(cmd).toMatchObject({ t: "cel.patch", region: { x: 0, y: 0, w: 4, h: 3 } });
    expect(plotToPatch(doc.sprite!, "l", "f0", [])).toBeNull();
  });
});

describe("softBrushStroke & AA primitives (PLAN §18.2)", () => {
  it("aaLine produces smooth fractional coverage along diagonals", () => {
    const px = aaLine(0, 0, 8, 3);
    expect(px.length).toBeGreaterThan(9);
    const hasFractional = px.some((p) => p.alpha > 0.05 && p.alpha < 0.95);
    expect(hasFractional).toBe(true);
  });

  it("aaEllipse produces anti-aliased SDF coverage", () => {
    const ring = aaEllipse(16, 16, 8, 6, false);
    const disc = aaEllipse(16, 16, 8, 6, true);
    expect(ring.some((p) => p.alpha > 0.1 && p.alpha < 0.9)).toBe(true);
    expect(disc.length).toBeGreaterThan(ring.length);
  });

  it("softBrushStroke paints soft falloff on rgba sprite with minimal dirty region", () => {
    const doc = makeDoc(32, 32, "rgba");
    const lyr = addLayer(doc, "paint");
    const { command, region } = softBrushStroke(
      doc.sprite!,
      lyr.id,
      "f0",
      [
        { x: 6, y: 16, pressure: 0.4 },
        { x: 24, y: 16, pressure: 1.0 },
      ],
      {
        size: 8,
        hardness: 0.25,
        opacity: 0.8,
        flow: 0.6,
        spacing: 0.25,
        color: rgba(242, 102, 46, 255),
      },
    );
    expect(command).not.toBeNull();
    expect(region).not.toBeNull();
    expect(region!.w).toBeLessThan(32);
    expect(region!.h).toBeLessThan(32);

    applyCommand(doc, command!);
    const px = readRegion(doc.sprite!, resolveCel(doc.sprite!, celKey(lyr.id, "f0")), region!);
    const alphas = [...px].map((v) => v & 0xff);
    // Max alpha must be capped near opacity (0.8 * 255 = 204) and edge must be soft
    expect(Math.max(...alphas)).toBeLessThanOrEqual(205);
    expect(alphas.some((a) => a > 10 && a < 180)).toBe(true);
  });
});
