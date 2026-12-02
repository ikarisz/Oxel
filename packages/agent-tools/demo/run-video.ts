/**
 * Render Lyra's run cycle as an MP4 (needs ffmpeg on PATH).
 * Run: pnpm demo:character && pnpm demo:video   → examples/elf-ranger/lyra-run.mp4
 *
 * Part 1: side-scrolling scene (parallax sky / mountains / trees / ground) — 6 s.
 * Part 2: close-up on a dark backdrop at real frame durations — 4 s.
 * Frames are composited with @oxel/core (same renderer as the editor/AI) and piped raw to ffmpeg.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { composite, decodePxl, type Image } from "@oxel/core";

const DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../examples/elf-ranger");
const s = decodePxl(readFileSync(join(DIR, "lyra.pxl"))).sprite!;
const run = s.tags.find((t) => t.name === "run")!;
const frames: Image[] = [];
const durs: number[] = [];
for (let i = run.from; i <= run.to; i++) {
  frames.push(composite(s, s.frames[i]!.id, { includeNonExportable: false }));
  durs.push(s.frames[i]!.durationMs);
}
const cycleMs = durs.reduce((a, b) => a + b, 0);
const frameAt = (ms: number) => {
  let t = ms % cycleMs;
  for (let i = 0; i < durs.length; i++) if ((t -= durs[i]!) < 0) return frames[i]!;
  return frames[0]!;
};
// lowest opaque row across the cycle = feet line
let feet = 0;
for (const f of frames) for (let y = 0; y < f.height; y++) for (let x = 0; x < f.width; x++) if (f.data[(y * f.width + x) * 4 + 3]! > 0) feet = Math.max(feet, y);

const W = 320, H = 180, SCALE = 4, FPS = 30;
const buf = new Uint8ClampedArray(W * H * 4);
const put = (x: number, y: number, c: number[]) => {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  buf.set(c, (y * W + x) * 4);
};
const hex = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), 255];
const hash = (n: number) => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); };
const noise = (x: number) => { const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f); return hash(i) * (1 - u) + hash(i + 1) * u; };
const SKY = ["#2b1d3f", "#4a2a55", "#7a3a5c", "#b85a5a", "#e8905a", "#f5c27a"].map(hex);
const MTN = hex("#3a2a4f"), MTN2 = hex("#4e3860"), TREE = hex("#24203a"), TREE2 = hex("#2f2a48");
const GRASS = [hex("#3c7a3c"), hex("#7ec850"), hex("#2c5a34")], DIRT = [hex("#5a3a2c"), hex("#4a2e24"), hex("#6b4a34")];
const GROUND = 150;

function blit(img: Image, ox: number, oy: number, scale = 1) {
  for (let y = 0; y < img.height * scale; y++)
    for (let x = 0; x < img.width * scale; x++) {
      const i = (Math.floor(y / scale) * img.width + Math.floor(x / scale)) * 4;
      const a = img.data[i + 3]! / 255;
      if (a === 0) continue;
      const px = ox + x, py = oy + y;
      if (px < 0 || py < 0 || px >= W || py >= H) continue;
      const o = (py * W + px) * 4;
      for (let k = 0; k < 3; k++) buf[o + k] = img.data[i + k]! * a + buf[o + k]! * (1 - a);
    }
}

function scene(ms: number) {
  const cam = ms * 0.07; // px per ms of ground scroll
  for (let y = 0; y < H; y++) {
    const band = SKY[Math.min(SKY.length - 1, Math.floor((y / GROUND) * SKY.length))]!;
    for (let x = 0; x < W; x++) put(x, y, band);
  }
  // sun
  for (let y = -14; y <= 14; y++) for (let x = -14; x <= 14; x++) if (x * x + y * y <= 196) put(240 + x, 78 + y, hex("#ffe3a0"));
  for (let x = 0; x < W; x++) {
    const m1 = Math.floor(70 + noise((x + cam * 0.1) / 40) * 40);
    for (let y = m1; y < GROUND; y++) put(x, y, MTN);
    const m2 = Math.floor(95 + noise((x + cam * 0.25) / 25 + 50) * 30);
    for (let y = m2; y < GROUND; y++) put(x, y, MTN2);
    const wx = x + cam * 0.55;
    const t = Math.floor(112 + noise(wx / 7 + 9) * 22 + (Math.floor(wx) % 9 < 1 ? -6 : 0));
    for (let y = t; y < GROUND; y++) put(x, y, (Math.floor(wx / 3) + y) % 7 ? TREE : TREE2);
    const gx = Math.floor(x + cam);
    for (let y = GROUND; y < H; y++) {
      const d = y - GROUND;
      const c = d === 0 ? GRASS[1]! : d < 3 ? (hash(gx * 3 + d) > 0.3 ? GRASS[0]! : GRASS[2]!) : DIRT[Math.floor(hash(Math.floor(gx / 4) * 7 + Math.floor(d / 4)) * 3)]!;
      put(x, y, c);
    }
    if (hash(gx * 1.7) > 0.86) put(x, GROUND - 1, GRASS[1]!); // grass tufts
  }
  blit(frameAt(ms), 90, GROUND - 1 - feet);
}

function closeup(ms: number) {
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) put(x, y, ((x >> 3) + (y >> 3)) % 2 ? hex("#1c1a24") : hex("#211f2b"));
  const sc = 3, f = frameAt(ms);
  const ox = Math.floor((W - f.width * sc) / 2), oy = Math.floor((H - f.height * sc) / 2) - 4;
  for (let x = ox - 8; x < ox + f.width * sc + 8; x++) put(x, oy + (feet + 1) * sc, hex("#5ec8ff"));
  blit(f, ox, oy, sc);
}

const out = join(DIR, "lyra-run.mp4");
const ff = spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${W}x${H}`, "-r", String(FPS), "-i", "-",
  "-vf", `scale=${W * SCALE}:${H * SCALE}:flags=neighbor`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "16", "-movflags", "+faststart", out], { stdio: ["pipe", "inherit", "inherit"] });
const total = 10 * FPS;
for (let i = 0; i < total; i++) {
  const ms = (i * 1000) / FPS;
  if (ms < 6000) scene(ms); else closeup(ms);
  if (!ff.stdin.write(Buffer.from(buf))) await new Promise((r) => ff.stdin.once("drain", r));
}
ff.stdin.end();
ff.on("close", (code) => { console.log(code === 0 ? `wrote ${out}` : `ffmpeg exited ${code}`); process.exitCode = code ?? 1; });
