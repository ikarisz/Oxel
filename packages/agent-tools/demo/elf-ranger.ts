/**
 * Demo: build "Lyra, elf ranger" (48×48) with the same tools Claude uses, then an 8-frame run cycle.
 * Run: pnpm demo:character   → writes examples/elf-ranger/*
 *
 * Every step is a tool call through executeTool (zod-validated, Command-based, undoable) — this script
 * is exactly the trace an agent would produce, minus the model.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  asepriteJson,
  composite,
  emptyDocument,
  encodeGif,
  encodePng,
  encodePxl,
  godotSpriteFrames,
  packSheet,
  range,
  scaleNearest,
} from "@oxel/core";
import { allTools, executeTool, LocalHost, type ToolResult } from "../src/index";

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../examples/elf-ranger");
mkdirSync(OUT, { recursive: true });

const host = new LocalHost(emptyDocument("doc_lyra"));
let step = 0;
async function call(name: string, input: unknown): Promise<ToolResult> {
  const r = await executeTool(allTools, host, name, input);
  step++;
  const t = r.content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join(" | ");
  console.log(`${String(step).padStart(2)} ${name.padEnd(18)} ${r.isError ? "ERROR " : ""}${t.slice(0, 150).replace(/\n/g, " ")}`);
  if (r.isError) throw new Error(`${name} failed`);
  return r;
}
function saveImage(r: ToolResult, file: string) {
  const im = r.content.find((c) => c.type === "image") as { png: Uint8Array } | undefined;
  if (im) writeFileSync(join(OUT, file), im.png);
}

// ---------- 1. canvas + palette ----------
await call("create_sprite", { width: 48, height: 48, palette: ["#1b1626", "#f4f0e8"] }); // 1 outline, 2 eye white
const pal = await call("palette_generate", {
  ramps: [
    { name: "skin", base: "#e7b089", steps: 4 },
    { name: "hair", base: "#e8c75e", steps: 4 },
    { name: "hood", base: "#3d8a4e", steps: 4 },
    { name: "leather", base: "#8b5a3c", steps: 4 },
    { name: "pants", base: "#4b5a86", steps: 4 },
    { name: "boots", base: "#5b3a2c", steps: 4 },
    { name: "metal", base: "#aab4c6", steps: 4 },
    { name: "cape", base: "#2f6e45", steps: 4 },
  ],
  hueShift: 14,
});
void pal;
const R = Object.fromEntries(host.doc.sprite!.palette.ramps.map((r) => [r.name, r.indices])) as Record<string, number[]>;
const base = (ramp: string) => R[ramp]![2]!; // second-lightest = flat base tone

// ---------- 2. layers (bottom → top) ----------
const parts = ["cape", "armB", "shinB", "legB", "body", "head", "shinF", "legF", "armF"];
for (const p of parts) await call("layer_add", { name: p, role: "base" });

// ---------- 3. draw each part on the rest frame (char grids) ----------
const legend = {
  S: base("skin"), H: base("hair"), G: base("hood"), L: base("leather"), P: base("pants"),
  B: base("boots"), M: base("metal"), C: base("cape"), k: 1, w: 2, s: R.skin![1]!, b: R.boots![0]!,
};
const paint = (layer: string, origin: [number, number], rows: string[]) => {
  const w = Math.max(...rows.map((r) => r.length));
  return call("paint_grid", { layer, origin, legend, rows: rows.map((r) => r.padEnd(w, "_")), preview: false });
};

await paint("head", [17, 4], [
  ".....GGGGG....",
  "...GGGGGGGGG..",
  "..GGGGGGGGGGG.",
  ".GGGGGGHHHHGGG",
  ".GGGGGHHHHHHHG",
  "GGGGGHHSSSSSSG",
  "GGGGHHSSSSwkSS",
  "GGGGHSSSSSwkSSS",
  "GGGGGSSSSSSSSS.",
  "GGGGGGSSSSSsS..",
  ".GGGGGGSSSSS...",
  "..GGGGGGSSS....",
  "....GGGGSSS....",
]);
// elf ear poking out of the hood opening, pointing back
await paint("head", [19, 9], ["SS", "_S"]);
await paint("body", [18, 16], [
  "..GGGGGGG.",
  ".GGGGGGGGG",
  ".GLLLLLLGG",
  ".LLLLLLLLL",
  ".LLLLLLLLL",
  ".LLLLLLLLL",
  ".LLLLLLLL.",
  ".LLLLLLLL.",
  ".bbbbbbMb.",
  ".LLLLLLLL.",
  ".LLLLLLLL.",
  ".LLLLLLLLL",
  "LLLLLLLLLL",
  ".LLL..LLL.",
]);
const thigh = [".PPP.", "PPPPP", "PPPPP", "PPPPP", "PPPPP", "PPPP.", ".PPP.", ".PPP.", ".PPP."];
const shin = [".PPP..", ".PPP..", ".BBB..", ".BBB..", ".BBB..", ".BBBB.", ".BBBBB", "bbbbbb"];
await paint("legF", [21, 28], thigh);
await paint("shinF", [21, 36], shin);
await paint("legB", [21, 28], thigh);
await paint("shinB", [21, 36], shin);
const arm = [".LLL", "LLLL", "LLLL", "LLL.", "LLL.", "LLL.", "BBB.", "BBB.", "SSS.", "SSS.", ".S.."];
await paint("armF", [22, 18], arm);
await paint("armB", [22, 18], arm);
await paint("cape", [11, 16], [
  ".......CCCCC",
  "......CCCCCC",
  ".....CCCCCCC",
  "....CCCCCCCC",
  "....CCCCCCC.",
  "...CCCCCCCC.",
  "...CCCCCCC..",
  "..CCCCCCCC..",
  "..CCCCCCC...",
  ".CCCCCCCC...",
  ".CCCCCCC....",
  "CCCCCCCC....",
  "CCCCCCC.....",
  ".CC.CCC.....",
]);
// a short sword on the hip (part of the body so it bobs with it)
await call("draw", { layer: "body", ops: [{ op: "line", from: [17, 26], to: [12, 31], color: R.metal![2]! }, { op: "px", at: [[18, 25], [18, 26]], color: R.leather![0]! }], preview: false });

// ---------- 4. shading + outlines per part ----------
await call("checkpoint", { name: "flats" });
for (const p of parts) await call("shade", { source: [p], target: p, light: "top-left", levels: 1, style: "cel", highlight: true, preview: false });
await call("ramp_shift", { layer: "cape", steps: -1 });
for (const p of ["armB", "legB", "shinB"]) await call("ramp_shift", { layer: p, steps: -1, preview: false }); // far limbs darker
for (const p of parts) await call("auto_outline", { source: [p], target: p, selout: true, color: 1, preview: false });
saveImage(await call("view", { scale: 8 }), "ai-view-rest.png");

// ---------- 5. rig + run cycle ----------
await call("rig_define", {
  parts: [
    { name: "body", layer: "body", pivot: [23, 29] },
    { name: "head", layer: "head", pivot: [23, 17], parent: "body" },
    { name: "cape", layer: "cape", pivot: [20, 17], parent: "body" },
    { name: "armF", layer: "armF", pivot: [23, 19], parent: "body" },
    { name: "armB", layer: "armB", pivot: [23, 19], parent: "body" },
    { name: "legF", layer: "legF", pivot: [23, 29] },
    { name: "shinF", layer: "shinF", pivot: [23, 36], parent: "legF" },
    { name: "legB", layer: "legB", pivot: [23, 29] },
    { name: "shinB", layer: "shinB", pivot: [23, 36], parent: "legB" },
  ],
});
await call("motion_template", {
  template: "run8",
  parts: { body: "body", head: "head", cape: "cape", armF: "armF", armB: "armB", legF: "legF", shinF: "shinF", legB: "legB", shinB: "shinB" },
});
await call("rig_bake", {});
for (const p of parts) await call("cleanup", { layer: p, frames: range(1, 8, "forward"), rules: ["orphans"], preview: false });
saveImage(await call("contact_sheet", { tag: "run", guides: ["baseline"], scale: 4 }), "ai-contact-sheet-run.png");
await call("motion_report", { tag: "run" });
await call("tag_set", { name: "idle", from: 0, to: 0 });

// ---------- 6. exports ----------
const s = host.doc.sprite!;
const run = range(1, 8, "forward");
const sheet = packSheet(s, { frames: run, columns: 8 });
writeFileSync(join(OUT, "lyra-run-sheet.png"), encodePng(sheet.image));
writeFileSync(join(OUT, "lyra-run-sheet@4x.png"), encodePng(scaleNearest(sheet.image, 4)));
writeFileSync(join(OUT, "lyra-run-sheet.json"), JSON.stringify(asepriteJson(s, sheet, "lyra-run-sheet.png"), null, 2));
writeFileSync(join(OUT, "lyra-run.tres"), godotSpriteFrames(s, sheet, "res://lyra-run-sheet.png"));
writeFileSync(join(OUT, "lyra-run.gif"), encodeGif(run.map((i) => ({ image: composite(s, s.frames[i]!.id, { includeNonExportable: false }), delayMs: s.frames[i]!.durationMs })), { scale: 6, loop: true }));
writeFileSync(join(OUT, "lyra-rest@8x.png"), encodePng(scaleNearest(composite(s, s.frames[0]!.id), 8)));
writeFileSync(join(OUT, "lyra.pxl"), encodePxl(host.doc));
console.log(`\n${step} tool calls, ${host.history.length} undo groups → ${OUT}`);
