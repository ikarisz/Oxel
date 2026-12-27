import {
  collectSpritesForAtlas,
  decodePng,
  decodePxl,
  encodePng,
  formatAtlasGodotTres,
  formatAtlasPhaserJson,
  formatAtlasUnityJson,
  packSpriteAtlas,
  type AtlasFrameInput,
  type AtlasSpriteSource,
  type PackedAtlas,
  type Sprite,
} from "@oxel/core";
import { Archive, Download, FolderOpen, Package, RefreshCw, Upload, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { EXPORTS, type ExportKind } from "../../files";
import { basename, dirname, download, grantWorkspaceRoot, joinPath, native, pickSave, writeFile } from "../../native";
import { useStore } from "../../store";
import { useVaultStore } from "../vault/vault-store";
import { usePipelineStore } from "./pipeline-store";

interface Props {
  open: boolean;
  onClose(): void;
  sprite: Sprite | null;
  embedded?: boolean;
}

type Tab = "atlas" | "sync";
type AtlasEngine = "phaser" | "godot" | "unity" | "png-only";

export function AtlasPipelineModal({ open, onClose, sprite, embedded }: Props) {
  const session = useStore((s) => s.session);
  const { items: vaultItems, loaded: vaultLoaded, loadFromDisk, readBytes, ingestBytes } = useVaultStore();
  const { sync, logs, syncing, updateSync, runSyncNow, clearLogs } = usePipelineStore();

  const [tab, setTab] = useState<Tab>("atlas");
  const [includeActive, setIncludeActive] = useState(true);
  const [selectedVaultIds, setSelectedVaultIds] = useState<string[]>([]);
  const [uploadedFrames, setUploadedFrames] = useState<AtlasFrameInput[]>([]);
  const [engine, setEngine] = useState<AtlasEngine>("phaser");
  const [trim, setTrim] = useState(true);
  const [dedupe, setDedupe] = useState(true);
  const [extrude, setExtrude] = useState(false);
  const [powerOfTwo, setPowerOfTwo] = useState(false);
  const [padding, setPadding] = useState(2);
  const [showBoxes, setShowBoxes] = useState(true);
  const [packed, setPacked] = useState<PackedAtlas | null>(null);
  const [notice, setNotice] = useState("");

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open && !vaultLoaded) void loadFromDisk();
  }, [open, vaultLoaded, loadFromDisk]);

  const packableVaultItems = vaultItems.filter(
    (it) => it.category === "sprite-pxl" || (it.category === "image" && it.ext === "png"),
  );

  // Recompute live packed atlas whenever sources/options change
  useEffect(() => {
    if (!open || tab !== "atlas") return;
    let cancelled = false;
    const build = async () => {
      try {
        const sources: AtlasSpriteSource[] = [];
        const extraFrames: AtlasFrameInput[] = [...uploadedFrames];

        if (includeActive && sprite) {
          sources.push({ name: session?.name || "active", sprite });
        }

        for (const vid of selectedVaultIds) {
          const meta = vaultItems.find((x) => x.id === vid);
          if (!meta) continue;
          const bytes = await readBytes(vid);
          const stem = meta.name.replace(/\.[^.]+$/, "");
          if (meta.category === "sprite-pxl") {
            const doc = decodePxl(bytes);
            if (doc.sprite) sources.push({ name: stem, sprite: doc.sprite });
          } else {
            const img = decodePng(bytes);
            extraFrames.push({ spriteName: stem, frameIndex: 0, durationMs: 100, image: img });
          }
        }

        const collected = collectSpritesForAtlas(sources);
        const allFrames = [...collected.frames, ...extraFrames];
        if (allFrames.length === 0) {
          if (!cancelled) setPacked(null);
          return;
        }
        const res = packSpriteAtlas(
          { frames: allFrames, tags: collected.tags },
          { trim, dedupe, padding, extrude, powerOfTwo },
        );
        if (!cancelled) {
          setPacked(res);
          setNotice("");
        }
      } catch (e) {
        if (!cancelled) {
          setPacked(null);
          setNotice(`Pack error: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    };
    void build();
    return () => {
      cancelled = true;
    };
  }, [open, tab, includeActive, sprite, session?.name, selectedVaultIds, uploadedFrames, trim, dedupe, padding, extrude, powerOfTwo, vaultItems, readBytes]);

  // Render packed atlas canvas preview
  useEffect(() => {
    if (!open || tab !== "atlas" || !canvasRef.current || !packed) return;
    const c = canvasRef.current;
    const W = packed.image.width;
    const H = packed.image.height;
    const scale = Math.max(1, Math.min(4, Math.floor(320 / Math.max(W, H))));
    c.width = W * scale;
    c.height = H * scale;
    const ctx = c.getContext("2d")!;
    ctx.imageSmoothingEnabled = false;

    const tmp = document.createElement("canvas");
    tmp.width = W;
    tmp.height = H;
    tmp.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(packed.image.data), W, H), 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(tmp, 0, 0, c.width, c.height);

    if (showBoxes) {
      ctx.strokeStyle = "rgba(242, 102, 46, 0.75)";
      ctx.lineWidth = 1;
      for (const e of packed.entries) {
        ctx.strokeRect(
          e.frame.x * scale + 0.5,
          e.frame.y * scale + 0.5,
          e.frame.w * scale - 1,
          e.frame.h * scale - 1,
        );
      }
    }
  }, [open, tab, packed, showBoxes]);

  if (!open && !embedded) return null;

  const handleUploadFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const next: AtlasFrameInput[] = [...uploadedFrames];
    for (const f of Array.from(files)) {
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const stem = f.name.replace(/\.[^.]+$/, "");
        if (/\.pxl$/i.test(f.name)) {
          const doc = decodePxl(bytes);
          if (doc.sprite) {
            const col = collectSpritesForAtlas([{ name: stem, sprite: doc.sprite }]);
            next.push(...col.frames);
          }
        } else {
          const img = decodePng(bytes);
          next.push({ spriteName: stem, frameIndex: 0, durationMs: 100, image: img });
        }
      } catch (e) {
        setNotice(`Could not read ${f.name}: ${String(e)}`);
      }
    }
    setUploadedFrames(next);
  };

  const buildMeta = (atlas: PackedAtlas, pngName: string): { ext: string; content: string } | null => {
    if (engine === "phaser") return { ext: "json", content: formatAtlasPhaserJson(atlas, pngName) };
    if (engine === "godot") return { ext: "tres", content: formatAtlasGodotTres(atlas, `res://${pngName}`) };
    if (engine === "unity") return { ext: "tpsheet", content: formatAtlasUnityJson(atlas, pngName) };
    return null;
  };

  const exportAtlas = async () => {
    if (!packed) return;
    const pngBytes = encodePng(packed.image);
    if (native) {
      const p = await pickSave("atlas.png", [{ name: "PNG Texture Atlas", extensions: ["png"] }]);
      if (!p) return;
      const pngPath = /\.png$/i.test(p) ? p : `${p}.png`;
      const dir = dirname(pngPath);
      const stem = basename(pngPath).replace(/\.png$/i, "");
      await writeFile(pngPath, pngBytes);
      const meta = buildMeta(packed, `${stem}.png`);
      if (meta) {
        await writeFile(joinPath(dir, `${stem}.${meta.ext}`), meta.content);
        setNotice(`Exported ${stem}.png + ${stem}.${meta.ext}`);
      } else {
        setNotice(`Exported ${stem}.png`);
      }
    } else {
      download("atlas.png", pngBytes, "image/png");
      const meta = buildMeta(packed, "atlas.png");
      if (meta) download(`atlas.${meta.ext}`, meta.content, "application/json");
      setNotice(`Downloaded atlas.png${meta ? ` + atlas.${meta.ext}` : ""}`);
    }
  };

  const saveAtlasToVault = async () => {
    if (!packed) return;
    const pngBytes = encodePng(packed.image);
    await ingestBytes("atlas.png", pngBytes, ["atlas"]);
    const meta = buildMeta(packed, "atlas.png");
    if (meta) await ingestBytes(`atlas.${meta.ext}`, new TextEncoder().encode(meta.content), ["atlas", engine]);
    setNotice(`Saved packed atlas (${packed.image.width}×${packed.image.height}) to Raw Asset Vault.`);
  };

  const chooseEngineFolder = async () => {
    const dir = await grantWorkspaceRoot();
    if (dir) {
      updateSync({ targetDir: dir });
      setNotice(`Linked game engine folder: ${dir}`);
    }
  };

  return (
    <div className={embedded ? "tab-studio-wrap" : "scrim"} onMouseDown={(e) => !embedded && e.target === e.currentTarget && onClose()}>
      <div
        className={`modal${embedded ? " embedded-studio" : ""}`}
        style={{ width: embedded ? "min(1140px, 100%)" : "min(860px, calc(100vw - 32px))", maxHeight: embedded ? "100%" : "calc(100vh - 36px)", display: "flex", flexDirection: "column" }}
      >
        <header>
          <Package size={15} strokeWidth={1.5} />
          <h2>Asset Pack &amp; Engine Pipeline</h2>
          <div className="seg" style={{ marginLeft: 8 }}>
            <button className={tab === "atlas" ? "on" : ""} onClick={() => setTab("atlas")}>
              Multi-Sprite Atlas Packer
            </button>
            <button className={tab === "sync" ? "on" : ""} onClick={() => setTab("sync")}>
              Live Engine Auto-Sync {sync.enabled ? "(ON)" : ""}
            </button>
          </div>
          <span className="grow" />
          <button className="icon-btn" onClick={onClose} aria-label="Close Pipeline Modal">
            <X size={15} />
          </button>
        </header>

        <div style={{ padding: 14, overflowY: "auto", display: "flex", flexDirection: "column", gap: 12 }}>
          {tab === "atlas" ? (
            <>
              <div style={{ display: "grid", gridTemplateColumns: "280px minmax(0, 1fr)", gap: 14, alignItems: "start" }}>
                {/* Left sources & options */}
                <div style={{ display: "flex", flexDirection: "column", gap: 10, fontSize: 12 }}>
                  <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 10, background: "var(--bg)", display: "flex", flexDirection: "column", gap: 6 }}>
                    <div className="row" style={{ justifyContent: "space-between" }}>
                      <span className="mono muted" style={{ fontSize: 11 }}>SOURCES</span>
                      <button className="btn sm ghost" onClick={() => fileInputRef.current?.click()}>
                        <Upload size={12} /> + .pxl / .png
                      </button>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".pxl,.png,image/png"
                        multiple
                        style={{ display: "none" }}
                        onChange={(e) => void handleUploadFiles(e.target.files)}
                      />
                    </div>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={includeActive}
                        disabled={!sprite}
                        onChange={(e) => setIncludeActive(e.target.checked)}
                      />
                      Active Sprite {sprite ? `(${sprite.width}×${sprite.height}, ${sprite.frames.length}f)` : "(none open)"}
                    </label>
                    {uploadedFrames.length > 0 && (
                      <div className="row" style={{ justifyContent: "space-between", fontSize: 11 }}>
                        <span>+{uploadedFrames.length} uploaded frame(s)</span>
                        <button className="btn sm ghost" onClick={() => setUploadedFrames([])}>Clear</button>
                      </div>
                    )}
                    {packableVaultItems.length > 0 && (
                      <div style={{ maxHeight: 110, overflowY: "auto", borderTop: "1px solid var(--line)", paddingTop: 6, display: "flex", flexDirection: "column", gap: 4 }}>
                        <span className="muted" style={{ fontSize: 10 }}>From Raw Vault:</span>
                        {packableVaultItems.map((it) => (
                          <label key={it.id} className="check" style={{ fontSize: 11 }}>
                            <input
                              type="checkbox"
                              checked={selectedVaultIds.includes(it.id)}
                              onChange={(e) =>
                                setSelectedVaultIds((prev) =>
                                  e.target.checked ? [...prev, it.id] : prev.filter((x) => x !== it.id),
                                )
                              }
                            />
                            {it.name}
                          </label>
                        ))}
                      </div>
                    )}
                  </div>

                  <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 10, background: "var(--bg)", display: "flex", flexDirection: "column", gap: 7 }}>
                    <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <span>Engine</span>
                      <select className="field sm" style={{ width: 184 }} value={engine} onChange={(e) => setEngine(e.target.value as AtlasEngine)}>
                        <option value="phaser">Phaser 3 / Pixi (.json)</option>
                        <option value="godot">Godot 4 SpriteFrames (.tres)</option>
                        <option value="unity">Unity Sheet (.tpsheet)</option>
                        <option value="png-only">PNG Atlas Only</option>
                      </select>
                    </label>
                    <label className="row" style={{ justifyContent: "space-between" }}>
                      Padding (px)
                      <input className="field sm num" style={{ width: 56 }} type="number" min={0} max={16} value={padding} onChange={(e) => setPadding(Number(e.target.value) || 0)} />
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={trim} onChange={(e) => setTrim(e.target.checked)} />
                      Trim transparent margins
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={dedupe} onChange={(e) => setDedupe(e.target.checked)} />
                      Deduplicate identical frames
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={extrude} onChange={(e) => setExtrude(e.target.checked)} />
                      Extrude 1px edge (stop UV bleed)
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={powerOfTwo} onChange={(e) => setPowerOfTwo(e.target.checked)} />
                      Power-of-Two dimensions
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={showBoxes} onChange={(e) => setShowBoxes(e.target.checked)} />
                      Show packed bounds overlay
                    </label>
                  </div>
                </div>

                {/* Right Atlas Preview */}
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div
                    style={{
                      minHeight: 280,
                      borderRadius: 8,
                      border: "1px solid var(--line)",
                      background: "repeating-conic-gradient(#202026 0 25%, #16161b 0 50%) 50% / 14px 14px",
                      display: "grid",
                      placeItems: "center",
                      padding: 12,
                      overflow: "auto",
                    }}
                  >
                    {packed ? (
                      <canvas ref={canvasRef} style={{ imageRendering: "pixelated", maxWidth: "100%" }} />
                    ) : (
                      <span className="muted" style={{ fontSize: 12 }}>
                        Select at least one sprite or upload .pxl / .png files to pack an atlas.
                      </span>
                    )}
                  </div>

                  {packed && (
                    <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                      <span className="mono muted" style={{ fontSize: 11 }}>
                        {packed.image.width}×{packed.image.height} px · {packed.entries.length} frame(s) · {packed.dedupedCount} deduped · {Math.round(packed.occupancy * 100)}% density
                      </span>
                      <div className="row" style={{ gap: 6 }}>
                        <button className="btn sm" onClick={() => void saveAtlasToVault()}>
                          <Archive size={13} /> Save to Vault
                        </button>
                        <button className="btn sm primary" onClick={() => void exportAtlas()}>
                          <Download size={13} /> Export Atlas
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 12, fontSize: 12 }}>
              <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 12, background: "var(--bg)", display: "flex", flexDirection: "column", gap: 10 }}>
                <label className="check" style={{ fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={sync.enabled}
                    onChange={(e) => updateSync({ enabled: e.target.checked })}
                  />
                  Auto-Export to Game Engine Folder on Every Save (Ctrl+S / MCP save_document)
                </label>

                <div className="row" style={{ gap: 8 }}>
                  <input
                    className="field mono"
                    style={{ flex: 1 }}
                    placeholder={native ? "e.g. C:/MyGame/res/sprites or C:/UnityGame/Assets/Sprites" : "Browser mode downloads on Sync Now"}
                    value={sync.targetDir}
                    onChange={(e) => updateSync({ targetDir: e.target.value })}
                  />
                  {native && (
                    <button className="btn sm" onClick={() => void chooseEngineFolder()}>
                      <FolderOpen size={13} /> Browse Folder
                    </button>
                  )}
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 120px 120px", gap: 10 }}>
                  <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span className="muted">Target Engine Format</span>
                    <select className="field sm" value={sync.kind} onChange={(e) => updateSync({ kind: e.target.value as ExportKind })}>
                      {EXPORTS.map((ex) => (
                        <option key={ex.kind} value={ex.kind}>{ex.label}</option>
                      ))}
                    </select>
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span className="muted">Scale (1×..8×)</span>
                    <input className="field sm num" type="number" min={1} max={8} value={sync.scale} onChange={(e) => updateSync({ scale: Number(e.target.value) || 1 })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span className="muted">Padding (px)</span>
                    <input className="field sm num" type="number" min={0} max={16} value={sync.padding} onChange={(e) => updateSync({ padding: Number(e.target.value) || 0 })} />
                  </label>
                </div>

                <div className="row" style={{ justifyContent: "space-between", marginTop: 4 }}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={sync.includeNormalSheet}
                      onChange={(e) => updateSync({ includeNormalSheet: e.target.checked })}
                    />
                    Also generate companion Normal Map sheet (_n.png)
                  </label>
                  <button
                    className="btn sm primary"
                    disabled={syncing || !sprite}
                    onClick={() => void runSyncNow().then((r) => setNotice(r.message))}
                  >
                    <RefreshCw size={13} /> {syncing ? "Syncing…" : "Sync Now"}
                  </button>
                </div>
              </div>

              {/* Sync History Log */}
              <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 10, background: "var(--bg)" }}>
                <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                  <span className="mono muted" style={{ fontSize: 11 }}>SYNC LOG ({logs.length})</span>
                  {logs.length > 0 && (
                    <button className="btn sm ghost" onClick={clearLogs}>Clear</button>
                  )}
                </div>
                {logs.length === 0 ? (
                  <p className="muted" style={{ margin: 0, fontSize: 11 }}>No sync runs yet.</p>
                ) : (
                  <div style={{ maxHeight: 140, overflowY: "auto", display: "flex", flexDirection: "column", gap: 4 }}>
                    {logs.map((l) => (
                      <div key={l.id} className="mono" style={{ fontSize: 11, color: l.ok ? "var(--text)" : "var(--neg)" }}>
                        [{new Date(l.timestamp).toLocaleTimeString()}] {l.message}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {notice && <p className="muted" style={{ fontSize: 12, margin: 0 }}>{notice}</p>}
        </div>
      </div>
    </div>
  );
}
