import {
  applyCommand,
  composite,
  emptyDocument,
  makeLayer,
  newId,
  parseHex,
  plotToPatch,
  rect,
  type Point,
  type Sprite,
} from "@oxel/core";
import {
  Copy,
  Download,
  Eraser,
  FlipHorizontal2,
  FlipVertical2,
  Grid3X3,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { download, native, pickOpen, pickSave, readFile, writeFile } from "../../native";
import { computeBrushStroke } from "./brush-engine";
import { useBrushStore } from "./brush-store";
import { BrushTipThumb } from "./BrushBar";
import type {
  BrushDefinition,
  BrushDitherPattern,
  BrushMode,
  BrushTipKind,
  CustomTipBitmap,
} from "./types";

const TIP_PRESET_SIZES = [5, 8, 12, 16, 24, 32] as const;

function makeScratchSprite(): Sprite {
  const doc = emptyDocument("scratch");
  const colors = [
    0x00000000,
    parseHex("#14121d"), // 1 dark outline
    parseHex("#2d2a42"), // 2 slate dark
    parseHex("#4e5273"), // 3 slate mid
    parseHex("#7e87a8"), // 4 slate light
    parseHex("#c4cee0"), // 5 slate highlight
    parseHex("#63261b"), // 6 ember dark
    parseHex("#a83c20"), // 7 ember mid
    parseHex("#f2662e"), // 8 ember bright
    parseHex("#ffb067"), // 9 ember highlight
    parseHex("#29543e"), // 10 moss dark
    parseHex("#4cc38a"), // 11 moss bright
  ];
  const fid = newId("frm");
  applyCommand(doc, { t: "sprite.create", width: 48, height: 48, colorMode: "indexed", palette: colors, frameId: fid });
  applyCommand(doc, {
    t: "palette.ramps",
    ramps: [
      { id: "r_slate", name: "Slate", indices: [1, 2, 3, 4, 5] },
      { id: "r_ember", name: "Ember", indices: [6, 7, 8, 9] },
      { id: "r_moss", name: "Moss", indices: [10, 11] },
    ],
  });
  const lyr = makeLayer("Scratch", "base");
  applyCommand(doc, { t: "layer.add", layer: lyr, index: 0 });
  const sp = doc.sprite!;
  // Pre-seed a small outlined test swatch box so Shade, Replace, and Outline-Aware can be tested immediately
  const fillPts = rect({ x: 5, y: 5, w: 14, h: 14 }, true);
  const borderPts = rect({ x: 4, y: 4, w: 16, h: 16 }, false);
  const patch = plotToPatch(sp, lyr.id, fid, [
    { points: fillPts, value: 3 },
    { points: borderPts, value: 1 },
  ]);
  if (patch) applyCommand(doc, patch);
  return sp;
}

function makeBlankTip(size: number): CustomTipBitmap {
  return { width: size, height: size, pixels: new Array<number>(size * size).fill(0) };
}

function makeShapeTip(size: number, shape: "round" | "square" | "diamond"): CustomTipBitmap {
  const pixels = new Array<number>(size * size).fill(0);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const r = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (shape === "square") {
        pixels[y * size + x] = 1;
      } else if (shape === "round") {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r - 0.1) pixels[y * size + x] = 1;
      } else {
        if (Math.abs(x - cx) + Math.abs(y - cy) <= r - 0.25) pixels[y * size + x] = 1;
      }
    }
  }
  return { width: size, height: size, pixels };
}

export interface BrushStudioModalProps {
  open: boolean;
  onClose(): void;
  sprite?: Sprite | null;
  embedded?: boolean;
}

export function BrushStudioModal({ open, onClose, embedded }: BrushStudioModalProps) {
  const {
    brushes,
    activeBrushId,
    selectBrush,
    addBrush,
    updateBrush,
    deleteBrush,
    duplicateBrush,
    importOxcel,
    exportBrushOxcel,
    exportPackOxcel,
    resetDefaults,
  } = useBrushStore();

  const brush = useMemo(
    () => brushes.find((b) => b.id === activeBrushId) ?? brushes[0]!,
    [brushes, activeBrushId],
  );

  const [notice, setNotice] = useState<{ text: string; tone?: "ok" | "err" } | null>(null);
  const [scratchColor, setScratchColor] = useState(8);
  const [scratchErase, setScratchErase] = useState(false);
  const [scratchRev, setScratchRev] = useState(0);
  const scratchSpriteRef = useRef<Sprite>(null as unknown as Sprite);
  if (!scratchSpriteRef.current) {
    scratchSpriteRef.current = makeScratchSprite();
  }
  const scratchCanvasRef = useRef<HTMLCanvasElement>(null);
  const scratchDragRef = useRef<Point[] | null>(null);
  const tipPaintModeRef = useRef<0 | 1 | null>(null);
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
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  // Render scratch pad
  useEffect(() => {
    if (!open) return;
    const c = scratchCanvasRef.current;
    if (!c) return;
    const sp = scratchSpriteRef.current;
    const fid = sp.frames[0]!.id;
    const img = composite(sp, fid);
    const scale = 4;
    c.width = sp.width * scale;
    c.height = sp.height * scale;
    const g = c.getContext("2d")!;
    // Subtle checkerboard
    for (let y = 0; y < sp.height; y += 4) {
      for (let x = 0; x < sp.width; x += 4) {
        g.fillStyle = ((x / 4 + y / 4) & 1) === 0 ? "#1b1b1e" : "#222226";
        g.fillRect(x * scale, y * scale, 4 * scale, 4 * scale);
      }
    }
    const tmp = document.createElement("canvas");
    tmp.width = img.width;
    tmp.height = img.height;
    tmp.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
    g.imageSmoothingEnabled = false;
    g.drawImage(tmp, 0, 0, c.width, c.height);
  }, [open, scratchRev]);

  if (!open) return null;

  const ensureEditableBrush = (): BrushDefinition => {
    if (!brush.builtin) return brush;
    const copy = duplicateBrush(brush.id);
    if (copy) {
      flash(`Duplicated "${brush.name}" to custom brush for tip editing.`);
      return copy;
    }
    return brush;
  };

  const activeTip: CustomTipBitmap = brush.customTip ?? makeShapeTip(Math.max(5, Math.min(16, brush.size)), "round");

  const setTipPixel = (x: number, y: number, val: 0 | 1) => {
    const target = ensureEditableBrush();
    const base = target.customTip ?? activeTip;
    const pixels = [...base.pixels];
    const idx = y * base.width + x;
    if (pixels[idx] === val) return;
    pixels[idx] = val;
    updateBrush(target.id, {
      tipKind: "custom",
      size: Math.max(base.width, base.height),
      customTip: { width: base.width, height: base.height, pixels },
    });
  };

  const setTipGrid = (nextTip: CustomTipBitmap) => {
    const target = ensureEditableBrush();
    updateBrush(target.id, {
      tipKind: "custom",
      size: Math.max(nextTip.width, nextTip.height),
      customTip: nextTip,
    });
  };

  const flipTip = (axis: "x" | "y") => {
    const { width, height, pixels } = activeTip;
    const next = new Array<number>(width * height).fill(0);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        next[y * width + x] = axis === "x" ? pixels[y * width + (width - 1 - x)]! : pixels[(height - 1 - y) * width + x]!;
      }
    }
    setTipGrid({ width, height, pixels: next });
  };

  const invertTip = () => {
    setTipGrid({ ...activeTip, pixels: activeTip.pixels.map((v) => (v ? 0 : 1)) });
  };

  const createNewBrush = () => {
    const created = addBrush({
      id: `custom-brush-${Date.now().toString(36).slice(-4)}`,
      name: "Custom Pixel Brush",
      author: "Artist",
      version: "1.0.0",
      description: "Custom pixel bitmap brush",
      tags: ["custom"],
      builtin: false,
      tipKind: "custom",
      customTip: makeShapeTip(8, "round"),
      size: 8,
      spacing: 1,
      scatter: 0,
      jitter: 0,
      opacity: 1,
      mode: "normal",
      ditherPattern: "bayer4",
      ditherDensity: 0.5,
      shadeDirection: "darken",
      shadeSteps: 1,
      symmetry: { x: false, y: false },
      pixelPerfect: false,
    });
    selectBrush(created.id);
    flash(`Created "${created.name}"`);
  };

  const handleExportSingle = async () => {
    try {
      const { text, bytes } = exportBrushOxcel(brush.id);
      const fname = `${brush.id}.oxcel`;
      if (native) {
        const p = await pickSave(fname, [{ name: "Oxel Brush (.oxcel)", extensions: ["oxcel"] }]);
        if (!p) return;
        await writeFile(p, bytes);
        flash(`Exported ${fname}`);
      } else {
        download(fname, text, "application/octet-stream");
        flash(`Downloaded ${fname}`);
      }
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e), "err");
    }
  };

  const handleExportPack = async () => {
    try {
      const customIds = brushes.filter((b) => !b.builtin).map((b) => b.id);
      const ids = customIds.length ? customIds : brushes.map((b) => b.id);
      const packName = customIds.length ? "Custom Brush Pack" : "Oxel Starter Pack";
      const { text, bytes } = exportPackOxcel(ids, packName, brush.author || "Artist", `${ids.length} pixel-art brushes`);
      const fname = "oxel-brush-pack.oxcel";
      if (native) {
        const p = await pickSave(fname, [{ name: "Oxel Brush Pack (.oxcel)", extensions: ["oxcel"] }]);
        if (!p) return;
        await writeFile(p, bytes);
        flash(`Exported ${ids.length} brushes to ${fname}`);
      } else {
        download(fname, text, "application/octet-stream");
        flash(`Downloaded ${ids.length} brushes (${fname})`);
      }
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e), "err");
    }
  };

  const handleImportOxcel = async () => {
    try {
      if (native) {
        const p = await pickOpen([{ name: "Oxel Package (.oxcel)", extensions: ["oxcel", "json"] }]);
        if (!p) return;
        const bytes = await readFile(p);
        const { pkg, imported } = importOxcel(bytes);
        if (!imported.length) {
          flash(`Loaded "${pkg.name}" (${pkg.kind}), but it contains no brushes.`, "err");
        } else {
          flash(`Imported ${imported.length} brush${imported.length > 1 ? "es" : ""} from "${pkg.name}"`);
        }
      } else {
        fileInputRef.current?.click();
      }
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e), "err");
    }
  };

  const onBrowserFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const { pkg, imported } = importOxcel(buf);
      if (!imported.length) flash(`"${pkg.name}" contains no brushes.`, "err");
      else flash(`Imported ${imported.length} brush${imported.length > 1 ? "es" : ""} from ${file.name}`);
    } catch (err) {
      flash(err instanceof Error ? err.message : String(err), "err");
    }
  };

  // Scratch pad pointer handlers
  const scratchPoint = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const r = e.currentTarget.getBoundingClientRect();
    const sp = scratchSpriteRef.current;
    const x = Math.floor(((e.clientX - r.left) / r.width) * sp.width);
    const y = Math.floor(((e.clientY - r.top) / r.height) * sp.height);
    return [Math.max(0, Math.min(sp.width - 1, x)), Math.max(0, Math.min(sp.height - 1, y))];
  };

  const commitScratchStroke = (pts: Point[]) => {
    const sp = scratchSpriteRef.current;
    const lyr = sp.layers[0]!;
    const fid = sp.frames[0]!.id;
    const res = computeBrushStroke(sp, lyr.id, fid, pts, brush, {
      color: scratchColor,
      erase: scratchErase,
    });
    if (res.command) {
      const doc = { id: "scratch", version: 0, sprite: sp };
      applyCommand(doc, res.command);
      setScratchRev((r) => r + 1);
    }
  };

  const onScratchDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = scratchPoint(e);
    scratchDragRef.current = [p];
    commitScratchStroke([p]);
  };

  const onScratchMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = scratchDragRef.current;
    if (!drag) return;
    const p = scratchPoint(e);
    const last = drag[drag.length - 1]!;
    if (last[0] === p[0] && last[1] === p[1]) return;
    drag.push(p);
    commitScratchStroke([last, p]);
  };

  const onScratchUp = () => {
    scratchDragRef.current = null;
  };

  const resetScratch = () => {
    scratchSpriteRef.current = makeScratchSprite();
    setScratchRev((r) => r + 1);
  };

  const gridCellPx = Math.max(6, Math.min(18, Math.floor(208 / Math.max(activeTip.width, activeTip.height))));

  return (
    <div className={embedded ? "tab-studio-wrap" : "scrim"} onMouseDown={(e) => !embedded && e.target === e.currentTarget && onClose()}>
      <div
        className={`modal${embedded ? " embedded-studio" : ""}`}
        role="dialog"
        aria-label="Custom Brush Studio"
        style={{ width: embedded ? "min(1160px, 100%)" : "min(960px, calc(100vw - 32px))", maxHeight: embedded ? "100%" : "calc(100vh - 48px)", display: "flex", flexDirection: "column" }}
      >
        <header style={{ gap: 10, flexShrink: 0 }}>
          <Grid3X3 size={16} strokeWidth={1.5} />
          <h2>Brush Studio</h2>
          <span className="mono muted" style={{ fontSize: 11 }}>.oxcel format</span>
          <span className="grow" />
          <input ref={fileInputRef} type="file" accept=".oxcel,.json" style={{ display: "none" }} onChange={onBrowserFile} />
          <button type="button" className="btn sm" onClick={handleImportOxcel}>
            <Upload size={13} strokeWidth={1.5} /> Import .oxcel
          </button>
          <button type="button" className="btn sm" onClick={handleExportSingle}>
            <Download size={13} strokeWidth={1.5} /> Export Brush
          </button>
          <button type="button" className="btn sm" onClick={handleExportPack}>
            <Download size={13} strokeWidth={1.5} /> Export Pack
          </button>
          <button type="button" className="icon-btn" aria-label="Close Brush Studio" onClick={onClose}>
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

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "220px minmax(0, 1fr) 264px",
            minHeight: 0,
            flex: 1,
            overflow: "hidden",
          }}
        >
          {/* Left: Brush Library */}
          <div
            style={{
              borderRight: "1px solid var(--line)",
              display: "flex",
              flexDirection: "column",
              minHeight: 0,
              background: "var(--bg)",
            }}
          >
            <div className="row" style={{ padding: "10px 10px 8px", borderBottom: "1px solid var(--line)" }}>
              <button type="button" className="btn sm primary grow" onClick={createNewBrush}>
                <Plus size={13} strokeWidth={1.75} /> New Brush
              </button>
              <button
                type="button"
                className="icon-btn"
                title="Duplicate selected"
                onClick={() => {
                  const c = duplicateBrush(brush.id);
                  if (c) flash(`Duplicated as "${c.name}"`);
                }}
              >
                <Copy size={14} strokeWidth={1.5} />
              </button>
              <button
                type="button"
                className="icon-btn"
                title="Delete custom brush"
                disabled={Boolean(brush.builtin)}
                onClick={() => {
                  if (deleteBrush(brush.id)) flash(`Deleted "${brush.name}"`);
                }}
              >
                <Trash2 size={14} strokeWidth={1.5} />
              </button>
            </div>
            <div style={{ overflowY: "auto", padding: 8, display: "flex", flexDirection: "column", gap: 2, flex: 1 }}>
              {brushes.map((b) => {
                const active = b.id === brush.id;
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => selectBrush(b.id)}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "22px 1fr auto",
                      alignItems: "center",
                      gap: 8,
                      padding: "6px 8px",
                      borderRadius: 8,
                      border: active ? "1px solid var(--line-strong)" : "1px solid transparent",
                      background: active ? "var(--raised)" : "transparent",
                      color: active ? "var(--text)" : "var(--text-2)",
                      textAlign: "left",
                      cursor: "pointer",
                    }}
                  >
                    <BrushTipThumb brush={b} size={20} />
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 12 }}>
                      {b.name}
                    </span>
                    <span className="mono muted" style={{ fontSize: 10 }}>
                      {b.size}px
                    </span>
                  </button>
                );
              })}
            </div>
            <div style={{ padding: 8, borderTop: "1px solid var(--line)" }}>
              <button
                type="button"
                className="btn sm ghost"
                style={{ width: "100%", justifyContent: "center" }}
                onClick={() => {
                  resetDefaults();
                  flash("Restored built-in brush defaults");
                }}
              >
                <RotateCcw size={12} strokeWidth={1.5} /> Reset Defaults
              </button>
            </div>
          </div>

          {/* Center: Live Custom Tip Bitmap Editor + Scratch Pad */}
          <div style={{ padding: 16, overflowY: "auto", display: "flex", flexDirection: "column", gap: 16 }}>
            <div>
              <div className="row" style={{ marginBottom: 8 }}>
                <h4 style={{ margin: 0 }}>Custom Pixel Tip</h4>
                <span className="mono muted" style={{ fontSize: 11 }}>
                  {activeTip.width}x{activeTip.height}
                </span>
                <span className="grow" />
                <select
                  className="field"
                  style={{ height: 26, width: 78, fontSize: 12 }}
                  value={activeTip.width}
                  onChange={(e) => {
                    const sz = Number(e.target.value) || 8;
                    setTipGrid(makeShapeTip(sz, "round"));
                  }}
                >
                  {TIP_PRESET_SIZES.map((s) => (
                    <option key={s} value={s}>{s}x{s}</option>
                  ))}
                </select>
                <button type="button" className="btn sm" onClick={() => setTipGrid(makeShapeTip(activeTip.width, "round"))}>Round</button>
                <button type="button" className="btn sm" onClick={() => setTipGrid(makeShapeTip(activeTip.width, "diamond"))}>Diamond</button>
                <button type="button" className="btn sm" onClick={() => setTipGrid(makeBlankTip(activeTip.width))}>Clear</button>
                <button type="button" className="icon-btn" title="Flip H" onClick={() => flipTip("x")}><FlipHorizontal2 size={14} strokeWidth={1.5} /></button>
                <button type="button" className="icon-btn" title="Flip V" onClick={() => flipTip("y")}><FlipVertical2 size={14} strokeWidth={1.5} /></button>
                <button type="button" className="btn sm ghost" onClick={invertTip}>Invert</button>
              </div>

              <div
                style={{
                  display: "grid",
                  placeItems: "center",
                  padding: 12,
                  borderRadius: 10,
                  background: "var(--canvas-bg)",
                  border: "1px solid var(--line)",
                  minHeight: 224,
                }}
                onPointerUp={() => { tipPaintModeRef.current = null; }}
                onPointerLeave={() => { tipPaintModeRef.current = null; }}
              >
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: `repeat(${activeTip.width}, ${gridCellPx}px)`,
                    gridTemplateRows: `repeat(${activeTip.height}, ${gridCellPx}px)`,
                    gap: activeTip.width <= 16 ? 1 : 0,
                    background: "rgb(255 255 255 / 0.08)",
                    padding: 1,
                    borderRadius: 4,
                    cursor: "crosshair",
                  }}
                >
                  {activeTip.pixels.map((v, i) => {
                    const x = i % activeTip.width;
                    const y = Math.floor(i / activeTip.width);
                    return (
                      <div
                        key={i}
                        style={{
                          width: gridCellPx,
                          height: gridCellPx,
                          background: v ? "#f2662e" : "#18181b",
                        }}
                        onPointerDown={(e) => {
                          e.preventDefault();
                          const nextVal: 0 | 1 = v ? 0 : 1;
                          tipPaintModeRef.current = nextVal;
                          setTipPixel(x, y, nextVal);
                        }}
                        onPointerEnter={() => {
                          if (tipPaintModeRef.current !== null) {
                            setTipPixel(x, y, tipPaintModeRef.current);
                          }
                        }}
                      />
                    );
                  })}
                </div>
              </div>
              <p className="muted" style={{ fontSize: 11, margin: "6px 0 0" }}>
                Click and drag to paint tip pixels. Editing a built-in brush auto-duplicates it as a custom brush.
              </p>
            </div>

            {/* Interactive Scratch Pad */}
            <div>
              <div className="row" style={{ marginBottom: 8 }}>
                <h4 style={{ margin: 0 }}>Test Scratch Pad</h4>
                <span className="muted" style={{ fontSize: 11 }}>Includes outlined ramp box for Shade &amp; Outline-Aware</span>
                <span className="grow" />
                <div style={{ display: "inline-flex", gap: 4 }}>
                  {[
                    { idx: 8, hex: "#f2662e" },
                    { idx: 4, hex: "#7e87a8" },
                    { idx: 11, hex: "#4cc38a" },
                    { idx: 1, hex: "#14121d" },
                  ].map((sw) => (
                    <button
                      key={sw.idx}
                      type="button"
                      onClick={() => { setScratchColor(sw.idx); setScratchErase(false); }}
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: 4,
                        border: !scratchErase && scratchColor === sw.idx ? "2px solid var(--text)" : "1px solid var(--line-strong)",
                        background: sw.hex,
                        cursor: "pointer",
                      }}
                    />
                  ))}
                </div>
                <button
                  type="button"
                  className={`icon-btn${scratchErase ? " on" : ""}`}
                  title="Erase on scratch pad"
                  onClick={() => setScratchErase(!scratchErase)}
                >
                  <Eraser size={14} strokeWidth={1.5} />
                </button>
                <button type="button" className="btn sm ghost" onClick={resetScratch}>
                  Reset Pad
                </button>
              </div>
              <div
                style={{
                  display: "grid",
                  placeItems: "center",
                  padding: 10,
                  borderRadius: 10,
                  background: "var(--canvas-bg)",
                  border: "1px solid var(--line)",
                }}
              >
                <canvas
                  ref={scratchCanvasRef}
                  style={{
                    width: 192,
                    height: 192,
                    imageRendering: "pixelated",
                    cursor: "crosshair",
                    borderRadius: 4,
                    boxShadow: "0 0 0 1px var(--line-strong)",
                  }}
                  onPointerDown={onScratchDown}
                  onPointerMove={onScratchMove}
                  onPointerUp={onScratchUp}
                  onPointerCancel={onScratchUp}
                />
              </div>
            </div>
          </div>

          {/* Right: Parameters */}
          <div
            style={{
              borderLeft: "1px solid var(--line)",
              padding: 14,
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: 10,
              background: "var(--bg)",
            }}
          >
            <div>
              <label className="muted" style={{ fontSize: 11, display: "block", marginBottom: 4 }}>Name</label>
              <input
                className="field"
                value={brush.name}
                disabled={Boolean(brush.builtin)}
                onChange={(e) => updateBrush(brush.id, { name: e.target.value })}
              />
            </div>

            <div className="row">
              <div style={{ flex: 1 }}>
                <label className="muted" style={{ fontSize: 11, display: "block", marginBottom: 4 }}>Tip Kind</label>
                <select
                  className="field"
                  value={brush.tipKind}
                  onChange={(e) => updateBrush(brush.id, { tipKind: e.target.value as BrushTipKind })}
                >
                  <option value="pixel-perfect">Pixel-Perfect</option>
                  <option value="round">Round</option>
                  <option value="square">Square</option>
                  <option value="calligraphy">Calligraphy</option>
                  <option value="texture">Texture</option>
                  <option value="custom">Custom Bitmap</option>
                </select>
              </div>
              <div style={{ flex: 1 }}>
                <label className="muted" style={{ fontSize: 11, display: "block", marginBottom: 4 }}>Mode</label>
                <select
                  className="field"
                  value={brush.mode}
                  onChange={(e) => updateBrush(brush.id, { mode: e.target.value as BrushMode })}
                >
                  <option value="normal">Normal</option>
                  <option value="dither">Dither</option>
                  <option value="shade">Shade (Ramp)</option>
                  <option value="replace">Replace Color</option>
                  <option value="outline-aware">Outline-Aware</option>
                </select>
              </div>
            </div>

            <RangeField
              label="Size"
              value={brush.size}
              min={1}
              max={32}
              step={1}
              suffix="px"
              onChange={(v) => updateBrush(brush.id, { size: v })}
            />
            <RangeField
              label="Spacing"
              value={brush.spacing}
              min={1}
              max={16}
              step={1}
              suffix="px"
              onChange={(v) => updateBrush(brush.id, { spacing: v })}
            />
            <RangeField
              label="Scatter"
              value={brush.scatter}
              min={0}
              max={12}
              step={1}
              suffix="px"
              onChange={(v) => updateBrush(brush.id, { scatter: v })}
            />
            <RangeField
              label="Jitter"
              value={Math.round(brush.jitter * 100)}
              min={0}
              max={90}
              step={5}
              suffix="%"
              onChange={(v) => updateBrush(brush.id, { jitter: v / 100 })}
            />
            <RangeField
              label="Opacity"
              value={Math.round(brush.opacity * 100)}
              min={10}
              max={100}
              step={5}
              suffix="%"
              onChange={(v) => updateBrush(brush.id, { opacity: v / 100 })}
            />

            {brush.tipKind === "calligraphy" && (
              <RangeField
                label="Nib Angle"
                value={brush.calligraphyAngle ?? 45}
                min={-90}
                max={90}
                step={15}
                suffix="deg"
                onChange={(v) => updateBrush(brush.id, { calligraphyAngle: v })}
              />
            )}

            {brush.mode === "dither" && (
              <>
                <div>
                  <label className="muted" style={{ fontSize: 11, display: "block", marginBottom: 4 }}>Dither Matrix</label>
                  <select
                    className="field"
                    value={brush.ditherPattern}
                    onChange={(e) => updateBrush(brush.id, { ditherPattern: e.target.value as BrushDitherPattern })}
                  >
                    <option value="bayer2">Bayer 2x2</option>
                    <option value="bayer4">Bayer 4x4</option>
                    <option value="checker">Checker</option>
                    <option value="sparse">Sparse Stipple</option>
                  </select>
                </div>
                <RangeField
                  label="Density"
                  value={Math.round(brush.ditherDensity * 100)}
                  min={10}
                  max={95}
                  step={5}
                  suffix="%"
                  onChange={(v) => updateBrush(brush.id, { ditherDensity: v / 100 })}
                />
              </>
            )}

            {brush.mode === "shade" && (
              <>
                <div className="row">
                  <button
                    type="button"
                    className={`btn sm grow${brush.shadeDirection === "lighten" ? " accent" : ""}`}
                    onClick={() => updateBrush(brush.id, { shadeDirection: "lighten" })}
                  >
                    Lighten
                  </button>
                  <button
                    type="button"
                    className={`btn sm grow${brush.shadeDirection === "darken" ? " accent" : ""}`}
                    onClick={() => updateBrush(brush.id, { shadeDirection: "darken" })}
                  >
                    Darken
                  </button>
                </div>
                <RangeField
                  label="Ramp Steps"
                  value={brush.shadeSteps}
                  min={1}
                  max={3}
                  step={1}
                  onChange={(v) => updateBrush(brush.id, { shadeSteps: v })}
                />
              </>
            )}

            {brush.mode === "outline-aware" && (
              <label className="check" style={{ fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={brush.outlineAwareProtectDark !== false}
                  onChange={(e) => updateBrush(brush.id, { outlineAwareProtectDark: e.target.checked })}
                />
                Protect dark outline pixels
              </label>
            )}

            <div style={{ borderTop: "1px solid var(--line)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
              <label className="check" style={{ fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={brush.pixelPerfect}
                  onChange={(e) => updateBrush(brush.id, { pixelPerfect: e.target.checked })}
                />
                Pixel-perfect L-corner strip
              </label>
              <label className="check" style={{ fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={brush.symmetry.x}
                  onChange={(e) => updateBrush(brush.id, { symmetry: { ...brush.symmetry, x: e.target.checked } })}
                />
                Brush Mirror X
              </label>
              <label className="check" style={{ fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={brush.symmetry.y}
                  onChange={(e) => updateBrush(brush.id, { symmetry: { ...brush.symmetry, y: e.target.checked } })}
                />
                Brush Mirror Y
              </label>
            </div>

            {!brush.builtin && (
              <div style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
                <label className="muted" style={{ fontSize: 11, display: "block", marginBottom: 4 }}>Author</label>
                <input
                  className="field"
                  value={brush.author}
                  onChange={(e) => updateBrush(brush.id, { author: e.target.value })}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function RangeField({
  label,
  value,
  min,
  max,
  step,
  suffix = "",
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  onChange(v: number): void;
}) {
  return (
    <div>
      <div className="row" style={{ justifyContent: "space-between", marginBottom: 2 }}>
        <span className="muted" style={{ fontSize: 11 }}>{label}</span>
        <span className="mono" style={{ fontSize: 11 }}>{value}{suffix}</span>
      </div>
      <input
        type="range"
        style={{ width: "100%" }}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}
