import { describe, expect, it } from "vitest";
import { applyCommand, composite, regionPatch, spriteRegion } from "../src/index";
import { addLayer, makeDoc } from "./helpers";

// PLAN M1 AC: composite 256×256 × 16 layers < 15ms in Node.
describe("performance", () => {
  it("composites 256x256 with 16 full layers fast enough", () => {
    const doc = makeDoc(256, 256);
    for (let i = 0; i < 16; i++) {
      const l = addLayer(doc, `l${i}`, { opacity: i % 3 === 0 ? 0.7 : 1, blend: i % 4 === 1 ? "multiply" : "normal" });
      const px = new Uint8Array(256 * 256).map((_, j) => ((j + i) % 7 === 0 ? 0 : 1 + ((j >> 3) + i) % 16));
      applyCommand(doc, regionPatch(l.id, "f0", spriteRegion(doc.sprite!), px));
    }
    composite(doc.sprite!, "f0"); // warm up
    const times: number[] = [];
    for (let i = 0; i < 7; i++) {
      const t = performance.now();
      composite(doc.sprite!, "f0");
      times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    const median = times[3]!;
    console.log(`composite 256x256x16 median ${median.toFixed(1)}ms`);
    expect(median).toBeLessThan(15);
  });
});
