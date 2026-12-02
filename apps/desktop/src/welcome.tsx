import { composite, decodePxl, newId, parseHex, range, type Sprite } from "@oxel/core";
import { ArrowUp, FileClock, FolderOpen, PersonStanding } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { agent } from "./agent";
import { imageToCanvas } from "./canvas-view";
import { newDocument, openDemo, openDialog, openPath, recentFiles } from "./files";
import { basename, mod, native } from "./native";
import { useStore } from "./store";

export const DEFAULT_PALETTE = ["#14101e", "#3b2f4a", "#6b5a7a", "#a49ab0", "#f2eee6", "#7a2f3a", "#c8503c", "#f0a050", "#f5d76e", "#3c7a3c", "#7ec850", "#2c4a7a", "#4c8ac8", "#8cd0e8", "#8a5a3c", "#d8a07a"];

export async function createSprite(w: number, h: number, mode: "indexed" | "rgba" = "indexed") {
  const s = newDocument();
  s.dispatch({ t: "sprite.create", width: w, height: h, colorMode: mode, palette: [0, ...DEFAULT_PALETTE.map(parseHex)], frameId: newId("frm") });
  await s.tool("layer_add", { name: "Base", role: "base" });
  s.dirty = false;
  useStore.getState().set({ zoom: Math.max(1, Math.min(32, Math.floor(560 / Math.max(w, h)))), color: mode === "indexed" ? 1 : DEFAULT_PALETTE[0] });
}

const PRESETS: [number, number, string][] = [
  [16, 16, "Icon, tile"],
  [32, 32, "Item, enemy"],
  [48, 48, "Character"],
  [64, 64, "Boss, portrait"],
  [128, 128, "Scene"],
];

/** Lyra running, from the bundled demo — the screen's one moment of color. */
function Showcase() {
  const ref = useRef<HTMLCanvasElement>(null);
  const [sprite, setSprite] = useState<Sprite | null>(null);
  useEffect(() => {
    void fetch("/lyra.pxl").then((r) => r.arrayBuffer()).then((b) => setSprite(decodePxl(new Uint8Array(b)).sprite));
  }, []);
  useEffect(() => {
    const c = ref.current;
    if (!c || !sprite) return;
    const t = sprite.tags.find((x) => x.name === "run");
    const idx = t ? range(t.from, t.to, "forward") : [0];
    const imgs = idx.map((i) => imageToCanvas(composite(sprite, sprite.frames[i]!.id, { includeNonExportable: false })));
    const scale = 5;
    c.width = sprite.width * scale;
    c.height = sprite.height * scale;
    const g = c.getContext("2d")!;
    g.imageSmoothingEnabled = false;
    let k = 0, acc = 0, last = performance.now(), raf = 0;
    const tick = (now: number) => {
      acc += now - last;
      last = now;
      const d = sprite.frames[idx[k]!]!.durationMs;
      if (acc >= d) { acc -= d; k = (k + 1) % imgs.length; }
      g.clearRect(0, 0, c.width, c.height);
      g.drawImage(imgs[k]!, 0, 0, c.width, c.height);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [sprite]);
  return (
    <figure className="showcase" style={{ margin: 0 }}>
      <div className="stagebox"><canvas ref={ref} /></div>
      <figcaption className="cap">
        <span>Lyra, elf ranger</span>
        <span className="mono">48×48 · run · 8 frames</span>
        <button className="btn sm" onClick={() => void openDemo()}>Open</button>
      </figcaption>
    </figure>
  );
}

export function Welcome() {
  const { hasKey, set } = useStore();
  const [text, setText] = useState("");
  const recent = recentFiles();
  const ask = () => {
    const t = text.trim();
    if (!t) return;
    if (!hasKey && native) return set({ settingsOpen: true, status: "Add your Anthropic API key to use Claude" });
    newDocument();
    void agent.prompt(t, {});
  };
  return (
    <main className="welcome">
      <div className="welcome-inner">
        <div>
          <h1>Sprites and animation for 2D games, drawn by you and Claude</h1>
          <p className="sub">Draw pixel by pixel with layers, palettes and a timeline, or describe what you need and watch Claude draw, shade and animate it on the same canvas.</p>
          <div className="ask">
            <textarea value={text} placeholder="A 32×32 fire slime with a 4-frame idle, warm palette" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(); } }} />
            <div className="row">
              <span className="mono muted" style={{ fontSize: 12 }}>Claude Opus 5.5 · your API key</span>
              <button className="btn accent" disabled={!text.trim()} onClick={ask}><ArrowUp size={16} strokeWidth={1.5} /> Draw</button>
            </div>
          </div>

          <div className="section-label">New sprite</div>
          <div className="presets">
            {PRESETS.map(([w, h, hint]) => (
              <button key={w} className="preset" onClick={() => void createSprite(w, h)}>
                <span className="mono">{w}×{h}</span>
                <small>{hint}</small>
              </button>
            ))}
          </div>

          <div className="section-label">Open</div>
          <div className="list">
            <button onClick={() => void openDialog()} disabled={!native}><FolderOpen size={16} strokeWidth={1.5} /><span>Open file</span><span className="kbd">{mod}O</span></button>
            <button onClick={() => void openDemo()}><PersonStanding size={16} strokeWidth={1.5} /><span>Example: Lyra run cycle</span><span className="path">lyra.pxl</span></button>
            {recent.map((p) => (
              <button key={p} onClick={() => void openPath(p).catch(() => set({ status: `Could not open ${basename(p)}` }))}>
                <FileClock size={16} strokeWidth={1.5} /><span>{basename(p).replace(/\.pxl$/i, "")}</span><span className="path">{p}</span>
              </button>
            ))}
          </div>
        </div>
        <Showcase />
      </div>
    </main>
  );
}
