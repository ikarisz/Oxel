import { LIMITS, type Command, type Sprite } from "@oxel/core";
import {
  Archive,
  Box,
  Brush,
  Cuboid,
  Download,
  ExternalLink,
  Grid,
  Home,
  Maximize2,
  Package,
  PanelRight,
  Plus,
  Puzzle,
  Redo2,
  Save,
  Settings2,
  Sun,
  Undo2,
  Volume2,
  X,
} from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import pkg from "../package.json";
import { CanvasView, nudgeActiveBrushSize, transformSelection } from "./canvas-view";
import { useBrushStore } from "./features/brushes/brush-store";
import { usePluginStore } from "./features/plugins/runtime";
import { useVaultStore } from "./features/vault/vault-store";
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
import { stepZoom, useStore } from "./store";
import { createSprite, Welcome } from "./welcome";
import { getPopoutKind, useWorkspaceTabs, WORKSPACE_TAB_META, type WorkspaceTabKind } from "./workspace-tabs";

const ByokModal = lazy(() => import("./byok").then((m) => ({ default: m.ByokModal })));
const ClaudePanel = lazy(() => import("./claude-panel").then((m) => ({ default: m.ClaudePanel })));
const Settings = lazy(() => import("./settings").then((m) => ({ default: m.Settings })));
const Studio3DWorkspace = lazy(() =>
  import("./features/studio3d/Studio3DWorkspace").then((m) => ({ default: m.Studio3DWorkspace })),
);
const Convert3DPanel = lazy(() =>
  import("./features/convert3d/Convert3DModal").then((m) => ({ default: m.Convert3DPanel })),
);
const BrushStudioModal = lazy(() =>
  import("./features/brushes/BrushStudioModal").then((m) => ({ default: m.BrushStudioModal })),
);
const PluginManagerModal = lazy(() =>
  import("./features/plugins/PluginManagerModal").then((m) => ({ default: m.PluginManagerModal })),
);
const TilesetModal = lazy(() =>
  import("./features/tileset/TilesetModal").then((m) => ({ default: m.TilesetModal })),
);
const SfxModal = lazy(() =>
  import("./features/audio/SfxModal").then((m) => ({ default: m.SfxModal })),
);
const LightingSandboxModal = lazy(() =>
  import("./features/lighting/LightingSandboxModal").then((m) => ({ default: m.LightingSandboxModal })),
);
const VaultModal = lazy(() =>
  import("./features/vault/VaultModal").then((m) => ({ default: m.VaultModal })),
);
const AtlasPipelineModal = lazy(() =>
  import("./features/pipeline/AtlasPipelineModal").then((m) => ({ default: m.AtlasPipelineModal })),
);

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
    tilesetOpen,
    sfxOpen,
    lightingOpen,
    vaultOpen,
    pipelineOpen,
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

  // Load user-saved brushes, plugins, and Raw Asset Vault index from disk on startup.
  useEffect(() => {
    void useBrushStore.getState().loadFromNativeDisk();
    void usePluginStore.getState().loadFromNativeDisk();
    void useVaultStore.getState().loadFromDisk();
  }, []);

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
        if (
          s.settingsOpen ||
          s.byokOpen ||
          s.convert3dOpen ||
          s.pluginsOpen ||
          s.brushStudioOpen ||
          s.tilesetOpen ||
          s.sfxOpen ||
          s.lightingOpen ||
          s.vaultOpen ||
          s.pipelineOpen ||
          s.resizeOpen ||
          s.exportModalOpen
        ) {
          return s.set({
            settingsOpen: false,
            byokOpen: false,
            convert3dOpen: false,
            pluginsOpen: false,
            brushStudioOpen: false,
            tilesetOpen: false,
            sfxOpen: false,
            lightingOpen: false,
            vaultOpen: false,
            pipelineOpen: false,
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

      const code = e.code;
      if (cmd && (k === "s" || code === "KeyS")) return e.preventDefault(), void save(e.shiftKey);
      if (cmd && (k === "e" || code === "KeyE")) return e.preventDefault(), s.set({ exportModalOpen: true });
      if (cmd && (k === "z" || code === "KeyZ")) return e.preventDefault(), void (e.shiftKey ? ses.redo() : ses.undo());
      if (cmd && (k === "y" || code === "KeyY")) return e.preventDefault(), void ses.redo();

      if (cmd && (k === "a" || code === "KeyA") && ses.doc.sprite) {
        e.preventDefault();
        const sp = ses.doc.sprite;
        const mask = new Uint8Array(sp.width * sp.height).fill(1);
        s.set({ selection: { mask, width: sp.width, height: sp.height, bounds: { x: 0, y: 0, w: sp.width, h: sp.height } } });
        return;
      }
      if (cmd && (k === "d" || code === "KeyD")) {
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
      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;
      // Multi-file drop or Shift-drop always ingests directly into Raw Asset Vault!
      if (files.length > 1 || e.shiftKey) {
        void (async () => {
          const vs = useVaultStore.getState();
          const added: string[] = [];
          for (const file of Array.from(files)) {
            const m = await vs.ingestFile(file);
            added.push(`${m.name} [${m.category}]`);
          }
          useStore.getState().set({ status: `Vaulted ${added.length} raw file(s): ${added.slice(0, 3).join(", ")}` });
        })();
        return;
      }
      const f = files[0]!;
      if (/\.pxl$/i.test(f.name)) {
        void f.arrayBuffer().then((b) => openDroppedPxl(f.name, new Uint8Array(b)));
      } else if (/\.oxcel$/i.test(f.name)) {
        void f.text().then((raw) => {
          try {
            const parts: string[] = [];
            try {
              const bRes = useBrushStore.getState().importOxcel(raw);
              if (bRes.imported.length > 0) {
                parts.push(`${bRes.imported.length} brush${bRes.imported.length === 1 ? "" : "es"}`);
              }
            } catch {
              /* package may contain only plugins/palette */
            }
            const parsed = JSON.parse(raw) as { plugins?: unknown[]; palette?: { colors?: string[] } };
            if (Array.isArray(parsed.plugins) && parsed.plugins.length > 0) {
              const ok = window.confirm(
                `Install ${parsed.plugins.length} plugin(s) from "${f.name}"?\n\nOnly install .oxcel plugin code from sources you trust.`,
              );
              if (ok) {
                const pRes = usePluginStore.getState().installOxcel(raw);
                if (pRes.installedPlugins.length > 0) {
                  parts.push(`${pRes.installedPlugins.length} plugin(s)`);
                }
              } else {
                parts.push("plugin install cancelled");
              }
            }
            if (parts.length > 0) {
              useStore.getState().set({ status: `Imported ${parts.join(", ")} from ${f.name}` });
            } else {
              useStore.getState().set({ status: `No brushes or plugins imported from ${f.name}` });
            }
          } catch (err) {
            useStore.getState().set({ status: `Could not import ${f.name}: ${String(err)}` });
          }
        });
      } else if (f.type.startsWith("image/")) {
        void importImageFile(f, !useStore.getState().session);
      } else {
        // Any other raw asset (.wav, .ogg, .mp3, .glb, .obj, .tmj, .ttf, shaders, etc.) -> auto-classify into Raw Vault!
        void useVaultStore
          .getState()
          .ingestFile(f)
          .then((m) => {
            useStore.getState().set({ status: `Vaulted "${m.name}" -> [${m.category}] ${m.summary}` });
          });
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

  const popoutKind = getPopoutKind();
  const { tabs, activeTabId, openTab, activateTab, closeTab, popoutTab } = useWorkspaceTabs();
  const [tabMenuOpen, setTabMenuOpen] = useState(false);

  const activeTabKind: WorkspaceTabKind =
    popoutKind ?? tabs.find((t) => t.id === activeTabId)?.kind ?? "home";

  const tabIcon = (kind: WorkspaceTabKind) => {
    switch (kind) {
      case "home": return <Home size={13} strokeWidth={1.5} />;
      case "pixel": return <Brush size={13} strokeWidth={1.5} />;
      case "studio3d": return <Cuboid size={13} strokeWidth={1.5} />;
      case "convert3d": return <Box size={13} strokeWidth={1.5} />;
      case "audio": return <Volume2 size={13} strokeWidth={1.5} />;
      case "vault": return <Archive size={13} strokeWidth={1.5} />;
      case "atlas": return <Package size={13} strokeWidth={1.5} />;
      case "tileset": return <Grid size={13} strokeWidth={1.5} />;
      case "lighting": return <Sun size={13} strokeWidth={1.5} />;
      case "brushes": return <Brush size={13} strokeWidth={1.5} />;
      case "plugins": return <Puzzle size={13} strokeWidth={1.5} />;
    }
  };

  const renderWorkspaceBody = (kind: WorkspaceTabKind) => {
    const closeThisTab = () => {
      if (popoutKind) window.close();
      else closeTab(`tab_${kind}`);
    };
    switch (kind) {
      case "home":
        return <Welcome />;
      case "pixel":
        if (!session) {
          return (
            <div style={{ display: "grid", placeItems: "center", height: "100%" }}>
              <div style={{ textAlign: "center" }}>
                <p className="muted">No 2D sprite open in this tab.</p>
                <div className="row" style={{ justifyContent: "center", gap: 8 }}>
                  <button className="btn sm primary" onClick={() => void createSprite(48, 48, "indexed")}>New 48×48 Sprite</button>
                  <button className="btn sm" onClick={() => openTab("home")}>Back to Home Hub</button>
                </div>
              </div>
            </div>
          );
        }
        return (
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
            {claudeOpen && (
              <Suspense fallback={null}>
                <ClaudePanel />
              </Suspense>
            )}
          </div>
        );
      case "studio3d":
        return (
          <Suspense fallback={null}>
            <Studio3DWorkspace />
          </Suspense>
        );
      case "convert3d":
        return (
          <div className="tab-studio-wrap">
            <div className="c3d-modal" style={{ width: "min(1160px, 100%)", height: "min(760px, 100%)" }}>
              <Suspense fallback={null}>
                <Convert3DPanel onClose={closeThisTab} />
              </Suspense>
            </div>
          </div>
        );
      case "audio":
        return (
          <Suspense fallback={null}>
            <SfxModal open embedded onClose={closeThisTab} />
          </Suspense>
        );
      case "vault":
        return (
          <Suspense fallback={null}>
            <VaultModal open embedded onClose={closeThisTab} />
          </Suspense>
        );
      case "atlas":
        return (
          <Suspense fallback={null}>
            <AtlasPipelineModal open embedded onClose={closeThisTab} sprite={sprite} />
          </Suspense>
        );
      case "tileset":
        return (
          <Suspense fallback={null}>
            <TilesetModal open embedded onClose={closeThisTab} sprite={sprite} />
          </Suspense>
        );
      case "lighting":
        return (
          <Suspense fallback={null}>
            <LightingSandboxModal open embedded onClose={closeThisTab} sprite={sprite} />
          </Suspense>
        );
      case "brushes":
        return (
          <Suspense fallback={null}>
            <BrushStudioModal open embedded onClose={closeThisTab} sprite={sprite} />
          </Suspense>
        );
      case "plugins":
        return (
          <Suspense fallback={null}>
            <PluginManagerModal
              open
              embedded
              onClose={closeThisTab}
              sprite={sprite}
              activeLayerId={st.layerId}
              activeFrameId={sprite?.frames[st.frame]?.id ?? null}
              activeColor={st.color}
              onApplyCommands={applyExternalCommands}
            />
          </Suspense>
        );
    }
  };

  return (
    <div className={`shell${popoutKind ? " popout" : ""}`}>
      <header className={`titlebar${isMac && native ? " mac" : ""}`} data-tauri-drag-region>
        <button
          className="brand"
          title="Home Hub"
          onClick={() => openTab("home")}
        >
          <Mark />
          <span>Oxel</span>
        </button>

        {session && activeTabKind === "pixel" && (
          <span className="crumb" data-tauri-drag-region>
            <span className="muted">/</span>
            <span className="doc-name">{session.name}</span>
            {session.dirty && <span className="dot" title="Unsaved changes" />}
          </span>
        )}

        <span className="grow" data-tauri-drag-region />

        <span className="actions">
          <button className="btn sm ghost" onClick={() => openTab("studio3d")} title="Open 3D Sculpt, Rig & Shader Studio">
            <Cuboid size={14} strokeWidth={1.5} /> 3D Studio
          </button>
          <button className="btn sm ghost" onClick={() => openTab("audio")} title="Open Pro Audio & SFX DAW">
            <Volume2 size={14} strokeWidth={1.5} /> Audio
          </button>
          <button className="btn sm ghost" onClick={() => openTab("vault")} title="Open Raw Asset Vault">
            <Archive size={14} strokeWidth={1.5} /> Vault
          </button>
          <button className="btn sm ghost" onClick={() => openTab("atlas")} title="Open Atlas Packer & Engine Sync">
            <Package size={14} strokeWidth={1.5} /> Atlas
          </button>

          {session && activeTabKind === "pixel" && (
            <>
              <span className="vsep" />
              <button
                className="icon-btn"
                title={`Undo  ${mod}Z`}
                disabled={!session.canUndo}
                onClick={() => session.undo()}
              >
                <Undo2 size={15} strokeWidth={1.5} />
              </button>
              <button
                className="icon-btn"
                title={`Redo  ${mod}Y`}
                disabled={!session.canRedo}
                onClick={() => session.redo()}
              >
                <Redo2 size={15} strokeWidth={1.5} />
              </button>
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
          {session && activeTabKind === "pixel" && (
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

      {!popoutKind && (
        <nav className="tabbar" aria-label="Workspace Tabs">
          {tabs.map((tab) => {
            const active = tab.id === activeTabId;
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={active}
                className={`tab-chip${active ? " on" : ""}`}
                onClick={() => activateTab(tab.id)}
              >
                {tabIcon(tab.kind)}
                <span>{tab.title}</span>
                {tab.kind !== "home" && (
                  <button
                    className="tab-act"
                    title="Pop out into separate window"
                    aria-label={`Pop out ${tab.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      popoutTab(tab.kind);
                    }}
                  >
                    <ExternalLink size={11} />
                  </button>
                )}
                {tab.closable && (
                  <button
                    className="tab-act"
                    title="Close tab"
                    aria-label={`Close ${tab.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(tab.id);
                    }}
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
            );
          })}
          <button
            className="icon-btn"
            style={{ width: 24, height: 24, flexShrink: 0 }}
            title="Open New Studio Tab"
            aria-label="New Workspace Tab"
            onClick={() => setTabMenuOpen((v) => !v)}
          >
            <Plus size={14} />
          </button>
        </nav>
      )}

      {!popoutKind && tabMenuOpen && (
        <div
          className="menu"
          style={{ position: "fixed", left: 16, right: "auto", top: 74, zIndex: 40 }}
          onMouseLeave={() => setTabMenuOpen(false)}
        >
          {(Object.keys(WORKSPACE_TAB_META) as WorkspaceTabKind[])
            .filter((k) => k !== "home")
            .map((k) => (
              <button
                key={k}
                onClick={() => {
                  openTab(k);
                  setTabMenuOpen(false);
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  {tabIcon(k)}
                  {WORKSPACE_TAB_META[k].title}
                </span>
                <span className="mono">{WORKSPACE_TAB_META[k].short}</span>
              </button>
            ))}
        </div>
      )}

      <div
        style={{
          minHeight: 0,
          minWidth: 0,
          height: "100%",
          position: "relative",
          display: "grid",
          gridTemplateColumns: "minmax(0, 1fr)",
          gridTemplateRows: "minmax(0, 1fr)",
        }}
      >
        {renderWorkspaceBody(activeTabKind)}
        {activeTabKind !== "pixel" && status && (
          <div className="toast" style={{ position: "fixed" }}>
            {status}
          </div>
        )}
      </div>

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

      <Suspense fallback={null}>
        {settingsOpen && <Settings />}
        {byokOpen && <ByokModal />}
        {resizeOpen && sprite && <ResizeCanvasModal sprite={sprite} onClose={() => set({ resizeOpen: false })} />}
        {exportModalOpen && sprite && <ExportModal sprite={sprite} onClose={() => set({ exportModalOpen: false })} />}
      </Suspense>
    </div>
  );
}
