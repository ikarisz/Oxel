import { composite, type Command, type Image, type Sprite } from "@oxel/core";
import {
  Check,
  Code2,
  Download,
  Eye,
  Play,
  Plus,
  Puzzle,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { download, native, pickOpen, pickSave, readFile, writeFile } from "../../native";
import { useStore } from "../../store";
import { useBrushStore } from "../brushes/brush-store";
import { decodeOxcel, oxcelContainsCode } from "../brushes/oxcel-format";
import type { OxcelPackage, OxcelPluginManifest } from "../brushes/types";
import {
  compileUserPlugin,
  runPlugin,
  STARTER_PLUGIN_TEMPLATES,
  usePluginStore,
} from "./runtime";
import type { OxelPlugin, PluginKind, PluginParamDef } from "./types";

const KIND_LABELS: Record<PluginKind, string> = {
  filter: "Filter",
  generator: "Generator",
  palette: "Palette",
  "brush-pack": "Brush Pack",
  panel: "Panel",
};

function defaultParamValues(params: PluginParamDef[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of params) out[p.key] = p.default;
  return out;
}

function PreviewCanvas({ img, label }: { img: Image | null; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || !img) return;
    c.width = img.width;
    c.height = img.height;
    c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  }, [img]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4, flex: 1, minWidth: 0 }}>
      <span className="mono muted" style={{ fontSize: 10 }}>{label}</span>
      <div
        style={{
          height: 144,
          borderRadius: 8,
          background: "repeating-conic-gradient(#242428 0 25%, #1a1a1e 0 50%) 50% / 12px 12px",
          border: "1px solid var(--line)",
          display: "grid",
          placeItems: "center",
          overflow: "hidden",
          padding: 8,
        }}
      >
        {img ? (
          <canvas
            ref={ref}
            style={{
              maxWidth: "100%",
              maxHeight: "100%",
              width: img.width < 64 ? img.width * Math.floor(120 / Math.max(img.width, img.height)) : "auto",
              height: "auto",
              imageRendering: "pixelated",
            }}
          />
        ) : (
          <span className="muted" style={{ fontSize: 11 }}>No preview</span>
        )}
      </div>
    </div>
  );
}

export interface PluginManagerModalProps {
  open: boolean;
  onClose(): void;
  sprite?: Sprite | null;
  activeLayerId?: string | null;
  activeFrameId?: string | null;
  activeColor?: number | string;
  onApplyCommands?: (cmds: Command[], label: string) => void;
  embedded?: boolean;
}

type ModalTab = "browse" | "studio" | "install";

export function PluginManagerModal(props: PluginManagerModalProps) {
  const { open, onClose } = props;
  const appState = useStore();
  const sprite = props.sprite !== undefined ? props.sprite : (appState.session?.doc.sprite ?? null);
  const activeLayerId = props.activeLayerId !== undefined ? props.activeLayerId : appState.layerId;
  const activeFrameId =
    props.activeFrameId !== undefined
      ? props.activeFrameId
      : (sprite?.frames[appState.frame]?.id ?? sprite?.frames[0]?.id ?? null);
  const activeColor = props.activeColor !== undefined ? props.activeColor : appState.color;

  const { plugins, userManifests, setEnabled, saveUserPlugin, deleteUserPlugin, installOxcel, exportPluginOxcel } =
    usePluginStore();
  const importBrushOxcel = useBrushStore((s) => s.importOxcel);

  const [tab, setTab] = useState<ModalTab>("browse");
  const [kindFilter, setKindFilter] = useState<"all" | PluginKind>("all");
  const [selectedId, setSelectedId] = useState<string>(plugins[0]?.id ?? "");
  const [paramState, setParamState] = useState<Record<string, Record<string, unknown>>>({});
  const [previewImg, setPreviewImg] = useState<Image | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone?: "ok" | "err" } | null>(null);

  // Studio draft state
  const [draft, setDraft] = useState<OxcelPluginManifest>(() => ({
    ...STARTER_PLUGIN_TEMPLATES[0]!,
    params: STARTER_PLUGIN_TEMPLATES[0]!.params.map((p) => ({ ...p })),
  }));
  const [studioPreview, setStudioPreview] = useState<Image | null>(null);

  // Install tab state
  const [pendingOxcelText, setPendingOxcelText] = useState("");
  const [inspectedPkg, setInspectedPkg] = useState<OxcelPackage | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const flash = useCallback((text: string, tone: "ok" | "err" = "ok") => {
    setNotice({ text, tone });
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4500);
    return () => clearTimeout(t);
  }, [notice]);

  const filteredPlugins = useMemo(
    () => (kindFilter === "all" ? plugins : plugins.filter((p) => p.kind === kindFilter)),
    [plugins, kindFilter],
  );

  const selectedPlugin: OxelPlugin | undefined = useMemo(
    () => plugins.find((p) => p.id === selectedId) ?? filteredPlugins[0] ?? plugins[0],
    [plugins, filteredPlugins, selectedId],
  );

  const currentParams = useMemo(() => {
    if (!selectedPlugin) return {};
    return { ...defaultParamValues(selectedPlugin.params), ...(paramState[selectedPlugin.id] ?? {}) };
  }, [selectedPlugin, paramState]);

  const beforeImg = useMemo(() => {
    if (!open || !sprite) return null;
    const fid = activeFrameId ?? sprite.frames[0]?.id;
    return fid ? composite(sprite, fid) : null;
  }, [open, sprite, activeFrameId, appState.rev]);

  useEffect(() => {
    setPreviewImg(null);
  }, [selectedId, open]);

  if (!open) return null;

  const commitCommands = (cmds: Command[], label: string) => {
    if (!cmds.length) return;
    if (props.onApplyCommands) {
      props.onApplyCommands(cmds, label);
      return;
    }
    const ses = useStore.getState().session;
    if (!ses) return;
    const batch: Command = cmds.length === 1 ? cmds[0]! : { t: "batch", label, cmds };
    ses.dispatch(batch);
  };

  const setParamValue = (pluginId: string, key: string, val: unknown) => {
    setParamState((prev) => ({
      ...prev,
      [pluginId]: { ...(prev[pluginId] ?? {}), [key]: val },
    }));
  };

  const handlePreview = () => {
    if (!selectedPlugin || !sprite) {
      flash("Open a sprite first to preview plugins.", "err");
      return;
    }
    const out = runPlugin(
      selectedPlugin,
      sprite,
      {
        params: currentParams,
        layerId: activeLayerId,
        frameId: activeFrameId,
        activeColor,
      },
      true,
    );
    if (!out.ok) {
      flash(out.error ?? out.message, "err");
      setPreviewImg(null);
      return;
    }
    setPreviewImg(out.previewImage ?? null);
    flash(`Preview ready — ${out.message}`);
  };

  const handleApply = () => {
    if (!selectedPlugin || !sprite) {
      flash("Open a sprite first to apply plugins.", "err");
      return;
    }
    const out = runPlugin(
      selectedPlugin,
      sprite,
      {
        params: currentParams,
        layerId: activeLayerId,
        frameId: activeFrameId,
        activeColor,
      },
      false,
    );
    if (!out.ok) {
      flash(out.error ?? out.message, "err");
      return;
    }
    if (out.brushes?.length) {
      const bs = useBrushStore.getState();
      for (const b of out.brushes) bs.addBrush(b);
    }
    if (out.commands.length) {
      commitCommands(out.commands, `Plugin: ${selectedPlugin.name}`);
      setPreviewImg(null);
    }
    flash(
      out.brushes?.length
        ? `${out.message} (+${out.brushes.length} brush${out.brushes.length === 1 ? "" : "es"})`
        : out.message,
    );
  };

  const handleExportPlugin = async (id: string) => {
    try {
      const { text, bytes } = exportPluginOxcel(id);
      const fname = `${id}.oxcel`;
      if (native) {
        const p = await pickSave(fname, [{ name: "Oxel Plugin (.oxcel)", extensions: ["oxcel"] }]);
        if (!p) return;
        await writeFile(p, bytes);
        flash(`Exported plugin to ${fname}`);
      } else {
        download(fname, text, "application/octet-stream");
        flash(`Downloaded ${fname}`);
      }
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e), "err");
    }
  };

  // Studio actions
  const handleStudioTest = () => {
    if (!sprite) {
      flash("Open a sprite to test your plugin.", "err");
      return;
    }
    try {
      const compiled = compileUserPlugin(draft, true);
      const out = runPlugin(
        compiled,
        sprite,
        {
          params: defaultParamValues(compiled.params),
          layerId: activeLayerId,
          frameId: activeFrameId,
          activeColor,
        },
        true,
      );
      if (!out.ok) {
        flash(out.error ?? out.message, "err");
        setStudioPreview(null);
        return;
      }
      setStudioPreview(out.previewImage ?? null);
      flash(`Test passed: ${out.message}`);
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e), "err");
      setStudioPreview(null);
    }
  };

  const handleStudioSave = () => {
    try {
      const saved = saveUserPlugin(draft);
      setSelectedId(saved.id);
      flash(`Saved plugin "${saved.name}" (id: ${saved.id}).`);
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e), "err");
    }
  };

  const handleStudioExport = async () => {
    try {
      const saved = saveUserPlugin(draft);
      await handleExportPlugin(saved.id);
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e), "err");
    }
  };

  // Install tab actions
  const inspectRawOxcel = (raw: string) => {
    setPendingOxcelText(raw);
    if (!raw.trim()) {
      setInspectedPkg(null);
      setInspectError(null);
      return;
    }
    try {
      const pkg = decodeOxcel(raw);
      setInspectedPkg(pkg);
      setInspectError(null);
    } catch (e) {
      setInspectedPkg(null);
      setInspectError(e instanceof Error ? e.message : String(e));
    }
  };

  const handlePickOxcelFile = async () => {
    try {
      if (native) {
        const p = await pickOpen([{ name: "Oxel Package (.oxcel)", extensions: ["oxcel", "json"] }]);
        if (!p) return;
        const bytes = await readFile(p);
        inspectRawOxcel(new TextDecoder("utf-8").decode(bytes));
      } else {
        fileInputRef.current?.click();
      }
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e), "err");
    }
  };

  const onBrowserFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    inspectRawOxcel(await f.text());
  };

  const handleConfirmInstall = () => {
    if (!pendingOxcelText.trim()) return;
    try {
      const { pkg, installedPlugins, brushCount } = installOxcel(pendingOxcelText);
      let importedBrushes = 0;
      if (brushCount > 0) {
        importedBrushes = importBrushOxcel(pendingOxcelText).imported.length;
      }
      if (installedPlugins[0]) {
        setSelectedId(installedPlugins[0].id);
        setTab("browse");
      }
      flash(
        `Installed "${pkg.name}": ${installedPlugins.length} plugin(s), ${importedBrushes} brush(es).`,
      );
      setPendingOxcelText("");
      setInspectedPkg(null);
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e), "err");
    }
  };

  const loadUserIntoStudio = (id: string) => {
    const m = userManifests.find((x) => x.id === id);
    if (!m) return;
    setDraft({ ...m, params: m.params.map((p) => ({ ...p })) });
    setStudioPreview(null);
    setTab("studio");
  };

  return (
    <div className={props.embedded ? "tab-studio-wrap" : "scrim"} onMouseDown={(e) => !props.embedded && e.target === e.currentTarget && onClose()}>
      <div
        className={`modal${props.embedded ? " embedded-studio" : ""}`}
        role="dialog"
        aria-label="Oxel Plugin Manager"
        style={{ width: props.embedded ? "min(1160px, 100%)" : "min(960px, calc(100vw - 32px))", maxHeight: props.embedded ? "100%" : "calc(100vh - 48px)", display: "flex", flexDirection: "column" }}
      >
        <header style={{ gap: 10, flexShrink: 0 }}>
          <Puzzle size={16} strokeWidth={1.5} />
          <h2>Plugins</h2>
          <div className="seg" style={{ marginLeft: 8 }}>
            <button type="button" className={tab === "browse" ? "on" : ""} onClick={() => setTab("browse")}>
              Browse &amp; Run
            </button>
            <button type="button" className={tab === "studio" ? "on" : ""} onClick={() => setTab("studio")}>
              Plugin Studio
            </button>
            <button type="button" className={tab === "install" ? "on" : ""} onClick={() => setTab("install")}>
              Install .oxcel
            </button>
          </div>
          <span className="grow" />
          <span className="mono muted" style={{ fontSize: 11 }}>
            {plugins.filter((p) => p.enabled).length}/{plugins.length} active
          </span>
          <button type="button" className="icon-btn" aria-label="Close Plugin Manager" onClick={onClose}>
            <X size={16} strokeWidth={1.5} />
          </button>
        </header>

        {notice && (
          <div
            style={{
              padding: "8px 20px",
              fontSize: 12,
              background: notice.tone === "err" ? "rgb(229 72 77 / 0.14)" : "rgb(76 195 138 / 0.12)",
              color: notice.tone === "err" ? "var(--neg)" : "var(--pos)",
              borderBottom: "1px solid var(--line)",
            }}
          >
            {notice.text}
          </div>
        )}

        {tab === "browse" && (
          <div style={{ display: "grid", gridTemplateColumns: "272px minmax(0, 1fr)", minHeight: 0, flex: 1, overflow: "hidden" }}>
            {/* Left plugin list */}
            <div style={{ borderRight: "1px solid var(--line)", display: "flex", flexDirection: "column", minHeight: 0, background: "var(--bg)" }}>
              <div className="row" style={{ padding: "8px 10px", borderBottom: "1px solid var(--line)", gap: 4, flexWrap: "wrap" }}>
                {(["all", "filter", "generator", "palette", "brush-pack"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    className={`chip${kindFilter === k ? " on" : ""}`}
                    style={kindFilter === k ? { background: "var(--raised)", color: "var(--text)", borderColor: "var(--line-strong)" } : undefined}
                    onClick={() => setKindFilter(k)}
                  >
                    {k === "all" ? "All" : KIND_LABELS[k]}
                  </button>
                ))}
              </div>
              <div style={{ overflowY: "auto", padding: 8, display: "flex", flexDirection: "column", gap: 4, flex: 1 }}>
                {filteredPlugins.map((p) => {
                  const active = selectedPlugin?.id === p.id;
                  return (
                    <div
                      key={p.id}
                      onClick={() => setSelectedId(p.id)}
                      style={{
                        padding: "8px 10px",
                        borderRadius: 8,
                        border: active ? "1px solid var(--line-strong)" : "1px solid transparent",
                        background: active ? "var(--raised)" : "transparent",
                        cursor: "pointer",
                        opacity: p.enabled ? 1 : 0.55,
                      }}
                    >
                      <div className="row" style={{ gap: 6 }}>
                        <span style={{ fontWeight: 500, fontSize: 12, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {p.name}
                        </span>
                        <span className="grow" />
                        <span className="mono muted" style={{ fontSize: 10 }}>{KIND_LABELS[p.kind]}</span>
                      </div>
                      <div className="row" style={{ marginTop: 4, gap: 6 }}>
                        <span className="muted" style={{ fontSize: 11 }}>
                          {p.builtin ? "Built-in" : p.author} · v{p.version}
                        </span>
                        <span className="grow" />
                        <input
                          type="checkbox"
                          title={p.enabled ? "Disable plugin" : "Enable plugin"}
                          checked={p.enabled}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setEnabled(p.id, e.target.checked)}
                          style={{ accentColor: "var(--accent)", margin: 0 }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right plugin config + live preview */}
            {selectedPlugin ? (
              <div style={{ padding: 16, overflowY: "auto", display: "flex", flexDirection: "column", gap: 14 }}>
                <div className="row" style={{ alignItems: "flex-start" }}>
                  <div>
                    <h4 style={{ margin: 0, fontSize: 14 }}>{selectedPlugin.name}</h4>
                    <p style={{ margin: "4px 0 0", fontSize: 12, color: "var(--text-2)" }}>{selectedPlugin.description}</p>
                  </div>
                  <span className="grow" />
                  {!selectedPlugin.builtin && (
                    <div className="row" style={{ gap: 4 }}>
                      <button type="button" className="btn sm" onClick={() => loadUserIntoStudio(selectedPlugin.id)}>
                        <Code2 size={13} strokeWidth={1.5} /> Edit
                      </button>
                      <button type="button" className="btn sm" onClick={() => handleExportPlugin(selectedPlugin.id)}>
                        <Download size={13} strokeWidth={1.5} /> .oxcel
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        title="Delete user plugin"
                        onClick={() => {
                          if (deleteUserPlugin(selectedPlugin.id)) flash(`Deleted "${selectedPlugin.name}"`);
                        }}
                      >
                        <Trash2 size={14} strokeWidth={1.5} />
                      </button>
                    </div>
                  )}
                </div>

                {/* Live Before / After Preview */}
                <div className="row" style={{ gap: 12 }}>
                  <PreviewCanvas img={beforeImg} label="CURRENT CANVAS" />
                  <PreviewCanvas img={previewImg ?? beforeImg} label={previewImg ? "PLUGIN PREVIEW" : "CLICK PREVIEW TO TEST"} />
                </div>

                {/* Parameters */}
                {selectedPlugin.params.length > 0 && (
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                      gap: 10,
                      padding: 12,
                      borderRadius: 10,
                      background: "var(--bg)",
                      border: "1px solid var(--line)",
                    }}
                  >
                    {selectedPlugin.params.map((def) => (
                      <ParamControl
                        key={def.key}
                        def={def}
                        value={currentParams[def.key]}
                        onChange={(v) => setParamValue(selectedPlugin.id, def.key, v)}
                      />
                    ))}
                  </div>
                )}

                <div className="row" style={{ justifyContent: "flex-end", paddingTop: 4 }}>
                  <button
                    type="button"
                    className="btn"
                    disabled={!sprite || !selectedPlugin.enabled}
                    onClick={handlePreview}
                  >
                    <Eye size={14} strokeWidth={1.5} /> Preview
                  </button>
                  <button
                    type="button"
                    className="btn accent"
                    disabled={!sprite || !selectedPlugin.enabled}
                    onClick={handleApply}
                  >
                    <Play size={14} strokeWidth={1.75} /> Apply to Canvas
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ padding: 24 }} className="muted">Select a plugin to inspect.</div>
            )}
          </div>
        )}

        {tab === "studio" && (
          <div style={{ padding: 16, overflowY: "auto", display: "flex", flexDirection: "column", gap: 12, flex: 1 }}>
            <div className="row" style={{ gap: 8 }}>
              <span className="muted" style={{ fontSize: 12 }}>Template:</span>
              {STARTER_PLUGIN_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  className="chip"
                  onClick={() => {
                    setDraft({ ...tpl, id: `${tpl.id}-${Date.now().toString(36).slice(-3)}`, params: tpl.params.map((p) => ({ ...p })) });
                    setStudioPreview(null);
                  }}
                >
                  {tpl.name}
                </button>
              ))}
              <span className="grow" />
              <span className="pill on">
                <i /> Sandboxed ctx API (no DOM/keychain)
              </span>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 130px 130px", gap: 8 }}>
              <div>
                <label className="muted" style={{ fontSize: 11, display: "block", marginBottom: 4 }}>Plugin Name</label>
                <input className="field" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              </div>
              <div>
                <label className="muted" style={{ fontSize: 11, display: "block", marginBottom: 4 }}>ID</label>
                <input className="field mono" value={draft.id} onChange={(e) => setDraft({ ...draft, id: e.target.value })} />
              </div>
              <div>
                <label className="muted" style={{ fontSize: 11, display: "block", marginBottom: 4 }}>Kind</label>
                <select
                  className="field"
                  value={draft.kind}
                  onChange={(e) => setDraft({ ...draft, kind: e.target.value as OxcelPluginManifest["kind"] })}
                >
                  <option value="filter">Filter</option>
                  <option value="generator">Generator</option>
                  <option value="palette">Palette</option>
                  <option value="brush-pack">Brush Pack</option>
                </select>
              </div>
              <div>
                <label className="muted" style={{ fontSize: 11, display: "block", marginBottom: 4 }}>Author</label>
                <input className="field" value={draft.author} onChange={(e) => setDraft({ ...draft, author: e.target.value })} />
              </div>
            </div>

            <div>
              <label className="muted" style={{ fontSize: 11, display: "block", marginBottom: 4 }}>Description</label>
              <input className="field" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            </div>

            <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 10, background: "var(--bg)" }}>
              <div className="row" style={{ justifyContent: "space-between", marginBottom: draft.params.length ? 8 : 0 }}>
                <span className="muted" style={{ fontSize: 11 }}>Parameters ({draft.params.length})</span>
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => {
                    const idx = draft.params.length + 1;
                    setDraft({
                      ...draft,
                      params: [
                        ...draft.params,
                        { key: `param${idx}`, label: `Param ${idx}`, type: "number", default: 1, min: 0, max: 10, step: 1 },
                      ],
                    });
                  }}
                >
                  <Plus size={12} strokeWidth={1.75} /> Add param
                </button>
              </div>
              {draft.params.map((pm, idx) => (
                <div key={idx} style={{ display: "grid", gridTemplateColumns: "1fr 1fr 90px 80px 28px", gap: 6, marginBottom: 6, alignItems: "center" }}>
                  <input
                    className="field mono"
                    style={{ fontSize: 11 }}
                    placeholder="key"
                    value={pm.key}
                    onChange={(e) => {
                      const next = [...draft.params];
                      next[idx] = { ...pm, key: e.target.value };
                      setDraft({ ...draft, params: next });
                    }}
                  />
                  <input
                    className="field"
                    style={{ fontSize: 11 }}
                    placeholder="label"
                    value={pm.label}
                    onChange={(e) => {
                      const next = [...draft.params];
                      next[idx] = { ...pm, label: e.target.value };
                      setDraft({ ...draft, params: next });
                    }}
                  />
                  <select
                    className="field"
                    style={{ fontSize: 11 }}
                    value={pm.type}
                    onChange={(e) => {
                      const t = e.target.value as PluginParamDef["type"];
                      const def = t === "boolean" ? false : t === "color" ? "#f2662e" : t === "select" ? "a" : 1;
                      const next = [...draft.params];
                      next[idx] = {
                        ...pm,
                        type: t,
                        default: def,
                        ...(t === "select" && !pm.options?.length ? { options: [{ value: "a", label: "Option A" }] } : {}),
                      };
                      setDraft({ ...draft, params: next });
                    }}
                  >
                    <option value="number">number</option>
                    <option value="boolean">boolean</option>
                    <option value="color">color</option>
                    <option value="select">select</option>
                  </select>
                  <input
                    className="field mono"
                    style={{ fontSize: 11 }}
                    placeholder="default"
                    value={String(pm.default)}
                    onChange={(e) => {
                      const raw = e.target.value;
                      const def = pm.type === "number" ? (Number(raw) || 0) : pm.type === "boolean" ? raw === "true" : raw;
                      const next = [...draft.params];
                      next[idx] = { ...pm, default: def };
                      setDraft({ ...draft, params: next });
                    }}
                  />
                  <button
                    type="button"
                    className="btn sm danger"
                    title="Remove parameter"
                    onClick={() => setDraft({ ...draft, params: draft.params.filter((_, i) => i !== idx) })}
                  >
                    <Trash2 size={12} strokeWidth={1.5} />
                  </button>
                </div>
              ))}
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 210px", gap: 12, alignItems: "start" }}>
              <div>
                <div className="row" style={{ marginBottom: 4 }}>
                  <label className="muted" style={{ fontSize: 11 }}>
                    Sandboxed JS Body — receives <code className="mono">ctx</code> ({`{ sprite, params, cmd, utils }`}) and returns <code className="mono">{`{ commands, message }`}</code>
                  </label>
                </div>
                <textarea
                  className="field mono"
                  spellCheck={false}
                  style={{
                    height: 210,
                    padding: 10,
                    fontSize: 12,
                    lineHeight: "18px",
                    resize: "vertical",
                    userSelect: "text",
                  }}
                  value={draft.source}
                  onChange={(e) => setDraft({ ...draft, source: e.target.value })}
                />
              </div>
              <PreviewCanvas img={studioPreview ?? beforeImg} label={studioPreview ? "TEST OUTPUT" : "CANVAS SNAPSHOT"} />
            </div>

            <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="btn" disabled={!sprite} onClick={handleStudioTest}>
                <Play size={14} strokeWidth={1.5} /> Test Run
              </button>
              <button type="button" className="btn" onClick={handleStudioExport}>
                <Download size={14} strokeWidth={1.5} /> Save &amp; Export .oxcel
              </button>
              <button type="button" className="btn accent" onClick={handleStudioSave}>
                <Plus size={14} strokeWidth={1.75} /> Save to Oxel
              </button>
            </div>
          </div>
        )}

        {tab === "install" && (
          <div style={{ padding: 16, overflowY: "auto", display: "flex", flexDirection: "column", gap: 12, flex: 1 }}>
            <input ref={fileInputRef} type="file" accept=".oxcel,.json" style={{ display: "none" }} onChange={onBrowserFile} />
            <div className="row" style={{ gap: 8 }}>
              <button type="button" className="btn primary" onClick={handlePickOxcelFile}>
                <Upload size={14} strokeWidth={1.5} /> Choose .oxcel File
              </button>
              <span className="muted" style={{ fontSize: 12 }}>
                Supports Oxel plugins, brush packs, and full artist presets (OXCEL1 header).
              </span>
            </div>

            <textarea
              className="field mono"
              placeholder="Or paste .oxcel package content here to inspect and install..."
              style={{ height: 150, padding: 10, fontSize: 12, lineHeight: "18px", resize: "vertical", userSelect: "text" }}
              value={pendingOxcelText}
              onChange={(e) => inspectRawOxcel(e.target.value)}
            />

            {inspectError && (
              <div style={{ padding: 10, borderRadius: 8, border: "1px solid var(--neg)", color: "var(--neg)", fontSize: 12 }}>
                {inspectError}
              </div>
            )}

            {inspectedPkg && (
              <div
                style={{
                  padding: 12,
                  borderRadius: 10,
                  background: "var(--bg)",
                  border: "1px solid var(--line-strong)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div className="row" style={{ gap: 8 }}>
                  {oxcelContainsCode(inspectedPkg) ? (
                    <ShieldAlert size={16} color="#f2662e" />
                  ) : (
                    <ShieldCheck size={16} color="#4cc38a" />
                  )}
                  <strong style={{ fontSize: 13 }}>{inspectedPkg.name}</strong>
                  <span className="mono muted" style={{ fontSize: 11 }}>
                    {inspectedPkg.kind} · v{inspectedPkg.version} · by {inspectedPkg.author}
                  </span>
                </div>
                <p style={{ margin: 0, fontSize: 12, color: "var(--text-2)" }}>
                  {oxcelContainsCode(inspectedPkg)
                    ? `Contains ${inspectedPkg.plugins?.length ?? 0} sandboxed plugin script(s) (read-only pixels + Command builder; no DOM, network, or keychain access).`
                    : `Data-only package (${inspectedPkg.brushes?.length ?? 0} brush(es)). Zero executable code.`}
                </p>
                <div className="row" style={{ justifyContent: "flex-end" }}>
                  <button type="button" className="btn accent" onClick={handleConfirmInstall}>
                    <Check size={14} strokeWidth={1.75} /> Install Package
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function ParamControl({
  def,
  value,
  onChange,
}: {
  def: PluginParamDef;
  value: unknown;
  onChange(v: unknown): void;
}) {
  if (def.type === "boolean") {
    return (
      <label className="check" style={{ fontSize: 12, alignSelf: "center" }}>
        <input type="checkbox" checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} />
        {def.label}
      </label>
    );
  }
  if (def.type === "select") {
    return (
      <div>
        <label className="muted" style={{ fontSize: 11, display: "block", marginBottom: 4 }}>{def.label}</label>
        <select className="field" value={String(value ?? def.default)} onChange={(e) => onChange(e.target.value)}>
          {(def.options ?? []).map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      </div>
    );
  }
  if (def.type === "color") {
    return (
      <div>
        <label className="muted" style={{ fontSize: 11, display: "block", marginBottom: 4 }}>{def.label}</label>
        <div className="row">
          <input type="color" value={String(value ?? def.default)} onChange={(e) => onChange(e.target.value)} />
          <span className="mono secondary" style={{ fontSize: 12 }}>{String(value ?? def.default)}</span>
        </div>
      </div>
    );
  }
  if (def.type === "number") {
    const num = typeof value === "number" ? value : Number(def.default);
    return (
      <div>
        <div className="row" style={{ justifyContent: "space-between", marginBottom: 2 }}>
          <span className="muted" style={{ fontSize: 11 }}>{def.label}</span>
          <span className="mono" style={{ fontSize: 11 }}>{num}</span>
        </div>
        <input
          type="range"
          style={{ width: "100%" }}
          min={def.min ?? 0}
          max={def.max ?? 100}
          step={def.step ?? 1}
          value={num}
          onChange={(e) => onChange(Number(e.target.value))}
        />
      </div>
    );
  }
  return (
    <div>
      <label className="muted" style={{ fontSize: 11, display: "block", marginBottom: 4 }}>{def.label}</label>
      <input className="field" value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}
