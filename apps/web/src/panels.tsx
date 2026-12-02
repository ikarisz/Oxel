import { newId, parseHex, toHex, type Sprite } from "@oxel/core";
import { useState } from "react";
import { cssColor } from "./canvas-view";
import { useStore, type ToolName } from "./store";

const TOOLS: { id: ToolName; label: string; key: string }[] = [
  { id: "pencil", label: "Pencil", key: "B" },
  { id: "eraser", label: "Eraser", key: "E" },
  { id: "line", label: "Line", key: "L" },
  { id: "rect", label: "Rect", key: "R" },
  { id: "ellipse", label: "Ellipse", key: "O" },
  { id: "fill", label: "Fill", key: "G" },
  { id: "picker", label: "Pick", key: "I" },
];

export function Toolbar() {
  const { tool, brush, filled, zoom, onion, grid, set, session } = useStore();
  return (
    <div className="toolbar">
      {TOOLS.map((t) => (
        <button key={t.id} className={tool === t.id ? "on" : ""} title={`${t.label} (${t.key})`} onClick={() => set({ tool: t.id })}>
          {t.label}
        </button>
      ))}
      <span className="sep" />
      <label title="Brush size ([ ])">
        size <input type="number" min={1} max={16} value={brush} onChange={(e) => set({ brush: Math.max(1, Math.min(16, +e.target.value || 1)) })} />
      </label>
      <label><input type="checkbox" checked={filled} onChange={(e) => set({ filled: e.target.checked })} /> filled</label>
      <span className="sep" />
      <button onClick={() => set({ zoom: Math.max(1, zoom - (zoom > 8 ? 4 : 1)) })}>−</button>
      <span className="muted">{zoom}x</span>
      <button onClick={() => set({ zoom: Math.min(48, zoom + (zoom >= 8 ? 4 : 1)) })}>+</button>
      <label><input type="checkbox" checked={grid} onChange={(e) => set({ grid: e.target.checked })} /> grid</label>
      <label><input type="checkbox" checked={onion} onChange={(e) => set({ onion: e.target.checked })} /> onion</label>
      <span className="sep" />
      <button title="Undo (Ctrl+Z)" onClick={() => session?.undo()}>Undo</button>
      <button title="Redo (Ctrl+Y)" onClick={() => session?.redo()}>Redo</button>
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
        Layers
        <span>
          <button title="Add layer" onClick={async () => { await session.tool("layer_add", { name: `Layer ${sprite.layers.length + 1}`, role: "base", ...(sel ? { above: sel.id } : {}) }); }}>+</button>
          <button title="Duplicate" disabled={!sel} onClick={() => sel && session.tool("layer_duplicate", { layer: sel.id })}>⧉</button>
          <button title="Move up" disabled={!sel} onClick={() => sel && session.dispatch({ t: "layer.move", id: sel.id, index: Math.min(sprite.layers.length - 1, sprite.layers.indexOf(sel) + 1) })}>↑</button>
          <button title="Move down" disabled={!sel} onClick={() => sel && session.dispatch({ t: "layer.move", id: sel.id, index: Math.max(0, sprite.layers.indexOf(sel) - 1) })}>↓</button>
          <button title="Delete" disabled={!sel} onClick={() => sel && confirm(`Delete layer "${sel.name}"?`) && session.dispatch({ t: "layer.remove", id: sel.id })}>✕</button>
        </span>
      </header>
      <ul className="layers">
        {layers.map((l) => (
          <li key={l.id} className={l.id === layerId ? "on" : ""} onClick={() => set({ layerId: l.id })}>
            <button className="eye" title="Visible" onClick={(e) => { e.stopPropagation(); upd(l.id, { visible: !l.visible }); }}>{l.visible ? "◉" : "○"}</button>
            <button className="eye" title="Lock" onClick={(e) => { e.stopPropagation(); upd(l.id, { locked: !l.locked }); }}>{l.locked ? "🔒" : "·"}</button>
            <span className="name" onDoubleClick={() => { const n = prompt("Layer name", l.name); if (n) upd(l.id, { name: n }); }}>{l.name}</span>
            <span className="muted small">{l.role}{l.exportable ? "" : " · no-export"}</span>
          </li>
        ))}
      </ul>
      {sel && (
        <div className="row small">
          opacity <input type="range" min={0} max={1} step={0.05} value={sel.opacity} onChange={(e) => upd(sel.id, { opacity: +e.target.value })} />
          <select value={sel.blend} onChange={(e) => upd(sel.id, { blend: e.target.value })}>
            {["normal", "multiply", "screen", "add", "overlay"].map((b) => <option key={b}>{b}</option>)}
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
  return (
    <section className="panel">
      <header>
        Palette <span className="muted small">{colors.length - 1} colors</span>
        <span>
          <button title="Add color" onClick={() => session.dispatch({ t: "palette.set", colors: [...colors, parseHex(typeof color === "string" ? color : toHex(colors[color as number] ?? 0xffffffff))] })}>+</button>
        </span>
      </header>
      <div className="swatches">
        {colors.map((c, i) =>
          i === 0 ? (
            <button key={i} className={`sw clear ${color === 0 ? "on" : ""}`} title="0 = transparent" onClick={() => set({ color: 0 })} />
          ) : (
            <button key={i} className={`sw ${color === (indexed ? i : toHex(c).slice(0, 7)) ? "on" : ""}`} style={{ background: cssColor(sprite, indexed ? i : c) }} title={`${i} ${toHex(c)}`} onClick={() => set({ color: indexed ? i : toHex(c).slice(0, 7) })} />
          ),
        )}
      </div>
      <div className="row small">
        {indexed ? (
          editSel && (
            <label>
              edit #{color as number}{" "}
              <input type="color" value={toHex(colors[color as number] ?? 0).slice(0, 7)} onChange={(e) => { const next = [...colors]; next[color as number] = parseHex(e.target.value); session.dispatch({ t: "palette.set", colors: next }); }} />
            </label>
          )
        ) : (
          <input type="color" value={typeof color === "string" ? color : "#ffffff"} onChange={(e) => set({ color: e.target.value })} />
        )}
      </div>
      {sprite.palette.ramps.length > 0 && (
        <div className="ramps small">
          {sprite.palette.ramps.map((r) => (
            <div key={r.id} className="ramp" title={r.name}>
              {r.indices.map((ix) => <span key={ix} style={{ background: cssColor(sprite, indexed ? ix : colors[ix] ?? 0) }} onClick={() => set({ color: indexed ? ix : toHex(colors[ix] ?? 0).slice(0, 7) })} />)}
              <em>{r.name}</em>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function Timeline({ sprite }: { sprite: Sprite }) {
  const { session, frame, playing, set, previewTag } = useStore();
  const [dur, setDur] = useState<string>("");
  if (!session) return null;
  const f = sprite.frames[frame];
  const addFrame = (copy: boolean) => session.dispatch({ t: "frame.add", frame: { id: newId("frm"), durationMs: f?.durationMs ?? 100 }, index: frame + 1, ...(copy && f ? { copyFrom: f.id } : {}) }) && set({ frame: frame + 1 });
  return (
    <section className="timeline">
      <div className="row">
        <button onClick={() => set({ playing: !playing })} title="Play (Enter)">{playing ? "■ Stop" : "▶ Play"}</button>
        <button onClick={() => addFrame(false)} title="New empty frame">+ frame</button>
        <button onClick={() => addFrame(true)} title="Duplicate frame">⧉ dup</button>
        <button disabled={sprite.frames.length < 2} onClick={() => f && session.dispatch({ t: "frame.remove", id: f.id })}>✕</button>
        <label className="small">
          ms <input type="number" min={10} max={5000} value={dur || f?.durationMs || 100} onChange={(e) => setDur(e.target.value)} onBlur={() => { if (f && dur) session.dispatch({ t: "frame.update", id: f.id, patch: { durationMs: Math.max(10, +dur) } }); setDur(""); }} />
        </label>
        <span className="sep" />
        <span className="small muted">tags:</span>
        <button className={previewTag === null ? "on" : ""} onClick={() => set({ previewTag: null })}>all</button>
        {sprite.tags.map((t) => (
          <button key={t.id} className={previewTag === t.name ? "on" : ""} onClick={() => set({ previewTag: t.name, frame: t.from })}>{t.name} {t.from}–{t.to}</button>
        ))}
        <button title="Tag selected range" onClick={() => { const n = prompt("Tag name (uses frames from current to end)", "anim"); if (n) session.tool("tag_set", { name: n, from: frame, to: sprite.frames.length - 1 }); }}>+ tag</button>
      </div>
      <div className="frames">
        {sprite.frames.map((fr, i) => {
          const tag = sprite.tags.find((t) => i >= t.from && i <= t.to);
          return (
            <button key={fr.id} className={`frame ${i === frame ? "on" : ""}`} onClick={() => set({ frame: i })} title={`${fr.durationMs}ms`}>
              {i}
              {tag && <i className="tagbar" />}
            </button>
          );
        })}
      </div>
    </section>
  );
}
