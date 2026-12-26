import { composite, decodePxl, LIMITS, newId, parseHex, range, type Sprite } from "@oxel/core";
import {
  Box,
  Brush,
  FileImage,
  FolderOpen,
  ImagePlus,
  Layers,
  Plus,
  Puzzle,
  Settings2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { imageToCanvas } from "./canvas-view";
import { importImageDialog, newDocument, openDemo, openDialog, openPath } from "./files";
import { basename, listRecentWorks, mod, native, removeRecentWork, type RecentWork } from "./native";
import { fitZoom, useStore } from "./store";

export const DEFAULT_PALETTE = [
  "#14101e", "#3b2f4a", "#6b5a7a", "#a49ab0", "#f2eee6",
  "#7a2f3a", "#c8503c", "#f0a050", "#f5d76e", "#3c7a3c",
  "#7ec850", "#2c4a7a", "#4c8ac8", "#8cd0e8", "#8a5a3c", "#d8a07a",
];

export async function createSprite(w: number, h: number, mode: "indexed" | "rgba" = "indexed") {
  const s = newDocument();
  s.dispatch({
    t: "sprite.create",
    width: w,
    height: h,
    colorMode: mode,
    palette: [0, ...DEFAULT_PALETTE.map(parseHex)],
    frameId: newId("frm"),
  });
  await s.tool("layer_add", { name: "Base", role: "base" });
  s.markClean();
  useStore.getState().set({
    zoom: fitZoom(w, h),
    color: mode === "indexed" ? 1 : DEFAULT_PALETTE[0]!,
    secondaryColor: mode === "indexed" ? 5 : DEFAULT_PALETTE[4]!,
  });
}

const PRESETS: [number, number, string][] = [
  [16, 16, "Icon, item"],
  [32, 32, "Character, enemy"],
  [48, 48, "Hero sprite"],
  [64, 64, "Boss, portrait"],
  [128, 128, "Tile, prop"],
  [256, 256, "Scene, sheet"],
];

function formatRelativeTime(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
}

/** Lyra running, from the bundled demo — crisp nearest-neighbor sprite showcase. */
function Showcase() {
  const ref = useRef<HTMLCanvasElement>(null);
  const [sprite, setSprite] = useState<Sprite | null>(null);

  useEffect(() => {
    let alive = true;
    void fetch("/lyra.pxl")
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((b) => {
        if (alive) setSprite(decodePxl(new Uint8Array(b)).sprite);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const c = ref.current;
    if (!c || !sprite) return;
    const t = sprite.tags.find((x) => x.name === "run");
    const idx = t ? range(t.from, t.to, "forward") : [0];
    const imgs = idx.map((i) => imageToCanvas(composite(sprite, sprite.frames[i]!.id, { includeNonExportable: false })));
    const scale = 3;
    c.width = sprite.width * scale;
    c.height = sprite.height * scale;
    const g = c.getContext("2d")!;
    g.imageSmoothingEnabled = false;
    let k = 0;
    let acc = 0;
    let last = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const dt = Math.min(100, Math.max(0, now - last));
      last = now;
      acc += dt;
      const d = Math.max(16, sprite.frames[idx[k]!]?.durationMs ?? 100);
      if (acc >= d) {
        acc = acc % d;
        k = (k + 1) % imgs.length;
      }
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
        <button className="btn sm" onClick={() => void openDemo()}>
          Open demo
        </button>
      </figcaption>
    </figure>
  );
}

/**
 * Graphic Workstation Hub (Start Screen).
 * Leads with Recent Works Gallery, New Canvas Presets, Open / Import, and 3D-to-2D / Brush / Plugin studios.
 * AI assistant stays an optional toggleable editor sidebar (never dominates the start screen).
 */
export function Welcome() {
  const { mcp, set } = useStore();
  const [recent, setRecent] = useState<RecentWork[]>([]);
  const [mode, setMode] = useState<"indexed" | "rgba">("indexed");
  const [customOpen, setCustomOpen] = useState(false);
  const [cw, setCw] = useState(32);
  const [ch, setCh] = useState(32);

  useEffect(() => {
    let alive = true;
    void listRecentWorks().then((items) => {
      if (alive) setRecent(items);
    });
    return () => {
      alive = false;
    };
  }, []);

  const handleRemoveRecent = async (e: React.MouseEvent, path: string) => {
    e.stopPropagation();
    const next = await removeRecentWork(path);
    setRecent(next);
  };

  const createCustom = () => {
    const w = Math.max(1, Math.min(LIMITS.maxSize, Math.round(cw) || 32));
    const h = Math.max(1, Math.min(LIMITS.maxSize, Math.round(ch) || 32));
    void createSprite(w, h, mode);
  };

  const launch3dStudio = () => {
    set({ convert3dOpen: true });
  };

  const launchBrushStudio = () => {
    set({ brushStudioOpen: true });
  };

  const launchPlugins = () => {
    set({ pluginsOpen: true });
  };

  return (
    <main className="hub">
      <div className="hub-inner">
        <header className="hub-top">
          <div>
            <h1>Oxel Workstation</h1>
            <p>Pixel-art sprites, frame animation, custom brushes, and 3D-to-2D baking</p>
          </div>
          <div className="hub-actions">
            <button className="btn primary" onClick={() => void createSprite(48, 48, mode)}>
              <Plus size={15} strokeWidth={1.5} />
              New 48×48 sprite
            </button>
            <button className="btn" onClick={() => void openDialog()} disabled={!native} title={`Open .pxl (${mod}O)`}>
              <FolderOpen size={15} strokeWidth={1.5} />
              Open .pxl
            </button>
            <button className="btn" onClick={() => void importImageDialog(true)}>
              <ImagePlus size={15} strokeWidth={1.5} />
              Import image
            </button>
            <button className="btn" onClick={launch3dStudio}>
              <Box size={15} strokeWidth={1.5} />
              3D-to-2D Studio
            </button>
          </div>
        </header>

        <div className="hub-grid">
          <div className="hub-main">
            {/* Recent Works Gallery */}
            <section aria-label="Recent works">
              <div className="section-head">
                <h2 className="section-title">Recent works</h2>
                <span className="section-meta mono">
                  {recent.length > 0 ? `${recent.length} file${recent.length === 1 ? "" : "s"} · drop .pxl anywhere` : "Drop .pxl anywhere"}
                </span>
              </div>
              {recent.length === 0 ? (
                <div className="recent-empty">
                  <div>
                    <div style={{ color: "var(--text)", fontWeight: 500 }}>No recent documents yet</div>
                    <div style={{ fontSize: 12, marginTop: 2 }}>Create a new canvas below, open a .pxl file, or try the bundled Lyra sprite</div>
                  </div>
                  <button className="btn sm" onClick={() => void openDemo()}>
                    Open Lyra demo
                  </button>
                </div>
              ) : (
                <div className="recent-grid">
                  {recent.map((w) => (
                    <div
                      key={w.path}
                      role="button"
                      tabIndex={0}
                      className="work-card"
                      title={w.path}
                      onClick={() => void openPath(w.path).catch(() => {})}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          void openPath(w.path).catch(() => {});
                        }
                      }}
                    >
                      <button
                        className="wremove"
                        title="Remove from recent"
                        aria-label={`Remove ${w.name}`}
                        onClick={(e) => void handleRemoveRecent(e, w.path)}
                      >
                        <X size={12} strokeWidth={1.5} />
                      </button>
                      <div className="thumb">
                        {w.thumbnail ? (
                          <img src={w.thumbnail} alt={w.name} />
                        ) : (
                          <div className="thumb-empty">
                            <FileImage size={24} strokeWidth={1.5} />
                            <span className="mono">{w.width && w.height ? `${w.width}×${w.height}` : ".pxl"}</span>
                          </div>
                        )}
                      </div>
                      <div className="info">
                        <span className="wname">{w.name || basename(w.path).replace(/\.pxl$/i, "")}</span>
                        <span className="wmeta">
                          <span>
                            {w.width && w.height ? `${w.width}×${w.height}` : "pxl"}
                            {w.frameCount ? ` · ${w.frameCount}f` : ""}
                          </span>
                          <span>{formatRelativeTime(w.updatedAt)}</span>
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Quick New Canvas Presets */}
            <section aria-label="New canvas presets">
              <div className="section-head">
                <h2 className="section-title">New canvas</h2>
                <div className="seg" role="group" aria-label="Color mode">
                  <button className={mode === "indexed" ? "on" : ""} onClick={() => setMode("indexed")}>
                    Indexed
                  </button>
                  <button className={mode === "rgba" ? "on" : ""} onClick={() => setMode("rgba")}>
                    RGBA
                  </button>
                </div>
              </div>
              <div className="presets">
                {PRESETS.map(([w, h, hint]) => (
                  <button key={w} className="preset" onClick={() => void createSprite(w, h, mode)}>
                    <span className="mono">
                      {w}×{h}
                    </span>
                    <small>{hint}</small>
                  </button>
                ))}
                <button className={`preset${customOpen ? " on" : ""}`} onClick={() => setCustomOpen((v) => !v)}>
                  <span className="mono" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <Plus size={14} strokeWidth={1.5} />
                    Custom
                  </span>
                  <small>Up to {LIMITS.maxSize} px</small>
                </button>
              </div>
              {customOpen && (
                <div className="custom-bar">
                  <span className="muted" style={{ fontSize: 12 }}>
                    Dimensions
                  </span>
                  <input
                    className="field sm num"
                    type="number"
                    min={1}
                    max={LIMITS.maxSize}
                    value={cw}
                    onChange={(e) => setCw(Number(e.target.value))}
                    aria-label="Width"
                  />
                  <span className="muted">×</span>
                  <input
                    className="field sm num"
                    type="number"
                    min={1}
                    max={LIMITS.maxSize}
                    value={ch}
                    onChange={(e) => setCh(Number(e.target.value))}
                    aria-label="Height"
                  />
                  <span className="muted mono" style={{ fontSize: 11 }}>
                    px
                  </span>
                  <span className="grow" />
                  <button className="btn sm primary" onClick={createCustom}>
                    Create canvas
                  </button>
                </div>
              )}
            </section>
          </div>

          {/* Right Bench Column */}
          <aside className="hub-side">
            <Showcase />

            <div className="bench-card">
              <div className="bench-list">
                <button onClick={launch3dStudio}>
                  <Box size={16} strokeWidth={1.5} />
                  <span>
                    <span className="btitle">3D-to-2D Studio</span>
                    <span className="bsub">Bake .glb / .obj models &amp; animations to sprites</span>
                  </span>
                  <span className="kbd">3D</span>
                </button>
                <button onClick={launchBrushStudio}>
                  <Brush size={16} strokeWidth={1.5} />
                  <span>
                    <span className="btitle">Brush Studio (.oxcel)</span>
                    <span className="bsub">Create custom pixel tips, dither &amp; shade brushes</span>
                  </span>
                  <span className="kbd">.oxcel</span>
                </button>
                <button onClick={launchPlugins}>
                  <Puzzle size={16} strokeWidth={1.5} />
                  <span>
                    <span className="btitle">Plugins &amp; Filters</span>
                    <span className="bsub">Rim-light, harmonizer, selout, cast shadows</span>
                  </span>
                  <span className="kbd">5+</span>
                </button>
                <button onClick={() => void createSprite(32, 32, mode)}>
                  <Layers size={16} strokeWidth={1.5} />
                  <span>
                    <span className="btitle">Blank 32×32 sprite</span>
                    <span className="bsub">Open editor with default 16-color palette</span>
                  </span>
                  <span className="kbd">{mod}N</span>
                </button>
                <button onClick={() => set({ settingsOpen: true })}>
                  <Settings2 size={16} strokeWidth={1.5} />
                  <span>
                    <span className="btitle">MCP &amp; Settings</span>
                    <span className="bsub">
                      {mcp?.running ? `Local MCP active on ${mcp.url.replace("http://", "")}` : "Configure local MCP & optional AI sidebar"}
                    </span>
                  </span>
                  <span className="kbd">{mod},</span>
                </button>
              </div>
            </div>
          </aside>
        </div>
      </div>
    </main>
  );
}
