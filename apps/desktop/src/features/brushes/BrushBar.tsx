import type { Sprite } from "@oxel/core";
import { FlipHorizontal2, FlipVertical2, SlidersHorizontal } from "lucide-react";
import { useEffect, useRef } from "react";
import { generateTipMask } from "./brush-engine";
import { useActiveBrush, useBrushStore } from "./brush-store";
import type { BrushDefinition } from "./types";

const MODE_LABELS: Record<BrushDefinition["mode"], string> = {
  normal: "Normal",
  dither: "Dither",
  shade: "Shade",
  replace: "Replace",
  "outline-aware": "Outline",
};

/** Pixel-crisp mini preview of a brush tip mask. */
export function BrushTipThumb({ brush, size = 18 }: { brush: BrushDefinition; size?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const tip = generateTipMask(brush);
    c.width = size;
    c.height = size;
    const g = c.getContext("2d");
    if (!g) return;
    g.clearRect(0, 0, size, size);
    const pad = 2;
    const avail = size - pad * 2;
    const cell = Math.max(1, Math.floor(avail / Math.max(tip.width, tip.height)));
    const ox = Math.floor((size - tip.width * cell) / 2);
    const oy = Math.floor((size - tip.height * cell) / 2);
    g.fillStyle = brush.mode === "shade" ? "#f2662e" : "#ededed";
    for (let y = 0; y < tip.height; y++) {
      for (let x = 0; x < tip.width; x++) {
        if (tip.mask[y * tip.width + x]) {
          g.fillRect(ox + x * cell, oy + y * cell, cell, cell);
        }
      }
    }
  }, [brush, size]);

  return (
    <canvas
      ref={ref}
      style={{
        width: size,
        height: size,
        imageRendering: "pixelated",
        borderRadius: 4,
        background: "var(--canvas-bg)",
        boxShadow: "inset 0 0 0 1px var(--line)",
        flexShrink: 0,
      }}
    />
  );
}

export interface BrushBarProps {
  sprite?: Sprite | null;
  onOpenStudio?: () => void;
}

/**
 * Compact workstation brush selector bar for ToolOptions or sidebar.
 * Lets artists switch presets, tweak size/mode, toggle X/Y symmetry, and launch Brush Studio.
 */
export function BrushBar({ onOpenStudio }: BrushBarProps) {
  const { brushes, selectBrush, updateBrush, setSymmetry, setStudioOpen } = useBrushStore();
  const { brush, symmetry } = useActiveBrush();

  const openStudio = () => {
    if (onOpenStudio) onOpenStudio();
    else setStudioOpen(true);
  };

  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
      <BrushTipThumb brush={brush} size={20} />
      <select
        className="field"
        aria-label="Active brush"
        style={{ height: 26, width: 154, fontSize: 12 }}
        value={brush.id}
        onChange={(e) => selectBrush(e.target.value)}
      >
        <optgroup label="Built-in">
          {brushes.filter((b) => b.builtin).map((b) => (
            <option key={b.id} value={b.id}>{b.name}</option>
          ))}
        </optgroup>
        {brushes.some((b) => !b.builtin) && (
          <optgroup label="Custom">
            {brushes.filter((b) => !b.builtin).map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </optgroup>
        )}
      </select>

      <span
        className="mono"
        style={{
          fontSize: 11,
          padding: "2px 6px",
          borderRadius: 5,
          background: "var(--raised)",
          border: "1px solid var(--line)",
          color: brush.mode === "normal" ? "var(--text-2)" : "var(--accent)",
          whiteSpace: "nowrap",
        }}
        title="Brush mode"
      >
        {MODE_LABELS[brush.mode]}
      </span>

      <label className="row" style={{ gap: 4, fontSize: 12 }}>
        <span className="muted">Px</span>
        <input
          className="field num"
          type="number"
          min={1}
          max={32}
          style={{ height: 26, width: 48 }}
          value={brush.size}
          onChange={(e) => updateBrush(brush.id, { size: Math.max(1, Math.min(32, Number(e.target.value) || 1)) })}
        />
      </label>

      <button
        type="button"
        className={`icon-btn${symmetry.x ? " on" : ""}`}
        style={{ width: 26, height: 26 }}
        title="Mirror X symmetry"
        aria-label="Mirror X symmetry"
        aria-pressed={symmetry.x}
        onClick={() => setSymmetry({ x: !symmetry.x })}
      >
        <FlipHorizontal2 size={14} strokeWidth={1.5} />
      </button>
      <button
        type="button"
        className={`icon-btn${symmetry.y ? " on" : ""}`}
        style={{ width: 26, height: 26 }}
        title="Mirror Y symmetry"
        aria-label="Mirror Y symmetry"
        aria-pressed={symmetry.y}
        onClick={() => setSymmetry({ y: !symmetry.y })}
      >
        <FlipVertical2 size={14} strokeWidth={1.5} />
      </button>

      <button
        type="button"
        className="btn sm"
        style={{ height: 26 }}
        title="Open Custom Brush Studio (.oxcel)"
        onClick={openStudio}
      >
        <SlidersHorizontal size={13} strokeWidth={1.5} />
        Studio
      </button>
    </div>
  );
}
