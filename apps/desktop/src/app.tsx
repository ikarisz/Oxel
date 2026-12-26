import { LIMITS, type Command, type Sprite } from "@oxel/core";
import {
  Box,
  Brush,
  Download,
  Maximize2,
  PanelRight,
  Puzzle,
  Save,
  Settings2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import pkg from "../package.json";
import { ByokModal } from "./byok";
import { CanvasView, nudgeActiveBrushSize, transformSelection } from "./canvas-view";
import { ClaudePanel } from "./claude-panel";
import { BrushStudioModal, useBrushStore } from "./features/brushes";
import { Convert3DModal } from "./features/convert3d";
import { PluginManagerModal, usePluginStore } from "./features/plugins";
import {
  closeDocument,
  confirmDiscardIfDirty,
  EXPORTS,
  exportAs,
  importImageFile,
  newDocumentConfirmed,
  openDialog,
  openDroppedPxl,
  save,
  type ExportKind,
} from "./files";
import { isMac, mod, native, onWindowClose, setWindowTitle } from "./native";
import { LayersPanel, PalettePanel, Timeline, ToolOptions, ToolRail, TOOLS } from "./panels";
import { Preview } from "./preview";
import { Settings } from "./settings";
import { stepZoom, useStore } from "./store";
import { createSprite, Welcome } from "./welcome";

const I = { size: 15, strokeWidth: 1.5 };

function Mark() {
  return (
    <svg viewBox="0 0 12 12" shapeRendering="crispEdges" aria-hidden>
      <path
        fill="currentColor"
        d="M4 0h4v1H4zM2 1h8v1H2zM1 2h3v1H1zM8 2h3v1H8zM1 3h2v1H1zM9 3h2v1H9zM0 4h2v4H0zM10 4h2v4h-2zM1 8h2v1H1zM9 8h2v1H9zM1 9h3v1H1zM8 9h3v1H8zM2 10h8v1H2zM4 11h4v1H4z"
      />
      <path fill="#f2662e" d="M6 3h2v2H6z" />
    </svg>
  );
}

function ResizeCanvasModal({ sprite, onClose }: { sprite: Sprite; onClose(): void }) {
  const { session } = useStore();
  const [w, setW] = useState(sprite.width);
  const [h, setH] = useState(sprite.height);
  const [anchor, setAnchor] = useState<"tl" | "c">("c");

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [onClose]);

  const apply = () => {
    if (!session) return;
    const nw = Math.max(1, Math.min(LIMITS.maxSize, Math.round(w) || sprite.width));
    const nh = Math.max(1, Math.min(LIMITS.maxSize, Math.round(h) || sprite.height));
    if (nw !== sprite.width || nh !== sprite.height) {
      session.dispatch({ t: "sprite.resize", width: nw, height: nh, anchor });
    }
    onClose();
  };

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ width: "min(400px, calc(100vw - 32px))" }} role="dialog" aria-label="Resize canvas">
        <header>
          <Maximize2 {...I} />
          <h2>Resize canvas</h2>
          <span className="grow" />
          <button className="icon-btn" title="Close  Esc" onClick={onClose}>
            <X {...I} />
          </button>
        </header>
        <section>
          <div className="row">
            <span className="muted" style={{ width: 64 }}>
              Width
            </span>
            <input className="field num" type="number" min={1} max={LIMITS.maxSize} value={w} onChange={(e) => setW(+e.target.value)} />
            <span className="mono muted" style={{ fontSize: 11 }}>
              px
            </span>
          </div>
          <div className="row">
            <span className="muted" style={{ width: 64 }}>
              Height
            </span>
            <input className="field num" type="number" min={1} max={LIMITS.maxSize} value={h} onChange={(e) => setH(+e.target.value)} />
            <span className="mono muted" style={{ fontSize: 11 }}>
              px
            </span>
          </div>
          <div className="row">
            <span className="muted" style={{ width: 64 }}>
              Anchor
            </span>
            <div className="seg">
              <button className={anchor === "tl" ? "on" : ""} onClick={() => setAnchor("tl")}>
                Top-left
              </button>
              <button className={anchor === "c" ? "on" : ""} onClick={() => setAnchor("c")}>
                Center
              </button>
            </div>
          </div>
          <div className="row" style={{ marginTop: 16, justifyContent: "flex-end" }}>
            <button className="btn sm ghost" onClick={onClose}>
              Cancel
            </button>
            <button className="btn sm primary" onClick={apply}>
              Resize
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

function ExportModal({ sprite, onClose }: { sprite: Sprite; onClose(): void }) {
  const { previewTag } = useStore();
  const [kind, setKind] = useState<ExportKind>("sheet");
  const [tag, setTag] = useState<string>(previewTag ?? "");
  const [scale, setScale] = useState<number>(1);
  const [padding, setPadding] = useState<number>(0);
  const [includeNormalSheet, setIncludeNormalSheet] = useState<boolean>(false);

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [onClose]);

  const runExport = async () => {
    onClose();
    await exportAs(kind, undefined, {
      tag: tag || null,
      scale,
      padding,
      includeNormalSheet,
    });
  };

  const supportsNormal = kind !== "gif" && kind !== "frame";
  const supportsScale = kind === "sheet" || kind === "sheet4x" || kind === "gif" || kind === "frame";

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ width: "min(460px, calc(100vw - 32px))" }} role="dialog" aria-label="Export sprite">
        <header>
          <Download {...I} />
          <h2>Export sprite</h2>
          <span className="grow" />
          <button className="icon-btn" title="Close  Esc" onClick={onClose}>
            <X {...I} />
          </button>
        </header>
        <section>
          <div className="row">
            <span className="muted" style={{ width: 84 }}>
              Format
            </span>
            <select
              className="field"
              value={kind}
              onChange={(e) => {
                const next = e.target.value as ExportKind;
                setKind(next);
                if (next === "sheet4x" || next === "gif") setScale(4);
                else setScale(1);
              }}
            >
              {EXPORTS.map((e) => (
                <option key={e.kind} value={e.kind}>
                  {e.label} (.{e.kind === "gif" ? "gif" : e.ext})
                </option>
              ))}
            </select>
          </div>
          <div className="row">
            <span className="muted" style={{ width: 84 }}>
              Animation
            </span>
            <select className="field" value={tag} onChange={(e) => setTag(e.target.value)}>
              <option value="">All frames ({sprite.frames.length})</option>
              {sprite.tags.map((t) => (
                <option key={t.id} value={t.name}>
                  {t.name} (frames {t.from + 1}–{t.to + 1})
                </option>
              ))}
            </select>
          </div>
          {supportsScale && (
            <div className="row">
              <span className="muted" style={{ width: 84 }}>
                Scale
              </span>
              <div className="seg">
                {[1, 2, 4, 8].map((s) => (
                  <button key={s} className={scale === s ? "on" : ""} onClick={() => setScale(s)}>
                    {s}×
                  </button>
                ))}
              </div>
            </div>
          )}
          {kind !== "frame" && kind !== "gif" && (
            <div className="row">
              <span className="muted" style={{ width: 84 }}>
                Padding
              </span>
              <input
                className="field num"
                type="number"
                min={0}
                max={32}
                value={padding}
                onChange={(e) => setPadding(Math.max(0, Math.min(32, +e.target.value || 0)))}
              />
              <span className="mono muted" style={{ fontSize: 11 }}>
                px
              </span>
            </div>
          )}
          {supportsNormal && (
            <div className="row" style={{ marginTop: 12 }}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={includeNormalSheet}
                  onChange={(e) => setIncludeNormalSheet(e.target.checked)}
                />
                Also export normal map sheet (_n.png)
              </label>
            </div>
          )}
          <div className="row" style={{ marginTop: 16, justifyContent: "flex-end" }}>
            <button className="btn sm ghost" onClick={onClose}>
              Cancel
            </button>
            <button className="btn sm primary" onClick={() => void runExport()}>
              <Download size={14} strokeWidth={1.5} /> Export
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

function NewSpriteInline() {
  return (
    <div style={{ display: "grid", placeItems: "center", height: "100%" }}>
      <div style={{ textAlign: "center", color: "var(--text-2)" }}>
        <p style={{ margin: "0 0 12px" }}>Empty document. Choose a canvas size to start</p>
        <div className="row" style={{ justifyContent: "center" }}>
          {[16, 32, 48, 64, 128].map((n) => (
            <button key={n} className="btn sm mono" onClick={() => void createSprite(n, n)}>
              {n}×{n}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function App() {
  const st = useStore();
  const {
    session,
    rev,
    status,
    claudeOpen,
    settingsOpen,
    byokOpen,
    convert3dOpen,
    pluginsOpen,
    brushStudioOpen,
    resizeOpen,
    exportModalOpen,
    hover,
    zoom,
    selection,
    mcp,
    mcpBusy,
    set,
  } = st;
  const sprite = session?.doc.sprite ?? null;
  void rev;

  // Confirm before OS window close if unsaved changes exist.
  useEffect(() => {
    return onWindowClose(() => confirmDiscardIfDirty("quit Oxel"));
  }, []);

  // Global workstation keyboard shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useStore.getState();
      const cmd = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      const el = e.target instanceof Element ? e.target : null;

      if (e.key === "Escape") {
        if (s.settingsOpen || s.byokOpen || s.convert3dOpen || s.pluginsOpen || s.brushStudioOpen || s.resizeOpen || s.exportModalOpen) {
          return s.set({
            settingsOpen: false,
            byokOpen: false,
            convert3dOpen: false,
            pluginsOpen: false,
            brushStudioOpen: false,
            resizeOpen: false,
            exportModalOpen: false,
          });
        }
        if (s.selection) {
          s.clearSelection();
        }
        return;
      }

      if (cmd && k === "o") return e.preventDefault(), void openDialog();
      if (cmd && k === "n") return e.preventDefault(), void newDocumentConfirmed();
      if (cmd && k === ",") return e.preventDefault(), s.set({ settingsOpen: true });
      if (cmd && k === "j") return e.preventDefault(), s.set({ claudeOpen: !s.claudeOpen });

      if (el?.closest("input, textarea, select")) return;
      const ses = s.session;
      if (!ses) return;

      if (cmd && k === "s") return e.preventDefault(), void save(e.shiftKey);
      if (cmd && k === "e") return e.preventDefault(), s.set({ exportModalOpen: true });
      if (cmd && k === "z") return e.preventDefault(), void (e.shiftKey ? ses.redo() : ses.undo());
      if (cmd && k === "y") return e.preventDefault(), void ses.redo();

      if (cmd && k === "a" && ses.doc.sprite) {
        e.preventDefault();
        const sp = ses.doc.sprite;
        const mask = new Uint8Array(sp.width * sp.height).fill(1);
        s.set({ selection: { mask, width: sp.width, height: sp.height, bounds: { x: 0, y: 0, w: sp.width, h: sp.height } } });
        return;
      }
      if (cmd && k === "d") {
        e.preventDefault();
        s.clearSelection();
        return;
      }
      if (cmd || e.altKey) return;

      // Never hijack Enter when a button or interactive element has focus.
      if (e.key === "Enter") {
        if (el?.closest("button, a, [role='button']")) return;
        s.set({ playing: !s.playing });
        return;
      }

      if ((e.key === "Delete" || e.key === "Backspace") && s.selection && ses.doc.sprite && s.layerId) {
        const fid = ses.doc.sprite.frames[s.frame]?.id;
        if (fid) {
          e.preventDefault();
          transformSelection(ses, ses.doc.sprite, s.layerId, fid, s.selection, "clear");
        }
        return;
      }

      const n = ses.doc.sprite?.frames.length ?? 1;
      const t = TOOLS.find((x) => x.key.toLowerCase() === k);
      if (t) s.set({ tool: t.id });
      else if (k === "x") s.swapColors();
      else if (e.key === "[") nudgeActiveBrushSize(-1);
      else if (e.key === "]") nudgeActiveBrushSize(1);
      else if (e.key === ",") s.set({ frame: (s.frame - 1 + n) % n });
      else if (e.key === ".") s.set({ frame: (s.frame + 1) % n });
      else if (e.key === "=" || e.key === "+") s.set({ zoom: stepZoom(s.zoom, 1) });
      else if (e.key === "-") s.set({ zoom: stepZoom(s.zoom, -1) });
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  // Toast auto-dismiss
  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => set({ status: "" }), 4000);
    return () => clearTimeout(t);
  }, [status, set]);

  // Drag-and-drop: .pxl documents, .oxcel brush/plugin packs, and images (.png/.webp/.jpg).
  useEffect(() => {
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      e.preventDefault();
      const f = e.dataTransfer?.files[0];
      if (!f) return;
      if (/\.pxl$/i.test(f.name)) {
        void f.arrayBuffer().then((b) => openDroppedPxl(f.name, new Uint8Array(b)));
      } else if (/\.oxcel$/i.test(f.name)) {
        void f.text().then((raw) => {
          try {
            const bRes = useBrushStore.getState().importOxcel(raw);
            if (bRes.imported.length > 0) {
              useStore.getState().set({ status: `Imported ${bRes.imported.length} brush${bRes.imported.length === 1 ? "" : "es"} from ${f.name}` });
              return;
            }
          } catch {
            /* try plugin install next */
          }
          try {
            const pRes = usePluginStore.getState().installOxcel(raw);
            useStore.getState().set({
              status: `Installed ${pRes.installedPlugins.length} plugin(s) from ${f.name}`,
            });
          } catch (err) {
            useStore.getState().set({ status: `Could not import ${f.name}: ${String(err)}` });
          }
        });
      } else if (f.type.startsWith("image/")) {
        void importImageFile(f, !useStore.getState().session);
      }
    };
    addEventListener("dragover", over);
    addEventListener("drop", drop);
    return () => {
      removeEventListener("dragover", over);
      removeEventListener("drop", drop);
    };
  }, []);

  // Sync both document.title and native OS window title.
  const title = session ? `${session.name}${session.dirty ? " *" : ""} — Oxel` : "Oxel";
  useEffect(() => {
    void setWindowTitle(title);
  }, [title, rev]);

  const applyExternalCommands = (cmds: Command[], label: string) => {
    const ses = useStore.getState().session;
    if (!ses || !cmds.length) return;
    ses.dispatchBatch(cmds, label, "human");
  };

  const mcpPort = mcp?.url ? (() => {
    try {
      return new URL(mcp.url).port || "7428";
    } catch {
      return "7428";
    }
  })() : "";

  return (
    <div className="shell">
      <header className={`titlebar${isMac && native ? " mac" : ""}`} data-tauri-drag-region>
        <button
          className="brand"
          title={session ? "Return to Workstation Hub" : "Oxel"}
          onClick={() => {
            if (session) void closeDocument();
          }}
        >
          <Mark />
          <span>Oxel</span>
        </button>

        {session && (
          <span className="crumb" data-tauri-drag-region>
            <span className="muted">/</span>
            <span className="doc-name">{session.name}</span>
            {session.dirty && <span className="dot" title="Unsaved changes" />}
          </span>
        )}

        <span className="grow" data-tauri-drag-region />

        <span className="actions">
          <button
            className={`btn sm ghost${convert3dOpen ? " on" : ""}`}
            title="3D-to-2D Pixel Art & Animation Studio"
            onClick={() => set({ convert3dOpen: true })}
          >
            <Box size={14} strokeWidth={1.5} />
            3D-to-2D
          </button>
          <button
            className={`btn sm ghost${brushStudioOpen ? " on" : ""}`}
            title="Custom Brush Studio (.oxcel)"
            onClick={() => set({ brushStudioOpen: true })}
          >
            <Brush size={14} strokeWidth={1.5} />
            Brushes
          </button>
          <button
            className={`btn sm ghost${pluginsOpen ? " on" : ""}`}
            title="Plugins & Filters"
            onClick={() => set({ pluginsOpen: true })}
          >
            <Puzzle size={14} strokeWidth={1.5} />
            Plugins
          </button>

          {session && (
            <>
              <span className="vsep" />
              {sprite && (
                <button className="icon-btn" title="Resize canvas" onClick={() => set({ resizeOpen: true })}>
                  <Maximize2 size={15} strokeWidth={1.5} />
                </button>
              )}
              <button className="icon-btn" title={`Save  ${mod}S`} onClick={() => void save(false)}>
                <Save size={15} strokeWidth={1.5} />
              </button>
              <button
                className="btn sm"
                disabled={!sprite}
                onClick={() => set({ exportModalOpen: true })}
                title={`Export  ${mod}E`}
              >
                <Download size={14} strokeWidth={1.5} />
                Export
              </button>
              <button className="btn sm ghost" onClick={() => void closeDocument()}>
                Close
              </button>
            </>
          )}

          <span className="vsep" />
          <button className="icon-btn" title={`Settings  ${mod},`} onClick={() => set({ settingsOpen: true })}>
            <Settings2 size={15} strokeWidth={1.5} />
          </button>
          {session && (
            <button
              className={`icon-btn${claudeOpen ? " accent-on" : ""}`}
              title={`Toggle AI Assistant  ${mod}J`}
              onClick={() => set({ claudeOpen: !claudeOpen })}
            >
              <PanelRight size={15} strokeWidth={1.5} />
            </button>
          )}
        </span>
      </header>

      {!session ? (
        <Welcome />
      ) : (
        <div className={`workspace${claudeOpen ? " with-claude" : ""}`}>
          {sprite ? <ToolRail sprite={sprite} /> : <nav className="rail" />}
          <div className="stage">
            {sprite ? <ToolOptions sprite={sprite} /> : <div className="toolopts" />}
            <div
              style={{
                position: "relative",
                minHeight: 0,
                minWidth: 0,
                display: "grid",
                gridTemplateColumns: "minmax(0, 1fr)",
                gridTemplateRows: "minmax(0, 1fr)",
              }}
            >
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
      {!session && status && (
        <div className="toast" style={{ position: "fixed" }}>
          {status}
        </div>
      )}

      <footer className="statusbar">
        {sprite ? (
          <>
            <span className="coord">
              x <b>{hover ? String(hover[0]).padStart(3, " ") : "  –"}</b>  y <b>{hover ? String(hover[1]).padStart(3, " ") : "  –"}</b>
            </span>
            <span>
              {sprite.width}×{sprite.height}
            </span>
            <span>{sprite.colorMode}</span>
            <span>{Math.round(zoom * 100)}%</span>
            <span>
              frame {st.frame + 1}/{sprite.frames.length}
            </span>
            {selection && (
              <span>
                sel {selection.bounds.w}×{selection.bounds.h}
              </span>
            )}
          </>
        ) : (
          <span>Oxel {pkg.version}</span>
        )}
        <span className="grow" />
        {st.agent.status === "running" && <span style={{ color: "var(--accent)" }}>AI drawing</span>}
        <button
          className={`live${mcpBusy ? " busy" : mcp?.running ? " on" : ""}`}
          title="Local MCP server — click to configure"
          onClick={() => set({ settingsOpen: true })}
        >
          <i />
          {mcpBusy ? "MCP active" : mcp?.running ? `MCP :${mcpPort}` : "MCP off"}
        </button>
      </footer>

      {settingsOpen && <Settings />}
      {byokOpen && <ByokModal />}
      {resizeOpen && sprite && <ResizeCanvasModal sprite={sprite} onClose={() => set({ resizeOpen: false })} />}
      {exportModalOpen && sprite && <ExportModal sprite={sprite} onClose={() => set({ exportModalOpen: false })} />}
      <Convert3DModal
        open={convert3dOpen}
        onClose={() => set({ convert3dOpen: false })}
      />
      <BrushStudioModal
        open={brushStudioOpen}
        onClose={() => set({ brushStudioOpen: false })}
        sprite={sprite}
      />
      <PluginManagerModal
        open={pluginsOpen}
        onClose={() => set({ pluginsOpen: false })}
        sprite={sprite}
        activeLayerId={st.layerId}
        activeFrameId={sprite?.frames[st.frame]?.id ?? null}
        activeColor={st.color}
        onApplyCommands={applyExternalCommands}
      />
    </div>
  );
}
