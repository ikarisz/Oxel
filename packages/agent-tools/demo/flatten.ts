/** Flatten a .pxl frame to PNG (exportable layers). Run: tsx packages/agent-tools/demo/flatten.ts <in.pxl> <out.png> [frame] */
import { readFileSync, writeFileSync } from "node:fs";
import { composite, decodePxl, encodePng } from "@oxel/core";

const [inp, outp, fr] = process.argv.slice(2);
if (!inp || !outp) throw new Error("usage: flatten <in.pxl> <out.png> [frame]");
const s = decodePxl(readFileSync(inp)).sprite!;
writeFileSync(outp, encodePng(composite(s, s.frames[Number(fr ?? 0)]!.id, { includeNonExportable: false })));
