import { composite, decodePxl, newId, parseHex, range, type Sprite } from "@oxel/core";
import { ArrowUp, FileClock, FolderOpen, KeyRound, Plus } from "lucide-react";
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

const QUICK_PROMPTS = [
  "32×32 fire slime, 4-frame idle",
  "16×16 health potion, glass shine",
  "48×48 knight idle, 4 frames",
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
    const scale = 4;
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
      <div className="stagebox">
        <div className="ground" />
        <canvas ref={ref} style={{ position: "relative" }} />
      </div>
      <figcaption className="cap">
        <div>
          <div style={{ fontWeight: 500 }}>Lyra, elf ranger</div>
          <div className="mono">48×48 · run · 8 frames</div>
        </div>
        <button className="btn sm" onClick={() => void openDemo()}>Open demo</button>
      </figcaption>
    </figure>
  );
}

export function Welcome() {
  const { hasKey, set } = useStore();
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"indexed" | "rgba">("indexed");
  const [customOpen, setCustomOpen] = useState(false);
  const [cw, setCw] = useState(32);
  const [ch, setCh] = useState(32);
  const recent = recentFiles();
  const askRef = useRef<HTMLTextAreaElement>(null);

  const ask = () => {
    const t = text.trim();
    if (!t) return;
    if (!hasKey && native) return set({ settingsOpen: true, status: "Add your Anthropic API key to use Claude" });
    newDocument();
    void agent.prompt(t, {});
  };

  const createCustom = () => {
    const w = Math.max(1, Math.min(512, Math.round(cw) || 32));
    const h = Math.max(1, Math.min(512, Math.round(ch) || 32));
    void createSprite(w, h, mode);
  };

  return (
    <main className="welcome">
      <div className="welcome-inner">
        <div className="welcome-main">
          <div>
            <h1>Sprites &amp; animation, drawn with Claude</h1>
            <p className="sub">Draw pixel by pixel with layers, palettes and a timeline, or describe a sprite and watch Claude build it on the same canvas.</p>
          </div>

          <div className="ask">
            <textarea
              ref={askRef}
              value={text}
              placeholder="Describe a sprite — e.g. A 32×32 fire slime with a 4-frame idle, warm palette"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(); } }}
            />
            <div className="prompt-chips">
              {QUICK_PROMPTS.map((q) => (
                <button key={q} className="chip" onClick={() => { setText(q); askRef.current?.focus(); }}>{q}</button>
              ))}
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <button className="key-pill" onClick={() => set({ settingsOpen: true })} title="Configure API key and MCP">
                <KeyRound size={12} strokeWidth={1.5} />
                <span className="mono">{hasKey || !native ? "Claude Opus 5.5 · ready" : "Set Anthropic API key"}</span>
              </button>
              <button className="btn accent" disabled={!text.trim()} onClick={ask}><ArrowUp size={16} strokeWidth={1.5} /> Draw</button>
            </div>
          </div>

          <div>
            <div className="section-head">
              <span className="section-label">New canvas</span>
              <div className="seg" role="group" aria-label="Color mode">
                <button className={mode === "indexed" ? "on" : ""} onClick={() => setMode("indexed")}>Indexed</button>
                <button className={mode === "rgba" ? "on" : ""} onClick={() => setMode("rgba")}>RGBA</button>
              </div>
            </div>
            <div className="presets">
              {PRESETS.map(([w, h, hint]) => (
                <button key={w} className="preset" onClick={() => void createSprite(w, h, mode)}>
                  <span className="mono">{w}×{h}</span>
                  <small>{hint}</small>
                </button>
              ))}
              <button className={`preset${customOpen ? " on" : ""}`} onClick={() => setCustomOpen((v) => !v)}>
                <span className="mono" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}><Plus size={14} strokeWidth={1.5} />Custom</span>
                <small>Any size</small>
              </button>
            </div>
            {customOpen && (
              <div className="custom-bar">
                <span className="muted" style={{ fontSize: 12 }}>Size</span>
                <input className="field num" type="number" min={1} max={512} value={cw} onChange={(e) => setCw(Number(e.target.value))} aria-label="Width" />
                <span className="muted">×</span>
                <input className="field num" type="number" min={1} max={512} value={ch} onChange={(e) => setCh(Number(e.target.value))} aria-label="Height" />
                <span className="muted mono" style={{ fontSize: 11 }}>px</span>
                <span className="grow" />
                <button className="btn sm primary" onClick={createCustom}>Create</button>
              </div>
            )}
          </div>
        </div>

        <aside className="welcome-side">
          <Showcase />
          <div className="open-card">
            <div className="section-head" style={{ marginBottom: 8 }}>
              <span className="section-label">Open</span>
              <span className="muted" style={{ fontSize: 11 }}>or drop .pxl anywhere</span>
            </div>
            <div className="list">
              <button onClick={() => void openDialog()} disabled={!native}>
                <FolderOpen size={15} strokeWidth={1.5} />
                <span>Open file…</span>
                <span className="kbd">{mod}O</span>
              </button>
              {recent.length === 0 ? (
                <div className="empty-recent">No recent files yet</div>
              ) : (
                recent.map((p) => (
                  <button key={p} onClick={() => void openPath(p).catch(() => set({ status: `Could not open ${basename(p)}` }))}>
                    <FileClock size={15} strokeWidth={1.5} />
                    <span className="rtitle">{basename(p).replace(/\.pxl$/i, "")}</span>
                    <span className="path">{p}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        </aside>
      </div>
    </main>
  );
}
