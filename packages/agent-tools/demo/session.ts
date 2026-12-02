/**
 * Headless tool session: run a batch of agent tool calls against a document on disk.
 * Lets an external agent (or a test script) drive the exact tools the in-app agent uses,
 * without the app or an API key.
 *
 * Run: pnpm tool-session <dir> <calls.json>
 *   <dir>/doc.pxl      document (created on first run if missing, saved after every batch)
 *   <dir>/refs/*.png   loaded as references (id = file name without extension)
 *   <dir>/out/         images returned by tools, named <step>-<tool>.png
 *   calls.json         [{ "name": "view", "input": { ... } }, ...]
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { decodePng, decodePxl, emptyDocument, encodePxl } from "@oxel/core";
import { allTools, executeTool, LocalHost } from "../src/index";

const [dirArg, callsArg] = process.argv.slice(2);
if (!dirArg || !callsArg) {
  console.error("usage: tool-session <dir> <calls.json>");
  process.exit(2);
}
const dir = resolve(dirArg);
const out = join(dir, "out");
mkdirSync(out, { recursive: true });
const docPath = join(dir, "doc.pxl");
const host = new LocalHost(existsSync(docPath) ? decodePxl(readFileSync(docPath)) : emptyDocument("doc_session"));

const refDir = join(dir, "refs");
if (existsSync(refDir)) {
  for (const f of readdirSync(refDir).filter((f) => f.endsWith(".png"))) {
    const id = basename(f, ".png");
    host.refs.set(id, { name: f, image: decodePng(readFileSync(join(refDir, f))) });
  }
}

const stepFile = join(dir, "step.txt");
let step = existsSync(stepFile) ? Number(readFileSync(stepFile, "utf8")) || 0 : 0;
const calls = JSON.parse(readFileSync(resolve(callsArg), "utf8")) as { name: string; input?: unknown }[];
let failed = 0;
for (const c of calls) {
  step++;
  const r = await executeTool(allTools, host, c.name, c.input ?? {});
  const texts = r.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n");
  let img = 0;
  const files: string[] = [];
  for (const b of r.content) {
    if (b.type !== "image") continue;
    const f = `${String(step).padStart(3, "0")}-${c.name}${img ? `-${img}` : ""}.png`;
    writeFileSync(join(out, f), b.png);
    files.push(f);
    img++;
  }
  console.log(`#${step} ${c.name}${r.isError ? " ERROR" : ""}${files.length ? ` → ${files.join(", ")}` : ""}\n${texts}\n`);
  if (r.isError) failed++;
}
writeFileSync(docPath, encodePxl(host.doc));
writeFileSync(stepFile, String(step));
process.exit(failed ? 1 : 0);
