/**
 * Scene compositor: place animated Oxel documents on a timeline and render a short film
 * (PNG frames, plus MP4/GIF when ffmpeg is on PATH). Only composites and moves finished sprites:
 * every pixel comes from the .pxl documents.
 *
 * Run: tsx packages/agent-tools/demo/scene.ts <scene.json> <outDir>
 *
 * scene.json:
 * { "size": [320,180], "fps": 12.5, "duration": 30, "scale": 3,
 *   "docs": { "hero": "hero.pxl", "bg": "bg.pxl" },            // paths relative to scene.json
 *   "tracks": [ { "doc": "hero", "layers": ["base"]?, "anchor": [24,50]?, "clips": [Clip, ...] } ],
 *   "fx": [ { "t": [a,b], "kind": "fadeIn"|"fadeOut"|"flash"|"shake", "amp"?: 2 } ] }
 * Clip: { "t": [start,end] seconds, one of "tag" (loops) | "frames": [a,b] (plays once, holds last; a>b plays backwards) | "frame": n,
 *         "x": n | [from,to], "y": n | [from,to], "ease"?: "linear"|"in"|"out"|"inout", "flip"?: true }
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { composite, decodePxl, encodePng, type Image, type Sprite } from "@oxel/core";

type V = number | [number, number];
interface Clip { t: [number, number]; tag?: string; frames?: [number, number]; frame?: number; x: V; y: V; ease?: "linear" | "in" | "out" | "inout"; flip?: boolean }
interface Track { doc: string; layers?: string[]; anchor?: [number, number]; clips: Clip[] }
interface Fx { t: [number, number]; kind: "fadeIn" | "fadeOut" | "flash" | "shake"; amp?: number }
interface Scene { size: [number, number]; fps: number; duration: number; scale?: number; docs: Record<string, string>; tracks: Track[]; fx?: Fx[] }

const [sceneArg, outArg] = process.argv.slice(2);
if (!sceneArg || !outArg) throw new Error("usage: scene <scene.json> <outDir>");
const scene = JSON.parse(readFileSync(sceneArg, "utf8")) as Scene;
const base = dirname(resolve(sceneArg));
const docs: Record<string, Sprite> = {};
for (const [k, p] of Object.entries(scene.docs)) docs[k] = decodePxl(readFileSync(join(base, p))).sprite!;

const cache = new Map<string, Image>();
function frameImage(t: Track, fi: number): Image {
  const key = `${t.doc}|${t.layers?.join(",") ?? ""}|${fi}`;
  let img = cache.get(key);
  if (!img) {
    const s = docs[t.doc]!;
    const ids = t.layers?.map((n) => s.layers.find((l) => l.name === n || l.id === n)?.id ?? n);
    img = composite(s, s.frames[fi]!.id, ids ? { layers: ids, ignoreHidden: true } : { includeNonExportable: false });
    cache.set(key, img);
  }
  return img;
}

/** Frame index of a clip at local time `ms`. */
function clipFrame(s: Sprite, c: Clip, ms: number): number {
  if (c.frame !== undefined) return c.frame;
  let seq: number[];
  let loop = false;
  if (c.tag) {
    const tag = s.tags.find((x) => x.name === c.tag);
    if (!tag) throw new Error(`tag ${c.tag} not found`);
    seq = Array.from({ length: tag.to - tag.from + 1 }, (_, k) => tag.from + k);
    loop = true;
  } else {
    const [a, b] = c.frames!;
    seq = Array.from({ length: Math.abs(b - a) + 1 }, (_, k) => (a <= b ? a + k : a - k));
  }
  const total = seq.reduce((n, f) => n + s.frames[f]!.durationMs, 0);
  let t = loop ? ms % total : Math.min(ms, total - 1);
  for (const f of seq) {
    t -= s.frames[f]!.durationMs;
    if (t < 0) return f;
  }
  return seq[seq.length - 1]!;
}

const ease = (e: Clip["ease"], u: number) => (e === "in" ? u * u : e === "out" ? 1 - (1 - u) ** 2 : e === "inout" ? (u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) ** 2) : u);
const val = (v: V, u: number) => (Array.isArray(v) ? v[0] + (v[1] - v[0]) * u : v);

const [W, H] = scene.size;
const out = resolve(outArg);
const framesDir = join(out, "frames");
rmSync(framesDir, { recursive: true, force: true });
mkdirSync(framesDir, { recursive: true });
const n = Math.round(scene.duration * scene.fps);
for (let k = 0; k < n; k++) {
  const time = k / scene.fps;
  const img: Image = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4) };
  for (const tr of scene.tracks) {
    const c = tr.clips.find((c) => time >= c.t[0] && time < c.t[1]);
    if (!c) continue;
    const s = docs[tr.doc]!;
    const u = ease(c.ease, Math.min(1, (time - c.t[0]) / Math.max(1e-6, c.t[1] - c.t[0])));
    const src = frameImage(tr, clipFrame(s, c, (time - c.t[0]) * 1000));
    const [ax, ay] = tr.anchor ?? [0, 0];
    const ox = Math.round(val(c.x, u) - (c.flip ? s.width - 1 - ax : ax)), oy = Math.round(val(c.y, u) - ay);
    for (let y = 0; y < src.height; y++)
      for (let x = 0; x < src.width; x++) {
        const so = (y * src.width + x) * 4;
        const a = src.data[so + 3]! / 255;
        if (a <= 0) continue;
        const X = ox + (c.flip ? src.width - 1 - x : x), Y = oy + y;
        if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
        const d = (Y * W + X) * 4;
        for (let ch = 0; ch < 3; ch++) img.data[d + ch] = Math.round(src.data[so + ch]! * a + img.data[d + ch]! * (1 - a));
        img.data[d + 3] = 255;
      }
  }
  let frame = img;
  for (const fx of scene.fx ?? []) {
    if (time < fx.t[0] || time >= fx.t[1]) continue;
    const u = (time - fx.t[0]) / (fx.t[1] - fx.t[0]);
    if (fx.kind === "shake") {
      const amp = fx.amp ?? 2, dx = Math.round(Math.sin(k * 2.7) * amp * (1 - u)), dy = Math.round(Math.cos(k * 3.1) * amp * (1 - u));
      const sh: Image = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4) };
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const sx = Math.min(W - 1, Math.max(0, x - dx)), sy = Math.min(H - 1, Math.max(0, y - dy));
          sh.data.set(frame.data.subarray((sy * W + sx) * 4, (sy * W + sx) * 4 + 4), (y * W + x) * 4);
        }
      frame = sh;
    } else {
      const [tint, a] = fx.kind === "flash" ? [255, 0.75 * (1 - u)] : [0, fx.kind === "fadeIn" ? 1 - u : u];
      for (let p = 0; p < W * H * 4; p += 4) for (let ch = 0; ch < 3; ch++) frame.data[p + ch] = Math.round(frame.data[p + ch]! * (1 - a) + tint * a);
    }
  }
  for (let p = 3; p < W * H * 4; p += 4) frame.data[p] = 255;
  writeFileSync(join(framesDir, `${String(k).padStart(4, "0")}.png`), encodePng(frame));
}
console.log(`${n} frames → ${framesDir}`);

const sc = scene.scale ?? 3;
try {
  const input = ["-y", "-loglevel", "error", "-framerate", String(scene.fps), "-i", join(framesDir, "%04d.png")];
  execFileSync("ffmpeg", [...input, "-vf", `scale=${W * sc}:${H * sc}:flags=neighbor`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "14", "-r", "25", join(out, "story.mp4")]);
  execFileSync("ffmpeg", [...input, "-vf", `scale=${W * 2}:${H * 2}:flags=neighbor,split[a][b];[a]palettegen=max_colors=255[p];[b][p]paletteuse=dither=none`, join(out, "story.gif")]);
  console.log(`${join(out, "story.mp4")}\n${join(out, "story.gif")}`);
} catch (e) {
  console.log(`ffmpeg not available or failed (${e instanceof Error ? e.message.split("\n")[0] : e}); PNG frames only.`);
}
