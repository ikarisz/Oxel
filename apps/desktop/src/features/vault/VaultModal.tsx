import { composite, decodePng, decodePxl, encodePng, newId, toBase64 } from "@oxel/core";
import {
  Archive,
  Box,
  Brush,
  Download,
  FileCode2,
  FileImage,
  FolderOpen,
  Music,
  Play,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { newDocument } from "../../files";
import { download } from "../../native";
import { useStore } from "../../store";
import { decodeAudioBytes, useAudioStudioStore } from "../audio/audio-store";
import { useBrushStore } from "../brushes/brush-store";
import { useVaultStore, type VaultCategory, type VaultItemMeta } from "./vault-store";

interface Props {
  open: boolean;
  onClose(): void;
  embedded?: boolean;
}

const FILTER_TABS: Array<{ id: "all" | VaultCategory; label: string }> = [
  { id: "all", label: "All" },
  { id: "image", label: "Images" },
  { id: "sprite-pxl", label: "Sprites (.pxl)" },
  { id: "audio", label: "Audio" },
  { id: "model-3d", label: "3D Models" },
  { id: "brush-plugin", label: "Brushes / Plugins" },
  { id: "tilemap-data", label: "Maps & Data" },
  { id: "font", label: "Fonts" },
  { id: "shader-script", label: "Shaders / Code" },
  { id: "other", label: "Other" },
];

function CategoryIcon({ cat }: { cat: VaultCategory }) {
  switch (cat) {
    case "image":
    case "sprite-pxl":
      return <FileImage size={14} strokeWidth={1.5} />;
    case "audio":
      return <Music size={14} strokeWidth={1.5} />;
    case "model-3d":
      return <Box size={14} strokeWidth={1.5} />;
    case "brush-plugin":
      return <Brush size={14} strokeWidth={1.5} />;
    case "shader-script":
      return <FileCode2 size={14} strokeWidth={1.5} />;
    default:
      return <Archive size={14} strokeWidth={1.5} />;
  }
}

export function VaultModal({ open, onClose, embedded }: Props) {
  const { items, loaded, loadFromDisk, ingestFile, readBytes, updateTags, removeItem } = useVaultStore();
  const [filter, setFilter] = useState<"all" | VaultCategory>("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const [tagDraft, setTagDraft] = useState("");
  const [notice, setNotice] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open && !loaded) {
      void loadFromDisk();
    }
  }, [open, loaded, loadFromDisk]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((it) => {
      if (filter !== "all" && it.category !== filter) return false;
      if (!q) return true;
      return (
        it.name.toLowerCase().includes(q) ||
        it.summary.toLowerCase().includes(q) ||
        it.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [items, filter, query]);

  const selected: VaultItemMeta | null = useMemo(
    () => filtered.find((x) => x.id === selectedId) ?? filtered[0] ?? null,
    [filtered, selectedId],
  );

  useEffect(() => {
    if (selected) setTagDraft(selected.tags.join(", "));
  }, [selected?.id]);

  if (!open && !embedded) return null;

  const handleFiles = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files);
    const added: VaultItemMeta[] = [];
    for (const f of list) {
      try {
        const meta = await ingestFile(f);
        added.push(meta);
      } catch (e) {
        setNotice(`Failed to ingest ${f.name}: ${String(e)}`);
      }
    }
    if (added.length > 0) {
      setSelectedId(added[0]!.id);
      setNotice(
        `Ingested ${added.length} file${added.length === 1 ? "" : "s"} (${added.map((a) => `${a.name} -> ${a.category}`).join(", ")})`,
      );
    }
  };

  const auditionAudio = async (item: VaultItemMeta) => {
    try {
      const bytes = await readBytes(item.id);
      const sample = await decodeAudioBytes(bytes, item.name, item.id);
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx({ sampleRate: sample.sampleRate });
      const buf = ctx.createBuffer(2, sample.left.length, sample.sampleRate);
      buf.getChannelData(0).set(sample.left);
      buf.getChannelData(1).set(sample.right);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.onended = () => void ctx.close().catch(() => {});
      src.start();
    } catch (e) {
      setNotice(`Audio preview failed: ${String(e)}`);
    }
  };

  const useInWorkflow = async (item: VaultItemMeta, action: "ref" | "open-pxl" | "audio-mix" | "oxcel") => {
    try {
      const bytes = await readBytes(item.id);
      if (action === "open-pxl") {
        const doc = decodePxl(bytes);
        useStore.getState().open(doc, null);
        onClose();
        useStore.getState().set({ status: `Opened "${item.name}" from Raw Vault` });
        return;
      }
      if (action === "ref") {
        const st = useStore.getState();
        const session = st.session ?? newDocument();
        let img;
        let png: Uint8Array;
        if (item.category === "sprite-pxl") {
          const doc = decodePxl(bytes);
          if (!doc.sprite?.frames[0]) throw new Error("Sprite has no frames");
          img = composite(doc.sprite, doc.sprite.frames[0].id);
          png = encodePng(img);
        } else {
          img = decodePng(bytes);
          png = bytes;
        }
        session.refs.push({ id: newId("ref"), name: item.name, image: img, png: toBase64(png) });
        setNotice(`Attached "${item.name}" (${img.width}×${img.height}) as AI reference.`);
        return;
      }
      if (action === "audio-mix") {
        const sample = await decodeAudioBytes(bytes, item.name, item.id);
        useAudioStudioStore.getState().addSampleTrack(sample);
        onClose();
        useStore.getState().set({ sfxOpen: true, status: `Added "${item.name}" to Audio Studio mixer` });
        return;
      }
      if (action === "oxcel") {
        const raw = new TextDecoder("utf-8").decode(bytes);
        const res = useBrushStore.getState().importOxcel(raw);
        setNotice(`Imported ${res.imported.length} brush(es) from "${item.name}".`);
      }
    } catch (e) {
      setNotice(`Action failed: ${String(e)}`);
    }
  };

  const downloadRaw = async (item: VaultItemMeta) => {
    const bytes = await readBytes(item.id);
    download(item.name, bytes, item.mime);
  };

  return (
    <div className={embedded ? "tab-studio-wrap" : "scrim"} onMouseDown={(e) => !embedded && e.target === e.currentTarget && onClose()}>
      <div
        className={`modal${embedded ? " embedded-studio" : ""}`}
        style={{ width: embedded ? "min(1160px, 100%)" : "min(880px, calc(100vw - 32px))", maxHeight: embedded ? "100%" : "calc(100vh - 36px)", display: "flex", flexDirection: "column" }}
      >
        <header>
          <Archive size={15} strokeWidth={1.5} />
          <h2>Raw Asset Vault</h2>
          <span className="mono muted" style={{ fontSize: 11 }}>
            {items.length} file{items.length === 1 ? "" : "s"} · Auto-classified for AI &amp; Studio tools
          </span>
          <span className="grow" />
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button className="btn sm primary" onClick={() => fileInputRef.current?.click()}>
              <Upload size={13} /> Drop / Add Raw Files
            </button>
            <button className="icon-btn" onClick={onClose} aria-label="Close Raw Asset Vault">
              <X size={15} />
            </button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            style={{ display: "none" }}
            onChange={(e) => void handleFiles(e.target.files)}
          />
        </header>

        <div style={{ padding: "10px 14px", display: "flex", flexDirection: "column", gap: 10, overflowY: "auto" }}>
          {/* Universal Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDropActive(true);
            }}
            onDragLeave={() => setDropActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDropActive(false);
              void handleFiles(e.dataTransfer.files);
            }}
            onClick={() => fileInputRef.current?.click()}
            style={{
              border: `1px dashed ${dropActive ? "var(--accent)" : "var(--line-strong)"}`,
              borderRadius: 8,
              padding: "12px 16px",
              background: dropActive ? "rgba(242,102,46,0.08)" : "var(--bg)",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              fontSize: 12,
            }}
          >
            <span>
              Drop <b>any</b> raw game files here (.png, .pxl, .glb/.obj, .wav/.ogg/.mp3, .oxcel, .tmj/.tres, fonts, shaders) — Oxel detects magic bytes &amp; indexes them for AI (`vault_list` / `vault_use_asset`).
            </span>
            <span className="mono muted" style={{ fontSize: 11, whiteSpace: "nowrap", marginLeft: 12 }}>Click or Drag</span>
          </div>

          {/* Search & Category Filter Chips */}
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", position: "relative", width: 210 }}>
              <Search size={13} style={{ position: "absolute", left: 8, color: "var(--muted)" }} />
              <input
                className="field sm"
                style={{ paddingLeft: 26, width: "100%" }}
                placeholder="Search name, tag, type..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            {FILTER_TABS.map((t) => {
              const cnt = t.id === "all" ? items.length : items.filter((i) => i.category === t.id).length;
              if (t.id !== "all" && cnt === 0 && filter !== t.id) return null;
              return (
                <button
                  key={t.id}
                  className={`btn sm ${filter === t.id ? "primary" : "ghost"}`}
                  onClick={() => setFilter(t.id)}
                >
                  {t.label} ({cnt})
                </button>
              );
            })}
          </div>

          {/* List + Inspector */}
          <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 290px", gap: 12, minHeight: 280 }}>
            <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 8, overflowY: "auto", maxHeight: 340, display: "flex", flexDirection: "column", gap: 5, background: "var(--bg)" }}>
              {filtered.length === 0 ? (
                <div style={{ padding: 32, textAlign: "center" }} className="muted">
                  Vault is empty for this filter. Drop any files above to store &amp; classify them.
                </div>
              ) : (
                filtered.map((it) => {
                  const active = it.id === selected?.id;
                  return (
                    <div
                      key={it.id}
                      onClick={() => setSelectedId(it.id)}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        padding: "7px 10px",
                        borderRadius: 6,
                        border: `1px solid ${active ? "var(--accent)" : "var(--line)"}`,
                        background: active ? "rgba(242,102,46,0.08)" : "var(--card)",
                        cursor: "pointer",
                        gap: 10,
                      }}
                    >
                      {it.thumbDataUrl ? (
                        <img
                          src={it.thumbDataUrl}
                          alt={it.name}
                          style={{ width: 32, height: 32, objectFit: "contain", imageRendering: "pixelated", background: "#16161a", borderRadius: 4 }}
                        />
                      ) : (
                        <div style={{ width: 32, height: 32, borderRadius: 4, background: "var(--raised)", display: "grid", placeItems: "center" }}>
                          <CategoryIcon cat={it.category} />
                        </div>
                      )}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 12, fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {it.name}
                        </div>
                        <div className="muted" style={{ fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {it.summary}
                        </div>
                      </div>
                      <span className="mono muted" style={{ fontSize: 10 }}>
                        {it.category}
                      </span>
                    </div>
                  );
                })
              )}
            </div>

            {/* Right Asset Inspector */}
            <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 12, background: "var(--bg)", display: "flex", flexDirection: "column", gap: 10 }}>
              {!selected ? (
                <p className="muted" style={{ fontSize: 12, margin: 0 }}>Select an asset to inspect metadata and AI hooks.</p>
              ) : (
                <>
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <span className="mono muted" style={{ fontSize: 10 }}>ID: {selected.id}</span>
                    <span className="mono muted" style={{ fontSize: 10 }}>{(selected.sizeBytes / 1024).toFixed(1)} KB</span>
                  </div>
                  <div style={{ fontWeight: 600, fontSize: 13, wordBreak: "break-all" }}>{selected.name}</div>
                  <div className="muted" style={{ fontSize: 12 }}>{selected.summary}</div>

                  {selected.thumbDataUrl && (
                    <div style={{ height: 120, background: "repeating-conic-gradient(#222226 0 25%, #18181c 0 50%) 50% / 12px 12px", borderRadius: 6, display: "grid", placeItems: "center", overflow: "hidden" }}>
                      <img src={selected.thumbDataUrl} alt={selected.name} style={{ maxWidth: "100%", maxHeight: 116, imageRendering: "pixelated" }} />
                    </div>
                  )}

                  <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11 }}>
                    <span className="muted">Tags (for AI search)</span>
                    <div className="row" style={{ gap: 4 }}>
                      <input
                        className="field sm"
                        style={{ flex: 1 }}
                        value={tagDraft}
                        onChange={(e) => setTagDraft(e.target.value)}
                      />
                      <button
                        className="btn sm"
                        onClick={() => {
                          void updateTags(selected.id, tagDraft.split(","));
                          setNotice("Updated asset tags.");
                        }}
                      >
                        Save
                      </button>
                    </div>
                  </label>

                  <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: "auto" }}>
                    {selected.category === "sprite-pxl" && (
                      <button className="btn sm primary" onClick={() => void useInWorkflow(selected, "open-pxl")}>
                        <FolderOpen size={13} /> Open .pxl in Editor
                      </button>
                    )}
                    {(selected.category === "image" && selected.ext === "png") || selected.category === "sprite-pxl" ? (
                      <button className="btn sm" onClick={() => void useInWorkflow(selected, "ref")}>
                        <Sparkles size={13} /> Attach as AI Reference
                      </button>
                    ) : null}
                    {selected.category === "audio" && (
                      <div className="row" style={{ gap: 6 }}>
                        <button className="btn sm" style={{ flex: 1 }} onClick={() => void auditionAudio(selected)}>
                          <Play size={13} /> Play
                        </button>
                        <button className="btn sm primary" style={{ flex: 1 }} onClick={() => void useInWorkflow(selected, "audio-mix")}>
                          <Music size={13} /> To Mixer
                        </button>
                      </div>
                    )}
                    {selected.category === "brush-plugin" && (
                      <button className="btn sm primary" onClick={() => void useInWorkflow(selected, "oxcel")}>
                        <Brush size={13} /> Import Brush Pack
                      </button>
                    )}
                    <div className="row" style={{ gap: 6 }}>
                      <button className="btn sm ghost" style={{ flex: 1 }} onClick={() => void downloadRaw(selected)}>
                        <Download size={13} /> Raw
                      </button>
                      <button
                        className="btn sm danger"
                        onClick={() => {
                          void removeItem(selected.id);
                          setNotice(`Removed "${selected.name}" from Vault.`);
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>

          {notice && <p className="muted" style={{ fontSize: 12, margin: 0 }}>{notice}</p>}
        </div>
      </div>
    </div>
  );
}
