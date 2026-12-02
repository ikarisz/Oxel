import { decodePxl, serializeSprite } from "@oxel/core";
import { Download, PanelRight, Settings2 } from "lucide-react";
import { useEffect, useState } from "react";
import { ByokModal } from "./byok";
import { CanvasView } from "./canvas-view";
import { ClaudePanel } from "./claude-panel";
import { EXPORTS, exportAs, newDocument, openDialog, save } from "./files";
import { isMac, mod, native } from "./native";
import { LayersPanel, PalettePanel, Timeline, ToolOptions, ToolRail, TOOLS } from "./panels";
import { Preview } from "./preview";
import { Settings } from "./settings";
import { useStore } from "./store";
import { createSprite, Welcome } from "./welcome";

function Mark() {
  return (
    <svg viewBox="0 0 12 12" shapeRendering="crispEdges" aria-hidden>
      <path fill="currentColor" d="M4 0h4v1H4zM2 1h8v1H2zM1 2h3v1H1zM8 2h3v1H8zM1 3h2v1H1zM9 3h2v1H9zM0 4h2v4H0zM10 4h2v4h-2zM1 8h2v1H1zM9 8h2v1H9zM1 9h3v1H1zM8 9h3v1H8zM2 10h8v1H2zM4 11h4v1H4z" />
      <path fill="#f2662e" d="M6 3h2v2H6z" />
    </svg>
  );
}

function ExportMenu({ onClose }: { onClose(): void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <>
      <div style={{ position: "fixed", inset: 0, zIndex: 4 }} onMouseDown={onClose} />
      <div className="menu" role="menu">
        {EXPORTS.map((e) => (
          <button key={e.kind} role="menuitem" onClick={() => { onClose(); void exportAs(e.kind); }}>
            {e.label}<span className="mono">.{e.kind === "gif" ? "gif" : e.ext}</span>
          </button>
        ))}
      </div>
    </>
  );
}

function NewSpriteInline() {
  return (
    <div style={{ display: "grid", placeItems: "center", height: "100%" }}>
      <div style={{ textAlign: "center", color: "var(--text-2)" }}>
        <p style={{ margin: "0 0 12px" }}>Empty document. Pick a size, or ask Claude on the right</p>
        <div className="row" style={{ justifyContent: "center" }}>
          {[16, 32, 48, 64, 128].map((n) => <button key={n} className="btn sm mono" onClick={() => void createSprite(n, n)}>{n}×{n}</button>)}
        </div>
      </div>
    </div>
  );
}

export function App() {
  const st = useStore();
  const { session, rev, status, claudeOpen, settingsOpen, byokOpen, hover, zoom, set } = st;
  const [exportOpen, setExportOpen] = useState(false);
  const sprite = session?.doc.sprite ?? null;
  void rev;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useStore.getState();
      const cmd = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (e.key === "Escape") return s.set({ settingsOpen: false });
      if (cmd && k === "o") return e.preventDefault(), void openDialog();
      if (cmd && k === "n") return e.preventDefault(), void newDocument();
      if (cmd && k === ",") return e.preventDefault(), s.set({ settingsOpen: true });
      if (cmd && k === "j") return e.preventDefault(), s.set({ claudeOpen: !s.claudeOpen });
      if ((e.target as HTMLElement).closest("input, textarea, select")) return;
      const ses = s.session;
      if (!ses) return;
      if (cmd && k === "s") return e.preventDefault(), void save(e.shiftKey);
      if (cmd && k === "e") return e.preventDefault(), setExportOpen(true);
      if (cmd && k === "z") return e.preventDefault(), e.shiftKey ? ses.redo() : void ses.undo();
      if (cmd && k === "y") return e.preventDefault(), ses.redo();
      if (cmd || e.altKey) return;
      const n = ses.doc.sprite?.frames.length ?? 1;
      const t = TOOLS.find((x) => x.key.toLowerCase() === k);
      if (t) s.set({ tool: t.id });
      else if (e.key === "[") s.set({ brush: Math.max(1, s.brush - 1) });
      else if (e.key === "]") s.set({ brush: Math.min(16, s.brush + 1) });
      else if (e.key === ",") s.set({ frame: (s.frame - 1 + n) % n });
      else if (e.key === ".") s.set({ frame: (s.frame + 1) % n });
      else if (e.key === "Enter") s.set({ playing: !s.playing });
      else if (e.key === "=" || e.key === "+") s.set({ zoom: Math.min(64, s.zoom + Math.max(1, Math.round(s.zoom * 0.25))) });
      else if (e.key === "-") s.set({ zoom: Math.max(1, s.zoom - Math.max(1, Math.round(s.zoom * 0.25))) });
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => set({ status: "" }), 4000);
    return () => clearTimeout(t);
  }, [status, set]);
  // Opening a .pxl by dropping it on the window.
  useEffect(() => {
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      e.preventDefault();
      const f = e.dataTransfer?.files[0];
      if (f && /\.pxl$/i.test(f.name)) void f.arrayBuffer().then((b) => useStore.getState().open(decodePxl(new Uint8Array(b))));
    };
    addEventListener("dragover", over);
    addEventListener("drop", drop);
    return () => {
      removeEventListener("dragover", over);
      removeEventListener("drop", drop);
    };
  }, []);

  const title = session ? session.name : "Oxel";
  useEffect(() => void (document.title = session ? `${title}${session.dirty ? " — edited" : ""}` : "Oxel"), [title, session, rev]);

  return (
    <div className="shell">
      <header className={`titlebar${isMac && native ? " mac" : ""}`} data-tauri-drag-region>
        <span className="brand" data-tauri-drag-region><Mark />Oxel</span>
        {session && (
          <span className="crumb" data-tauri-drag-region>
            <span className="muted">/</span>
            <span style={{ color: "var(--text)" }}>{session.name}</span>
            {session.dirty && <span className="dot" title="Unsaved changes" />}
          </span>
        )}
        <span className="grow" data-tauri-drag-region />
        <span className="actions">
          {session && (
            <>
              <button className="btn sm ghost" onClick={() => session && useStore.getState().close()}>Close</button>
              <button className="btn sm" disabled={!sprite} onClick={() => setExportOpen(true)} title={`Export  ${mod}E`}><Download size={14} strokeWidth={1.5} />Export</button>
            </>
          )}
          <button className="icon-btn" title={`Settings  ${mod},`} onClick={() => set({ settingsOpen: true })}><Settings2 size={16} strokeWidth={1.5} /></button>
          {session && <button className={`icon-btn${claudeOpen ? " on" : ""}`} title={`Claude  ${mod}J`} onClick={() => set({ claudeOpen: !claudeOpen })}><PanelRight size={16} strokeWidth={1.5} /></button>}
        </span>
        {exportOpen && <ExportMenu onClose={() => setExportOpen(false)} />}
      </header>

      {!session ? (
        <Welcome />
      ) : (
        <div className={`workspace${claudeOpen ? " with-claude" : ""}`}>
          {sprite ? <ToolRail sprite={sprite} /> : <nav className="rail" />}
          <div className="stage">
            {sprite ? <ToolOptions sprite={sprite} /> : <div className="toolopts" />}
            <div style={{ position: "relative", minHeight: 0, display: "grid" }}>
              {sprite ? <CanvasView /> : <NewSpriteInline />}
              {status && <div className="toast">{status}</div>}
            </div>
            {sprite && <Timeline sprite={sprite} />}
          </div>
          <div className="inspector">
            {sprite && <Preview sprite={sprite} />}
            {sprite && <LayersPanel sprite={sprite} />}
            {sprite && <PalettePanel sprite={sprite} />}
          </div>
          {claudeOpen && <ClaudePanel />}
        </div>
      )}
      {!session && status && <div className="toast" style={{ position: "fixed" }}>{status}</div>}

      <footer className="statusbar">
        {sprite ? (
          <>
            <span className="coord">x <b>{hover ? String(hover[0]).padStart(3, " ") : "  –"}</b>  y <b>{hover ? String(hover[1]).padStart(3, " ") : "  –"}</b></span>
            <span>{sprite.width}×{sprite.height}</span>
            <span>{sprite.colorMode}</span>
            <span>{zoom * 100}%</span>
            <span>frame {st.frame + 1}/{sprite.frames.length}</span>
          </>
        ) : (
          <span>Oxel 0.2.0</span>
        )}
        <span className="grow" />
        {st.agent.status === "running" && <span style={{ color: "var(--accent)" }}>Claude is drawing</span>}
        <button className={`live${native ? " on" : ""}`} title="Local MCP server — click to configure" onClick={() => set({ settingsOpen: true })}><i />MCP {native ? "ready" : "off"}</button>
      </footer>

      {settingsOpen && <Settings />}
      {byokOpen && <ByokModal />}
    </div>
  );
}

/** Restore a dropped/imported document into the open session (kept for parity with web). */
export const restoreInto = (bytes: Uint8Array) => {
  const s = useStore.getState().session;
  const d = decodePxl(bytes);
  s?.dispatch({ t: "doc.restore", sprite: d.sprite ? serializeSprite(d.sprite) : null });
};
