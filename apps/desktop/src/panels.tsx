import { composite, newId, parseHex, toHex, type Sprite } from "@oxel/core";
import { Brush, Copy, Eraser, Eye, EyeOff, Hand, Lock, LockOpen, Minus, PaintBucket, Pipette, Plus, Square, Circle, Trash2, ArrowUp, ArrowDown, Play, Pause, CopyPlus } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cssColor } from "./canvas-view";
import { useStore, type ToolName } from "./store";

const I = { size: 16, strokeWidth: 1.5 };

export const TOOLS: { id: ToolName; label: string; key: string; icon: ReactNode }[] = [
  { id: "pencil", label: "Pencil", key: "B", icon: <Brush {...I} /> },
  { id: "eraser", label: "Eraser", key: "E", icon: <Eraser {...I} /> },
  { id: "line", label: "Line", key: "L", icon: <Minus {...I} style={{ transform: "rotate(-45deg)" }} /> },
  { id: "rect", label: "Rectangle", key: "R", icon: <Square {...I} /> },
  { id: "ellipse", label: "Ellipse", key: "O", icon: <Circle {...I} /> },
  { id: "fill", label: "Fill", key: "G", icon: <PaintBucket {...I} /> },
  { id: "picker", label: "Eyedropper", key: "I", icon: <Pipette {...I} /> },
  { id: "hand", label: "Hand", key: "H", icon: <Hand {...I} /> },
];

export function ToolRail({ sprite }: { sprite: Sprite }) {
  const { tool, color, set } = useStore();
  return (
    <nav className="rail" aria-label="Tools">
      {TOOLS.map((t, i) => (
        <span key={t.id} style={{ display: "contents" }}>
          {i === 5 || i === 7 ? <span className="sep" /> : null}
          <button className={`icon-btn${tool === t.id ? " on" : ""}`} style={{ width: 32, height: 32 }} title={`${t.label}  ${t.key}`} aria-label={t.label} onClick={() => set({ tool: t.id })}>
            {t.icon}
          </button>
        </span>
      ))}
      <div className="swatch-pair" title="Current color">
        <span style={{ background: color === 0 ? "repeating-conic-gradient(#252528 0 25%, #1d1d20 0 50%) 50% / 8px 8px" : cssColor(sprite, color) }} />
        <span style={{ background: "#0c0c0d" }} />
      </div>
    </nav>
  );
}

export function ToolOptions({ sprite }: { sprite: Sprite }) {
  const { tool, brush, filled, zoom, onion, grid, set } = useStore();
  const t = TOOLS.find((x) => x.id === tool)!;
  return (
    <div className="toolopts">
      <span className="label">{t.label}</span>
      {(tool === "pencil" || tool === "eraser" || tool === "line") && (
        <label className="row">
          Size <input className="field num" type="number" min={1} max={16} value={brush} onChange={(e) => set({ brush: Math.max(1, Math.min(16, +e.target.value || 1)) })} />
        </label>
      )}
      {(tool === "rect" || tool === "ellipse") && (
        <label className="check"><input type="checkbox" checked={filled} onChange={(e) => set({ filled: e.target.checked })} /> Filled</label>
      )}
      <span className="vsep" />
      <label className="check"><input type="checkbox" checked={grid} onChange={(e) => set({ grid: e.target.checked })} /> Grid</label>
      <label className="check"><input type="checkbox" checked={onion} onChange={(e) => set({ onion: e.target.checked })} /> Onion skin</label>
      <span className="grow" />
      <button className="icon-btn" title="Zoom out  −" onClick={() => set({ zoom: Math.max(1, zoom - Math.max(1, Math.round(zoom * 0.25))) })}><Minus {...I} /></button>
      <span className="mono" style={{ width: 44, textAlign: "center", color: "var(--text)" }}>{zoom * 100}%</span>
      <button className="icon-btn" title="Zoom in  +" onClick={() => set({ zoom: Math.min(64, zoom + Math.max(1, Math.round(zoom * 0.25))) })}><Plus {...I} /></button>
      <button className="btn sm ghost" title="Fit" onClick={() => set({ zoom: Math.max(1, Math.min(32, Math.floor(560 / Math.max(sprite.width, sprite.height)))) })}>Fit</button>
    </div>
  );
}

export function LayersPanel({ sprite }: { sprite: Sprite }) {
  const { session, layerId, set } = useStore();
  if (!session) return null;
  const layers = [...sprite.layers].reverse();
  const upd = (id: string, patch: Record<string, unknown>) => session.dispatch({ t: "layer.update", id, patch });
  const sel = sprite.layers.find((l) => l.id === layerId);
  return (
    <section className="panel">
      <header>
        <h3>Layers</h3>
        <span className="meta">{sprite.layers.length}</span>
        <span className="tools">
          <button className="icon-btn" title="New layer" onClick={() => void session.tool("layer_add", { name: `Layer ${sprite.layers.length + 1}`, role: "base", ...(sel ? { above: sel.id } : {}) })}><Plus {...I} /></button>
          <button className="icon-btn" title="Duplicate layer" disabled={!sel} onClick={() => sel && void session.tool("layer_duplicate", { layer: sel.id })}><Copy {...I} /></button>
          <button className="icon-btn" title="Move up" disabled={!sel} onClick={() => sel && session.dispatch({ t: "layer.move", id: sel.id, index: Math.min(sprite.layers.length - 1, sprite.layers.indexOf(sel) + 1) })}><ArrowUp {...I} /></button>
          <button className="icon-btn" title="Move down" disabled={!sel} onClick={() => sel && session.dispatch({ t: "layer.move", id: sel.id, index: Math.max(0, sprite.layers.indexOf(sel) - 1) })}><ArrowDown {...I} /></button>
          <button className="icon-btn" title="Delete layer" disabled={!sel} onClick={() => sel && session.dispatch({ t: "layer.remove", id: sel.id })}><Trash2 {...I} /></button>
        </span>
      </header>
      <ul className="layers">
        {layers.map((l) => (
          <li key={l.id} className={l.id === layerId ? "on" : ""} onClick={() => set({ layerId: l.id })}>
            <button className="icon-btn" title={l.visible ? "Hide" : "Show"} onClick={(e) => { e.stopPropagation(); upd(l.id, { visible: !l.visible }); }}>{l.visible ? <Eye {...I} size={14} /> : <EyeOff {...I} size={14} />}</button>
            <button className="icon-btn" title={l.locked ? "Unlock" : "Lock"} onClick={(e) => { e.stopPropagation(); upd(l.id, { locked: !l.locked }); }}>{l.locked ? <Lock {...I} size={14} /> : <LockOpen {...I} size={14} style={{ opacity: 0.35 }} />}</button>
            <span className={`name${l.visible ? "" : " hidden"}`} onDoubleClick={() => { const n = prompt("Layer name", l.name); if (n) upd(l.id, { name: n }); }}>{l.name}</span>
            <span className="role">{l.role}</span>
          </li>
        ))}
      </ul>
      {sel && (
        <div className="row" style={{ marginTop: 12 }}>
          <span className="muted" style={{ width: 52 }}>Opacity</span>
          <input type="range" className="grow" min={0} max={1} step={0.05} value={sel.opacity} onChange={(e) => upd(sel.id, { opacity: +e.target.value })} />
          <span className="mono muted" style={{ width: 32, textAlign: "right" }}>{Math.round(sel.opacity * 100)}</span>
        </div>
      )}
      {sel && (
        <div className="row">
          <span className="muted" style={{ width: 52 }}>Blend</span>
          <select className="field" value={sel.blend} onChange={(e) => upd(sel.id, { blend: e.target.value })}>
            {["normal", "multiply", "screen", "add", "overlay"].map((b) => <option key={b} value={b}>{b[0]!.toUpperCase() + b.slice(1)}</option>)}
          </select>
        </div>
      )}
    </section>
  );
}

export function PalettePanel({ sprite }: { sprite: Sprite }) {
  const { session, color, set } = useStore();
  if (!session) return null;
  const indexed = sprite.colorMode === "indexed";
  const colors = sprite.palette.colors;
  const editSel = indexed && typeof color === "number" && color > 0;
  const hex = typeof color === "number" ? toHex(colors[color] ?? 0).slice(0, 7) : color;
  return (
    <section className="panel">
      <header>
        <h3>Palette</h3>
        <span className="meta">{colors.length - 1}</span>
        <span className="tools">
          <button className="icon-btn" title="Add current color" onClick={() => session.dispatch({ t: "palette.set", colors: [...colors, parseHex(typeof color === "string" ? color : toHex(colors[color as number] ?? 0xffffffff))] })}><Plus {...I} /></button>
        </span>
      </header>
      <div className="swatches">
        {colors.map((c, i) =>
          i === 0 ? (
            <button key={i} className={`sw clear${color === 0 ? " on" : ""}`} title="0  transparent" onClick={() => set({ color: 0 })} />
          ) : (
            <button key={i} className={`sw${color === (indexed ? i : toHex(c).slice(0, 7)) ? " on" : ""}`} style={{ background: cssColor(sprite, indexed ? i : c) }} title={`${i}  ${toHex(c).slice(0, 7)}`} onClick={() => set({ color: indexed ? i : toHex(c).slice(0, 7) })} />
          ),
        )}
      </div>
      <div className="row" style={{ marginTop: 12 }}>
        <input type="color" value={hex} disabled={indexed && !editSel} onChange={(e) => {
          if (!indexed) return set({ color: e.target.value });
          const next = [...colors];
          next[color as number] = parseHex(e.target.value);
          session.dispatch({ t: "palette.set", colors: next });
        }} />
        <span className="mono secondary">{color === 0 ? "transparent" : hex}</span>
        <span className="grow" />
        {indexed && <span className="mono muted">#{String(color)}</span>}
      </div>
      {sprite.palette.ramps.length > 0 && (
        <div className="ramps">
          {sprite.palette.ramps.map((r) => (
            <div key={r.id} className="ramp" title={r.name}>
              <div className="cells">
                {r.indices.map((ix) => <span key={ix} style={{ background: cssColor(sprite, indexed ? ix : (colors[ix] ?? 0)) }} onClick={() => set({ color: indexed ? ix : toHex(colors[ix] ?? 0).slice(0, 7) })} />)}
              </div>
              <span className="rname">{r.name}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function Thumb({ sprite, index, rev }: { sprite: Sprite; index: number; rev: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    const f = sprite.frames[index];
    if (!c || !f) return;
    const img = composite(sprite, f.id, { includeNonExportable: false });
    c.width = img.width;
    c.height = img.height;
    c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  }, [sprite, index, rev]);
  return <canvas ref={ref} />;
}

export function Timeline({ sprite }: { sprite: Sprite }) {
  const { session, frame, playing, set, previewTag, rev } = useStore();
  const [dur, setDur] = useState("");
  // Thumbnails refresh lazily so drawing stays responsive.
  const [thumbRev, setThumbRev] = useState(rev);
  useEffect(() => {
    const t = setTimeout(() => setThumbRev(rev), 250);
    return () => clearTimeout(t);
  }, [rev]);
  const tagOf = useMemo(() => sprite.frames.map((_, i) => sprite.tags.some((t) => i >= t.from && i <= t.to)), [sprite, rev]);
  if (!session) return null;
  const f = sprite.frames[frame];
  const addFrame = (copy: boolean) => session.dispatch({ t: "frame.add", frame: { id: newId("frm"), durationMs: f?.durationMs ?? 100 }, index: frame + 1, ...(copy && f ? { copyFrom: f.id } : {}) }) && set({ frame: frame + 1 });
  return (
    <section className="timeline">
      <div className="bar">
        <button className="icon-btn" title="Play  Enter" onClick={() => set({ playing: !playing })}>{playing ? <Pause {...I} /> : <Play {...I} />}</button>
        <button className="icon-btn" title="New frame" onClick={() => addFrame(false)}><Plus {...I} /></button>
        <button className="icon-btn" title="Duplicate frame" onClick={() => addFrame(true)}><CopyPlus {...I} /></button>
        <button className="icon-btn" title="Delete frame" disabled={sprite.frames.length < 2} onClick={() => f && session.dispatch({ t: "frame.remove", id: f.id })}><Trash2 {...I} /></button>
        <span className="vsep" />
        <label className="row secondary">
          Duration <input className="field num" type="number" min={10} max={5000} value={dur || f?.durationMs || 100} onChange={(e) => setDur(e.target.value)} onBlur={() => { if (f && dur) session.dispatch({ t: "frame.update", id: f.id, patch: { durationMs: Math.max(10, +dur) } }); setDur(""); }} />
          <span className="muted">ms</span>
        </label>
        <span className="vsep" />
        <button className={`tag-chip${previewTag === null ? " on" : ""}`} onClick={() => set({ previewTag: null })}>All frames</button>
        {sprite.tags.map((t) => (
          <button key={t.id} className={`tag-chip${previewTag === t.name ? " on" : ""}`} onClick={() => set({ previewTag: t.name, frame: t.from })}>
            {t.name}<span className="mono">{t.from}–{t.to}</span>
          </button>
        ))}
        <button className="btn sm ghost" onClick={() => { const n = prompt("Tag name (current frame to last)", "run"); if (n) void session.tool("tag_set", { name: n, from: frame, to: sprite.frames.length - 1 }); }}>
          <Plus {...I} size={14} /> Tag
        </button>
      </div>
      <div className="frames">
        {sprite.frames.map((fr, i) => (
          <button key={fr.id} className={`frame-cell${i === frame ? " on" : ""}`} onClick={() => set({ frame: i })} title={`Frame ${i} · ${fr.durationMs} ms`}>
            <Thumb sprite={sprite} index={i} rev={thumbRev} />
            <span className="meta"><span>{i}</span><span>{fr.durationMs}</span></span>
            <span className={`tagline${tagOf[i] ? " tagged" : ""}`} />
          </button>
        ))}
      </div>
    </section>
  );
}
