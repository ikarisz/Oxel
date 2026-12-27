import {
  celKey,
  composite,
  encodePixels,
  hueShiftRamp,
  newId,
  parseHex,
  readRegion,
  resolveCel,
  spriteRegion,
  toHex,
  type LayerRole,
  type Sprite,
  type Tag,
} from "@oxel/core";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BoxSelect,
  Brush,
  Circle,
  Copy,
  CopyPlus,
  Eraser,
  Eye,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  FolderPlus,
  Grid3X3,
  Hand,
  Lasso,
  Layers,
  Link2,
  Lock,
  LockOpen,
  Minus,
  Move,
  PaintBucket,
  Pause,
  Pencil,
  Pipette,
  Play,
  Plus,
  RotateCcw,
  RotateCw,
  Square,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cssColor, transformSelection } from "./canvas-view";
import { BrushBar } from "./features/brushes/BrushBar";
import { useBrushStore } from "./features/brushes/brush-store";
import { fitZoom, stepZoom, useStore, type ToolName } from "./store";

const I = { size: 15, strokeWidth: 1.5 };

const LAYER_ROLES: LayerRole[] = [
  "base",
  "lineart",
  "shade",
  "highlight",
  "outline",
  "fx",
  "normal",
  "emissive",
  "sketch",
  "reference",
  "other",
];

export const TOOLS: { id: ToolName; label: string; key: string; group: number; icon: ReactNode }[] = [
  { id: "pencil", label: "Brush / Pencil", key: "B", group: 0, icon: <Brush {...I} /> },
  { id: "eraser", label: "Eraser", key: "E", group: 0, icon: <Eraser {...I} /> },
  { id: "line", label: "Line", key: "L", group: 0, icon: <Minus {...I} style={{ transform: "rotate(-45deg)" }} /> },
  { id: "rect", label: "Rectangle", key: "R", group: 0, icon: <Square {...I} /> },
  { id: "ellipse", label: "Ellipse", key: "O", group: 0, icon: <Circle {...I} /> },
  { id: "fill", label: "Fill", key: "G", group: 0, icon: <PaintBucket {...I} /> },
  { id: "select-rect", label: "Rect Select", key: "M", group: 1, icon: <BoxSelect {...I} /> },
  { id: "select-lasso", label: "Lasso Select", key: "Q", group: 1, icon: <Lasso {...I} /> },
  { id: "select-wand", label: "Magic Wand", key: "W", group: 1, icon: <Wand2 {...I} /> },
  { id: "move", label: "Move", key: "V", group: 1, icon: <Move {...I} /> },
  { id: "picker", label: "Eyedropper", key: "I", group: 2, icon: <Pipette {...I} /> },
  { id: "hand", label: "Hand (Space)", key: "H", group: 2, icon: <Hand {...I} /> },
];

export function ToolRail({ sprite }: { sprite: Sprite }) {
  const { tool, color, secondaryColor, set, swapColors } = useStore();
  return (
    <nav className="rail" aria-label="Tools">
      {TOOLS.map((t, i) => (
        <span key={t.id} style={{ display: "contents" }}>
          {i > 0 && TOOLS[i - 1]!.group !== t.group ? <span className="sep" /> : null}
          <button
            className={`tool-btn${tool === t.id ? " on" : ""}`}
            title={`${t.label}  ${t.key}`}
            aria-label={t.label}
            aria-pressed={tool === t.id}
            onClick={() => set({ tool: t.id })}
          >
            {t.icon}
          </button>
        </span>
      ))}
      <div className="swatch-wrap">
        <button
          className="swatch-pair"
          title="Primary / Secondary color — click or press X to swap"
          aria-label="Swap primary and secondary color"
          onClick={swapColors}
        >
          <span
            style={{
              background:
                color === 0
                  ? "repeating-conic-gradient(#242428 0 25%, #1c1c1f 0 50%) 50% / 8px 8px"
                  : cssColor(sprite, color),
            }}
          />
          <span
            style={{
              background:
                secondaryColor === 0
                  ? "repeating-conic-gradient(#242428 0 25%, #1c1c1f 0 50%) 50% / 8px 8px"
                  : cssColor(sprite, secondaryColor),
            }}
          />
        </button>
      </div>
    </nav>
  );
}

export function ToolOptions({ sprite }: { sprite: Sprite }) {
  const {
    session,
    tool,
    brush,
    pixelPerfect,
    filled,
    fillContiguous,
    fillAllLayers,
    symmetryX,
    symmetryY,
    tiledView,
    selection,
    layerId,
    frame,
    zoom,
    onion,
    onionPrev,
    onionNext,
    onionOpacity,
    grid,
    set,
    clearSelection,
  } = useStore();
  const [onionCfgOpen, setOnionCfgOpen] = useState(false);
  const activeBrushPixelPerfect = useBrushStore(
    (s) => (s.brushes.find((b) => b.id === s.activeBrushId) ?? s.brushes[0])?.pixelPerfect ?? false,
  );

  const t = TOOLS.find((x) => x.id === tool) ?? TOOLS[0]!;
  const fid = sprite.frames[frame]?.id;
  const canTransform = Boolean(session && layerId && fid);

  const doTransform = (op: "flip-h" | "flip-v" | "rot-cw" | "rot-ccw" | "clear") => {
    if (!session || !layerId || !fid) return;
    transformSelection(session, sprite, layerId, fid, selection, op);
  };

  return (
    <div className="toolopts">
      <span className="label">{t.label}</span>

      {(tool === "pencil" || tool === "eraser") && (
        <>
          <span className="vsep" />
          <BrushBar sprite={sprite} onOpenStudio={() => set({ brushStudioOpen: true })} />
          <label className="check" title="Remove L-shaped corner pixels on 1px strokes">
            <input
              type="checkbox"
              checked={activeBrushPixelPerfect}
              onChange={(e) => {
                const checked = e.target.checked;
                set({ pixelPerfect: checked });
                const bs = useBrushStore.getState();
                const ab = bs.brushes.find((b) => b.id === bs.activeBrushId);
                if (ab) bs.updateBrush(ab.id, { pixelPerfect: checked });
              }}
            />
            Pixel-perfect
          </label>
        </>
      )}

      {tool === "line" && (
        <label className="row" style={{ gap: 4, fontSize: 12 }}>
          <span className="muted">Size</span>
          <input
            className="field sm num"
            style={{ width: 48 }}
            type="number"
            min={1}
            max={16}
            value={brush}
            onChange={(e) => set({ brush: Math.max(1, Math.min(16, +e.target.value || 1)) })}
          />
        </label>
      )}

      {(tool === "rect" || tool === "ellipse") && (
        <label className="check">
          <input type="checkbox" checked={filled} onChange={(e) => set({ filled: e.target.checked })} />
          Filled
        </label>
      )}

      {(tool === "line" || tool === "rect" || tool === "ellipse") && (
        <>
          <button
            className={`icon-btn${symmetryX ? " accent-on" : ""}`}
            style={{ width: 26, height: 26 }}
            title="Mirror X symmetry"
            onClick={() => set({ symmetryX: !symmetryX })}
          >
            <FlipHorizontal2 size={14} strokeWidth={1.5} />
          </button>
          <button
            className={`icon-btn${symmetryY ? " accent-on" : ""}`}
            style={{ width: 26, height: 26 }}
            title="Mirror Y symmetry"
            onClick={() => set({ symmetryY: !symmetryY })}
          >
            <FlipVertical2 size={14} strokeWidth={1.5} />
          </button>
        </>
      )}

      {(tool === "fill" || tool === "select-wand") && (
        <>
          <label className="check" title="Uncheck to match color globally across the layer">
            <input type="checkbox" checked={fillContiguous} onChange={(e) => set({ fillContiguous: e.target.checked })} />
            Contiguous
          </label>
          {tool === "fill" && (
            <label className="check" title="Sample all visible layers when filling">
              <input type="checkbox" checked={fillAllLayers} onChange={(e) => set({ fillAllLayers: e.target.checked })} />
              All layers
            </label>
          )}
        </>
      )}

      {(selection || tool === "move" || tool.startsWith("select-")) && (
        <>
          <span className="vsep" />
          <button className="icon-btn" style={{ width: 26, height: 26 }} disabled={!canTransform} title="Flip horizontal" onClick={() => doTransform("flip-h")}>
            <FlipHorizontal2 size={14} strokeWidth={1.5} />
          </button>
          <button className="icon-btn" style={{ width: 26, height: 26 }} disabled={!canTransform} title="Flip vertical" onClick={() => doTransform("flip-v")}>
            <FlipVertical2 size={14} strokeWidth={1.5} />
          </button>
          <button className="icon-btn" style={{ width: 26, height: 26 }} disabled={!canTransform} title="Rotate 90° CCW" onClick={() => doTransform("rot-ccw")}>
            <RotateCcw size={14} strokeWidth={1.5} />
          </button>
          <button className="icon-btn" style={{ width: 26, height: 26 }} disabled={!canTransform} title="Rotate 90° CW" onClick={() => doTransform("rot-cw")}>
            <RotateCw size={14} strokeWidth={1.5} />
          </button>
          {selection && (
            <button className="btn xs ghost" onClick={clearSelection} title="Clear selection  Esc">
              <X size={12} strokeWidth={1.5} />
              {selection.bounds.w}×{selection.bounds.h}
            </button>
          )}
        </>
      )}

      <span className="vsep" />
      <label className="check">
        <input type="checkbox" checked={grid} onChange={(e) => set({ grid: e.target.checked })} />
        Grid
      </label>
      <label className="check" title="Preview 3×3 seamless wrap">
        <input type="checkbox" checked={tiledView} onChange={(e) => set({ tiledView: e.target.checked })} />
        Tiled
      </label>
      <label className="check">
        <input type="checkbox" checked={onion} onChange={(e) => set({ onion: e.target.checked })} />
        Onion
      </label>
      {onion && (
        <button
          className={`btn xs ghost mono${onionCfgOpen ? " on" : ""}`}
          onClick={() => setOnionCfgOpen((v) => !v)}
          title="Configure onion skin"
        >
          -{onionPrev}/+{onionNext}
        </button>
      )}
      {onion && onionCfgOpen && (
        <span className="row" style={{ gap: 6, fontSize: 11 }}>
          <span className="muted">Prev</span>
          <input
            className="field sm num"
            style={{ width: 40, height: 24 }}
            type="number"
            min={0}
            max={5}
            value={onionPrev}
            onChange={(e) => set({ onionPrev: Math.max(0, Math.min(5, +e.target.value || 0)) })}
          />
          <span className="muted">Next</span>
          <input
            className="field sm num"
            style={{ width: 40, height: 24 }}
            type="number"
            min={0}
            max={5}
            value={onionNext}
            onChange={(e) => set({ onionNext: Math.max(0, Math.min(5, +e.target.value || 0)) })}
          />
          <span className="muted">Alpha</span>
          <input
            type="range"
            style={{ width: 52 }}
            min={0.1}
            max={0.8}
            step={0.05}
            value={onionOpacity}
            onChange={(e) => set({ onionOpacity: +e.target.value })}
          />
        </span>
      )}

      <span className="grow" />
      <button className="icon-btn" style={{ width: 26, height: 26 }} title="Zoom out  −" onClick={() => set({ zoom: stepZoom(zoom, -1) })}>
        <Minus size={14} strokeWidth={1.5} />
      </button>
      <span className="mono" style={{ width: 44, textAlign: "center", color: "var(--text)", fontSize: 12 }}>
        {Math.round(zoom * 100)}%
      </span>
      <button className="icon-btn" style={{ width: 26, height: 26 }} title="Zoom in  +" onClick={() => set({ zoom: stepZoom(zoom, 1) })}>
        <Plus size={14} strokeWidth={1.5} />
      </button>
      <button className="btn xs ghost" title="Fit canvas" onClick={() => set({ zoom: fitZoom(sprite.width, sprite.height) })}>
        Fit
      </button>
    </div>
  );
}

export function LayersPanel({ sprite }: { sprite: Sprite }) {
  const { session, layerId, set } = useStore();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [draftOpacity, setDraftOpacity] = useState<number | null>(null);

  const sel = sprite.layers.find((l) => l.id === layerId);
  const selIdx = sel ? sprite.layers.indexOf(sel) : -1;

  useEffect(() => {
    setDraftOpacity(null);
  }, [layerId, sel?.opacity]);

  if (!session) return null;
  const layers = [...sprite.layers].reverse();
  const upd = (id: string, patch: Record<string, unknown>) => session.dispatch({ t: "layer.update", id, patch });

  const commitRename = () => {
    if (editingId && editName.trim()) {
      upd(editingId, { name: editName.trim() });
    }
    setEditingId(null);
  };

  const addGroup = () => {
    const id = newId("lyr");
    const index = selIdx >= 0 ? selIdx + 1 : sprite.layers.length;
    session.dispatch({
      t: "layer.add",
      index,
      layer: {
        id,
        name: `Group ${sprite.layers.filter((l) => l.kind === "group").length + 1}`,
        role: "other",
        kind: "group",
        visible: true,
        locked: false,
        alphaLock: false,
        opacity: 1,
        blend: "normal",
        clipToBelow: false,
        exportable: true,
      },
    });
    set({ layerId: id });
  };

  const mergeDown = () => {
    if (!sel || selIdx <= 0 || sel.kind === "group") return;
    const below = sprite.layers[selIdx - 1];
    if (!below || below.kind === "group" || below.locked) {
      set({ status: "Cannot merge onto a locked or group layer" });
      return;
    }
    const w = sprite.width;
    const h = sprite.height;
    const cmds = [];
    for (const f of sprite.frames) {
      const topG = readRegion(sprite, resolveCel(sprite, celKey(sel.id, f.id)), spriteRegion(sprite));
      const botG = readRegion(sprite, resolveCel(sprite, celKey(below.id, f.id)), spriteRegion(sprite));
      const merged = sprite.colorMode === "indexed" ? new Uint8Array(botG) : new Uint32Array(botG);
      for (let i = 0; i < w * h; i++) {
        if (topG[i] !== 0) merged[i] = topG[i]!;
      }
      cmds.push({
        t: "cel.patch" as const,
        layerId: below.id,
        frameId: f.id,
        region: { x: 0, y: 0, w, h },
        data: encodePixels(merged),
      });
    }
    cmds.push({ t: "layer.remove" as const, id: sel.id });
    session.dispatchBatch(cmds, `merge ${sel.name} down`);
    set({ layerId: below.id });
  };

  const canMoveUp = sel !== undefined && selIdx < sprite.layers.length - 1;
  const canMoveDown = sel !== undefined && selIdx > 0;
  const canMergeDown = sel !== undefined && selIdx > 0 && sel.kind !== "group" && sprite.layers[selIdx - 1]?.kind !== "group";
  const shownOpacity = draftOpacity ?? sel?.opacity ?? 1;

  return (
    <section className="panel">
      <header>
        <h3>Layers</h3>
        <span className="meta">{sprite.layers.length}</span>
        <span className="tools">
          <button
            className="icon-btn"
            title="New layer"
            onClick={() => void session.tool("layer_add", { name: `Layer ${sprite.layers.length + 1}`, role: "base", ...(sel ? { above: sel.id } : {}) })}
          >
            <Plus {...I} />
          </button>
          <button className="icon-btn" title="New group" onClick={addGroup}>
            <FolderPlus {...I} />
          </button>
          <button className="icon-btn" title="Duplicate layer" disabled={!sel} onClick={() => sel && void session.tool("layer_duplicate", { layer: sel.id })}>
            <Copy {...I} />
          </button>
          <button className="icon-btn" title="Merge down" disabled={!canMergeDown} onClick={mergeDown}>
            <Layers {...I} />
          </button>
          <button
            className="icon-btn"
            title="Move up"
            disabled={!canMoveUp}
            onClick={() => sel && canMoveUp && session.dispatch({ t: "layer.move", id: sel.id, index: selIdx + 1 })}
          >
            <ArrowUp {...I} />
          </button>
          <button
            className="icon-btn"
            title="Move down"
            disabled={!canMoveDown}
            onClick={() => sel && canMoveDown && session.dispatch({ t: "layer.move", id: sel.id, index: selIdx - 1 })}
          >
            <ArrowDown {...I} />
          </button>
          <button
            className="icon-btn"
            title="Delete layer"
            disabled={!sel || sprite.layers.length < 2}
            onClick={() => sel && session.dispatch({ t: "layer.remove", id: sel.id })}
          >
            <Trash2 {...I} />
          </button>
        </span>
      </header>

      <ul className="layers">
        {layers.map((l) => (
          <li
            key={l.id}
            className={`${l.id === layerId ? "on" : ""}${l.parentId ? " child" : ""}`}
            onClick={() => set({ layerId: l.id })}
          >
            <button
              className="icon-btn"
              title={l.visible ? "Hide" : "Show"}
              onClick={(e) => {
                e.stopPropagation();
                upd(l.id, { visible: !l.visible });
              }}
            >
              {l.visible ? <Eye size={14} strokeWidth={1.5} /> : <EyeOff size={14} strokeWidth={1.5} />}
            </button>
            <button
              className="icon-btn"
              title={l.locked ? "Unlock" : "Lock"}
              onClick={(e) => {
                e.stopPropagation();
                upd(l.id, { locked: !l.locked });
              }}
            >
              {l.locked ? <Lock size={14} strokeWidth={1.5} /> : <LockOpen size={14} strokeWidth={1.5} style={{ opacity: 0.35 }} />}
            </button>
            {editingId === l.id ? (
              <input
                className="name-input"
                value={editName}
                autoFocus
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => setEditName(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitRename();
                  if (e.key === "Escape") setEditingId(null);
                }}
              />
            ) : (
              <span
                className={`name${l.visible ? "" : " hidden"}`}
                title="Double-click to rename"
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setEditingId(l.id);
                  setEditName(l.name);
                }}
              >
                {l.kind === "group" ? `[${l.name}]` : l.name}
              </span>
            )}
            <span className="role">
              {l.clipToBelow ? "clip · " : ""}
              {l.role}
            </span>
          </li>
        ))}
      </ul>

      {sel && (
        <div className="layer-props">
          <div className="row">
            <span className="muted" style={{ width: 48, fontSize: 12 }}>
              Opacity
            </span>
            <input
              type="range"
              className="grow"
              min={0}
              max={1}
              step={0.05}
              value={shownOpacity}
              onChange={(e) => setDraftOpacity(+e.target.value)}
              onPointerUp={() => {
                if (draftOpacity !== null && draftOpacity !== sel.opacity) upd(sel.id, { opacity: draftOpacity });
                setDraftOpacity(null);
              }}
              onKeyUp={() => {
                if (draftOpacity !== null && draftOpacity !== sel.opacity) upd(sel.id, { opacity: draftOpacity });
                setDraftOpacity(null);
              }}
            />
            <span className="mono muted" style={{ width: 32, textAlign: "right", fontSize: 11 }}>
              {Math.round(shownOpacity * 100)}%
            </span>
          </div>

          <div className="row">
            <select
              className="field sm"
              value={sel.blend}
              aria-label="Blend mode"
              onChange={(e) => upd(sel.id, { blend: e.target.value })}
            >
              {["normal", "multiply", "screen", "add", "overlay"].map((b) => (
                <option key={b} value={b}>
                  {b[0]!.toUpperCase() + b.slice(1)}
                </option>
              ))}
            </select>
            <select
              className="field sm"
              value={sel.role}
              aria-label="Layer role"
              onChange={(e) => upd(sel.id, { role: e.target.value })}
            >
              {LAYER_ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>

          <div className="layer-flags">
            <label className="check" title="Only paint over existing opaque pixels">
              <input type="checkbox" checked={sel.alphaLock} onChange={(e) => upd(sel.id, { alphaLock: e.target.checked })} />
              Alpha lock
            </label>
            <label className="check" title="Clip to opacity of the layer below">
              <input type="checkbox" checked={sel.clipToBelow} onChange={(e) => upd(sel.id, { clipToBelow: e.target.checked })} />
              Clip below
            </label>
            <label className="check" title="Include in PNG/GIF/sheet exports">
              <input type="checkbox" checked={sel.exportable} onChange={(e) => upd(sel.id, { exportable: e.target.checked })} />
              Export
            </label>
          </div>
        </div>
      )}
    </section>
  );
}

export function PalettePanel({ sprite }: { sprite: Sprite }) {
  const { session, color, secondaryColor, set } = useStore();
  const [draftHex, setDraftHex] = useState<string | null>(null);
  const [rampFormOpen, setRampFormOpen] = useState(false);
  const [rampName, setRampName] = useState("Ramp");
  const [rampSteps, setRampSteps] = useState(5);

  const indexed = sprite.colorMode === "indexed";
  const colors = sprite.palette.colors;
  const editSel = indexed && typeof color === "number" && color > 0;
  const currentHex = typeof color === "number" ? toHex(colors[color] ?? 0).slice(0, 7) : color;

  useEffect(() => {
    setDraftHex(null);
  }, [color, currentHex]);

  if (!session) return null;

  const commitColor = (hexValue: string) => {
    if (!indexed) {
      set({ color: hexValue });
      return;
    }
    if (!editSel) return;
    const packed = parseHex(hexValue);
    if (colors[color as number] === packed) return;
    const next = [...colors];
    next[color as number] = packed;
    session.dispatch({ t: "palette.set", colors: next });
  };

  const addColor = () => {
    const packed = parseHex(typeof color === "string" ? color : toHex(colors[color as number] ?? 0xffffffff));
    if (colors.length >= 256) return set({ status: "Palette is at max 256 colors" });
    session.dispatch({ t: "palette.set", colors: [...colors, packed] });
    if (indexed) set({ color: colors.length });
  };

  const removeSelectedColor = () => {
    if (!editSel || colors.length <= 2) return;
    const idx = color as number;
    const next = colors.filter((_, i) => i !== idx);
    session.dispatch({ t: "palette.set", colors: next });
    set({ color: Math.min(idx, next.length - 1) });
  };

  const createHueRamp = () => {
    const baseHex = draftHex ?? currentHex;
    const basePacked = parseHex(baseHex);
    const steps = Math.max(3, Math.min(7, rampSteps));
    const generated = hueShiftRamp(basePacked, steps);
    const nextColors = [...colors];
    const indices: number[] = [];
    for (const c of generated) {
      const existing = nextColors.findIndex((x, i) => i > 0 && x === c);
      if (existing > 0) {
        indices.push(existing);
      } else if (nextColors.length < 256) {
        indices.push(nextColors.length);
        nextColors.push(c);
      }
    }
    if (indices.length < 2) return;
    const nextRamps = [
      ...sprite.palette.ramps,
      { id: newId("rmp"), name: rampName.trim() || "Ramp", indices },
    ];
    session.dispatchBatch(
      [
        { t: "palette.set", colors: nextColors },
        { t: "palette.ramps", ramps: nextRamps },
      ],
      `add ramp ${rampName.trim() || "Ramp"}`,
    );
    setRampFormOpen(false);
    setRampName("Ramp");
  };

  const deleteRamp = (id: string) => {
    session.dispatch({ t: "palette.ramps", ramps: sprite.palette.ramps.filter((r) => r.id !== id) });
  };

  return (
    <section className="panel">
      <header>
        <h3>Palette</h3>
        <span className="meta">{colors.length - 1}</span>
        <span className="tools">
          <button
            className="icon-btn"
            title="Generate hue-shifted ramp from current color"
            onClick={() => setRampFormOpen((v) => !v)}
          >
            <Grid3X3 {...I} />
          </button>
          <button className="icon-btn" title="Add color" onClick={addColor}>
            <Plus {...I} />
          </button>
          {indexed && (
            <button
              className="icon-btn"
              title="Remove selected swatch"
              disabled={!editSel || colors.length <= 2}
              onClick={removeSelectedColor}
            >
              <Trash2 {...I} />
            </button>
          )}
        </span>
      </header>

      <div className="swatches">
        {colors.map((c, i) => {
          const val = i === 0 ? 0 : indexed ? i : toHex(c).slice(0, 7);
          const isPri = color === val;
          const isSec = !isPri && secondaryColor === val;
          return i === 0 ? (
            <button
              key={i}
              className={`sw clear${isPri ? " on" : isSec ? " sec" : ""}`}
              title="0 · transparent (right-click for secondary)"
              onClick={() => set({ color: 0 })}
              onContextMenu={(e) => {
                e.preventDefault();
                set({ secondaryColor: 0 });
              }}
            />
          ) : (
            <button
              key={i}
              className={`sw${isPri ? " on" : isSec ? " sec" : ""}`}
              style={{ background: cssColor(sprite, indexed ? i : c) }}
              title={`#${i} · ${toHex(c).slice(0, 7)} (right-click for secondary)`}
              onClick={() => set({ color: val })}
              onContextMenu={(e) => {
                e.preventDefault();
                set({ secondaryColor: val });
              }}
            />
          );
        })}
      </div>

      <div className="row" style={{ marginTop: 10 }}>
        <input
          type="color"
          value={draftHex ?? currentHex}
          disabled={indexed && !editSel}
          onChange={(e) => {
            const v = e.target.value;
            if (!indexed) set({ color: v });
            else setDraftHex(v);
          }}
          onBlur={(e) => {
            commitColor(e.target.value);
            setDraftHex(null);
          }}
        />
        <span className="mono secondary" style={{ fontSize: 12 }}>
          {color === 0 ? "transparent" : (draftHex ?? currentHex)}
        </span>
        {indexed && draftHex && draftHex !== currentHex && (
          <button
            className="btn xs primary"
            onClick={() => {
              commitColor(draftHex);
              setDraftHex(null);
            }}
          >
            Apply
          </button>
        )}
        <span className="grow" />
        {indexed && <span className="mono muted">#{String(color)}</span>}
      </div>

      {rampFormOpen && (
        <div className="row" style={{ marginTop: 10, padding: 8, borderRadius: 8, background: "var(--bg-deep)", border: "1px solid var(--line)" }}>
          <input
            className="field sm"
            style={{ minWidth: 0 }}
            value={rampName}
            placeholder="Ramp name"
            onChange={(e) => setRampName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && createHueRamp()}
          />
          <input
            className="field sm num"
            style={{ width: 44 }}
            type="number"
            min={3}
            max={7}
            value={rampSteps}
            onChange={(e) => setRampSteps(+e.target.value)}
            title="Number of ramp steps"
          />
          <button className="btn xs primary" onClick={createHueRamp}>
            Add
          </button>
        </div>
      )}

      {sprite.palette.ramps.length > 0 && (
        <div className="ramps">
          {sprite.palette.ramps.map((r) => (
            <div key={r.id} className="ramp" title={r.name}>
              <div className="cells">
                {r.indices.map((ix, idx) => (
                  <span
                    key={`${ix}-${idx}`}
                    style={{ background: cssColor(sprite, indexed ? ix : (colors[ix] ?? 0)) }}
                    onClick={() => set({ color: indexed ? ix : toHex(colors[ix] ?? 0).slice(0, 7) })}
                  />
                ))}
              </div>
              <span className="rname">{r.name}</span>
              <button className="icon-btn" style={{ width: 20, height: 20 }} title="Delete ramp" onClick={() => deleteRamp(r.id)}>
                <X size={11} strokeWidth={1.5} />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** Lazy per-frame thumbnail: only re-composites when THIS frame's revision increments! */
function Thumb({ sprite, frameId, frameRev }: { sprite: Sprite; frameId: string; frameRev: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    if (!sprite.frames.some((f) => f.id === frameId)) return;
    const img = composite(sprite, frameId, { includeNonExportable: false });
    if (img.width <= 92 && img.height <= 92) {
      c.width = img.width;
      c.height = img.height;
      c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
      return;
    }
    const s = Math.min(92 / img.width, 92 / img.height);
    const w = Math.max(1, Math.round(img.width * s));
    const h = Math.max(1, Math.round(img.height * s));
    c.width = w;
    c.height = h;
    const tmp = document.createElement("canvas");
    tmp.width = img.width;
    tmp.height = img.height;
    tmp.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
    const g = c.getContext("2d")!;
    g.imageSmoothingEnabled = false;
    g.drawImage(tmp, 0, 0, w, h);
  }, [sprite, frameId, frameRev]);
  return <canvas ref={ref} />;
}

export function Timeline({ sprite }: { sprite: Sprite }) {
  const { session, frame, layerId, playing, set, previewTag, rev } = useStore();
  const [dur, setDur] = useState("");
  const [tagEditor, setTagEditor] = useState<{
    id: string | null;
    name: string;
    from: number; // 1-based for display
    to: number; // 1-based for display
    direction: Tag["direction"];
  } | null>(null);

  // Per-frame debounced revision snapshot so rapid brush strokes only update dirty frame thumbnails.
  const [settledRevs, setSettledRevs] = useState<Map<string, number>>(() => new Map());
  useEffect(() => {
    if (!session) return;
    const t = setTimeout(() => {
      const next = new Map<string, number>();
      for (const fr of sprite.frames) next.set(fr.id, session.getFrameRev(fr.id));
      setSettledRevs(next);
    }, 180);
    return () => clearTimeout(t);
  }, [session, sprite, rev]);

  const tagOf = useMemo(() => sprite.frames.map((_, i) => sprite.tags.some((t) => i >= t.from && i <= t.to)), [sprite, rev]);
  if (!session) return null;
  const f = sprite.frames[frame];

  const addFrame = (copy: boolean) => {
    const ok = session.dispatch({
      t: "frame.add",
      frame: { id: newId("frm"), durationMs: f?.durationMs ?? 100 },
      index: frame + 1,
      ...(copy && f ? { copyFrom: f.id } : {}),
    });
    if (ok) set({ frame: frame + 1 });
  };

  const moveFrame = (delta: -1 | 1) => {
    if (!f) return;
    const nextIdx = frame + delta;
    if (nextIdx < 0 || nextIdx >= sprite.frames.length) return;
    if (session.dispatch({ t: "frame.move", id: f.id, index: nextIdx })) {
      set({ frame: nextIdx });
    }
  };

  // Linked cel check for active layer + active frame
  const activeCel = f && layerId ? sprite.cels.get(celKey(layerId, f.id)) : undefined;
  const isLinked = Boolean(activeCel?.linkedTo);
  const toggleLinkPrev = () => {
    if (!f || !layerId || frame <= 0) return;
    const prevFrame = sprite.frames[frame - 1];
    if (!prevFrame) return;
    session.dispatch({
      t: "cel.link",
      layerId,
      frameId: f.id,
      to: isLinked ? null : celKey(layerId, prevFrame.id),
    });
  };

  const openNewTag = () => {
    setTagEditor({
      id: null,
      name: "run",
      from: frame + 1,
      to: sprite.frames.length,
      direction: "forward",
    });
  };

  const openEditTag = (t: Tag) => {
    setTagEditor({
      id: t.id,
      name: t.name,
      from: t.from + 1,
      to: t.to + 1,
      direction: t.direction,
    });
  };

  const saveTag = () => {
    if (!tagEditor || !tagEditor.name.trim()) return;
    const maxF = sprite.frames.length;
    const from0 = Math.max(0, Math.min(maxF - 1, Math.round(tagEditor.from) - 1));
    const to0 = Math.max(from0, Math.min(maxF - 1, Math.round(tagEditor.to) - 1));
    session.dispatch({
      t: "tag.set",
      tag: {
        id: tagEditor.id ?? newId("tag"),
        name: tagEditor.name.trim(),
        from: from0,
        to: to0,
        direction: tagEditor.direction,
      },
    });
    setTagEditor(null);
  };

  const deleteTag = (id: string) => {
    const removed = sprite.tags.find((x) => x.id === id);
    session.dispatch({ t: "tag.remove", id });
    if (removed && previewTag === removed.name) set({ previewTag: null });
    setTagEditor(null);
  };

  return (
    <section className="timeline">
      <div className="bar">
        <button className="icon-btn" title="Play / Pause  Enter" onClick={() => set({ playing: !playing })}>
          {playing ? <Pause {...I} /> : <Play {...I} />}
        </button>
        <button className="icon-btn" title="New blank frame" onClick={() => addFrame(false)}>
          <Plus {...I} />
        </button>
        <button className="icon-btn" title="Duplicate frame" onClick={() => addFrame(true)}>
          <CopyPlus {...I} />
        </button>
        <button className="icon-btn" title="Move frame left" disabled={frame <= 0} onClick={() => moveFrame(-1)}>
          <ArrowLeft {...I} />
        </button>
        <button className="icon-btn" title="Move frame right" disabled={frame >= sprite.frames.length - 1} onClick={() => moveFrame(1)}>
          <ArrowRight {...I} />
        </button>
        <button
          className={`icon-btn${isLinked ? " accent-on" : ""}`}
          title={isLinked ? "Unlink cel from previous frame" : "Link active layer cel to previous frame"}
          disabled={frame <= 0 || !layerId}
          onClick={toggleLinkPrev}
        >
          <Link2 {...I} />
        </button>
        <button
          className="icon-btn"
          title="Delete frame"
          disabled={sprite.frames.length < 2}
          onClick={() => f && session.dispatch({ t: "frame.remove", id: f.id })}
        >
          <Trash2 {...I} />
        </button>
        <span className="vsep" />
        <label className="row secondary" style={{ gap: 6, fontSize: 12 }}>
          <span>Duration</span>
          <input
            className="field sm num"
            style={{ width: 56 }}
            type="number"
            min={10}
            max={5000}
            value={dur || f?.durationMs || 100}
            onChange={(e) => setDur(e.target.value)}
            onBlur={() => {
              if (f && dur) {
                const nextMs = Math.max(10, Math.min(5000, Math.round(+dur) || 100));
                if (nextMs !== f.durationMs) session.dispatch({ t: "frame.update", id: f.id, patch: { durationMs: nextMs } });
              }
              setDur("");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
          />
          <span className="muted mono" style={{ fontSize: 11 }}>
            ms
          </span>
        </label>
        <span className="vsep" />
        <button className={`tag-chip${previewTag === null ? " on" : ""}`} onClick={() => set({ previewTag: null })}>
          All
        </button>
        {sprite.tags.map((t) => (
          <span key={t.id} style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
            <button
              className={`tag-chip${previewTag === t.name ? " on" : ""}`}
              onClick={() => set({ previewTag: t.name, frame: t.from })}
              onDoubleClick={() => openEditTag(t)}
              title={`${t.name} (${t.direction}) · double-click to edit`}
            >
              {t.name}
              <span className="mono">
                {t.from + 1}–{t.to + 1}
              </span>
            </button>
            <button className="icon-btn" style={{ width: 20, height: 20 }} title={`Edit tag ${t.name}`} onClick={() => openEditTag(t)}>
              <Pencil size={11} strokeWidth={1.5} />
            </button>
          </span>
        ))}
        <button className="btn xs ghost" onClick={openNewTag}>
          <Plus size={13} strokeWidth={1.5} /> Tag
        </button>
      </div>

      {tagEditor && (
        <div className="tag-inline-form">
          <span className="muted" style={{ fontSize: 12 }}>
            {tagEditor.id ? "Edit tag" : "New tag"}
          </span>
          <input
            className="field sm"
            style={{ width: 120 }}
            placeholder="Tag name"
            value={tagEditor.name}
            autoFocus
            onChange={(e) => setTagEditor({ ...tagEditor, name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") saveTag();
              if (e.key === "Escape") setTagEditor(null);
            }}
          />
          <span className="muted" style={{ fontSize: 12 }}>
            Frames
          </span>
          <input
            className="field sm num"
            style={{ width: 48 }}
            type="number"
            min={1}
            max={sprite.frames.length}
            value={tagEditor.from}
            onChange={(e) => setTagEditor({ ...tagEditor, from: +e.target.value })}
          />
          <span className="muted">–</span>
          <input
            className="field sm num"
            style={{ width: 48 }}
            type="number"
            min={1}
            max={sprite.frames.length}
            value={tagEditor.to}
            onChange={(e) => setTagEditor({ ...tagEditor, to: +e.target.value })}
          />
          <select
            className="field sm"
            style={{ width: 100 }}
            value={tagEditor.direction}
            onChange={(e) => setTagEditor({ ...tagEditor, direction: e.target.value as Tag["direction"] })}
          >
            <option value="forward">Forward</option>
            <option value="reverse">Reverse</option>
            <option value="pingpong">Ping-pong</option>
          </select>
          <button className="btn xs primary" onClick={saveTag}>
            Save
          </button>
          {tagEditor.id && (
            <button className="btn xs danger" onClick={() => deleteTag(tagEditor.id!)}>
              Delete
            </button>
          )}
          <button className="btn xs ghost" onClick={() => setTagEditor(null)}>
            Cancel
          </button>
        </div>
      )}

      <div className="frames">
        {sprite.frames.map((fr, i) => {
          const linkedHere = layerId ? Boolean(sprite.cels.get(celKey(layerId, fr.id))?.linkedTo) : false;
          return (
            <button
              key={fr.id}
              className={`frame-cell${i === frame ? " on" : ""}`}
              onClick={() => set({ frame: i })}
              title={`Frame ${i + 1} · ${fr.durationMs} ms${linkedHere ? " · linked" : ""}`}
            >
              <Thumb sprite={sprite} frameId={fr.id} frameRev={settledRevs.get(fr.id) ?? 0} />
              <span className="meta">
                <span>
                  {i + 1}
                  {linkedHere ? "·L" : ""}
                </span>
                <span>{fr.durationMs}</span>
              </span>
              <span className={`tagline${tagOf[i] ? " tagged" : ""}`} />
            </button>
          );
        })}
      </div>
    </section>
  );
}
