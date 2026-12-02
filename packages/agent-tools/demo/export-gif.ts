/**
 * Export each tag of a .pxl as an animated GIF (on a white background).
 * Run: tsx packages/agent-tools/demo/export-gif.ts <doc.pxl> <outDir> [scale]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { composite, decodePxl, encodeGif } from "@oxel/core";

const [file, outDir, sc] = process.argv.slice(2);
if (!file || !outDir) throw new Error("usage: export-gif <doc.pxl> <outDir> [scale]");
const s = decodePxl(readFileSync(file)).sprite!;
mkdirSync(outDir, { recursive: true });
const tags = s.tags.length ? s.tags : [{ name: "all", from: 0, to: s.frames.length - 1 }];
for (const t of tags) {
  const frames = s.frames.slice(t.from, t.to + 1).map((f) => {
    const image = composite(s, f.id, { includeNonExportable: false });
    for (let o = 0; o < image.data.length; o += 4) if (image.data[o + 3]! < 128) image.data.set([255, 255, 255, 255], o);
    return { image, delayMs: f.durationMs };
  });
  const out = join(outDir, `${t.name}.gif`);
  writeFileSync(out, encodeGif(frames, { scale: Number(sc ?? 6), loop: true }));
  console.log(out);
}
