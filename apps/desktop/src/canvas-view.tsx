import {
  celKey,
  composite,
  ellipse,
  encodePixels,
  line,
  parseHex,
  plotToPatch,
  readRegion,
  rect,
  resolveCel,
  rotateGrid,
  spriteRegion,
  toHex,
  unpack,
  type Command,
  type Point,
  type Region,
  type Sprite,
} from "@oxel/core";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { computeBrushStroke, useActiveBrush, useBrushStore } from "./features/brushes";
import type { Session } from "./session";
import { stepZoom, useStore, type SelectionState, type ToolName } from "./store";

const CHECK_A = "#1c1c1f";
const CHECK_B = "#242428";
const EMBER = "#f2662e";

export function imageToCanvas(img: { width: number; height: number; data: Uint8ClampedArray }) {
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return c;
}

export function cssColor(s: Sprite, v: number | string): string {
  if (typeof v === "string") return v;
  const c = s.colorMode === "indexed" ? (s.palette.colors[v] ?? 0) : v;
  const [r, g, b, a] = unpack(c);
  return `rgba(${r},${g},${b},${a / 255})`;
}

export function numericColor(s: Sprite, v: number | string): number {
  if (typeof v === "number") return v;
  if (s.colorMode === "rgba") return parseHex(v);
  const packed = parseHex(v);
  const idx = s.palette.colors.findIndex((c, i) => i > 0 && c === packed);
  return idx > 0 ? idx : 1;
}

/** 4-connected BFS flood fill returning matching pixel coordinates. */
function floodFillPoints(w: number, h: number, sx: number, sy: number, match: (x: number, y: number) => boolean): Point[] {
  if (sx < 0 || sy < 0 || sx >= w || sy >= h || !match(sx, sy)) return [];
  const seen = new Uint8Array(w * h);
  const stack: Point[] = [[sx, sy]];
  seen[sy * w + sx] = 1;
  const out: Point[] = [];
  while (stack.length) {
    const [x, y] = stack.pop()!;
    out.push([x, y]);
    const dirs: Point[] = [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]];
    for (const [nx, ny] of dirs) {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const idx = ny * w + nx;
      if (seen[idx] || !match(nx, ny)) continue;
      seen[idx] = 1;
      stack.push([nx, ny]);
    }
  }
  return out;
}

/** Square brush centered on each point, deduplicated. */
function brushPoints(pts: Point[], size: number): Point[] {
  const out = new Map<string, Point>();
  if (size <= 1) {
    for (const p of pts) out.set(`${p[0]},${p[1]}`, p);
    return [...out.values()];
  }
  const o = Math.floor((size - 1) / 2);
  for (const [x, y] of pts) {
    for (let dy = 0; dy < size; dy++) {
      for (let dx = 0; dx < size; dx++) {
        const px = x + dx - o;
        const py = y + dy - o;
        out.set(`${px},${py}`, [px, py]);
      }
    }
  }
  return [...out.values()];
}

function mirrorPoints(pts: Point[], w: number, h: number, symX: boolean, symY: boolean): Point[] {
  if (!symX && !symY) return pts;
  const out = new Map<string, Point>();
  const add = (x: number, y: number) => out.set(`${x},${y}`, [x, y]);
  for (const [x, y] of pts) {
    add(x, y);
    if (symX) add(w - 1 - x, y);
    if (symY) add(x, h - 1 - y);
    if (symX && symY) add(w - 1 - x, h - 1 - y);
  }
  return [...out.values()];
}

function maskBounds(mask: Uint8Array, w: number, h: number): Region | null {
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x]) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

function makeSelectionFromMask(mask: Uint8Array, w: number, h: number): SelectionState | null {
  const bounds = maskBounds(mask, w, h);
  if (!bounds) return null;
  return { mask, width: w, height: h, bounds };
}

/** Point-in-polygon rasterization for Lasso selection. */
function polygonMask(pts: Point[], w: number, h: number): Uint8Array {
  const mask = new Uint8Array(w * h);
  if (pts.length < 3) {
    for (const [x, y] of pts) {
      if (x >= 0 && y >= 0 && x < w && y < h) mask[y * w + x] = 1;
    }
    return mask;
  }
  let minY = h;
  let maxY = 0;
  for (const [, y] of pts) {
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  minY = Math.max(0, Math.floor(minY));
  maxY = Math.min(h - 1, Math.ceil(maxY));

  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5;
    const xs: number[] = [];
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i]!;
      const [xj, yj] = pts[j]!;
      if ((yi + 0.5 > py) !== (yj + 0.5 > py)) {
        xs.push(xi + ((py - (yi + 0.5)) * (xj - xi)) / (yj - yi));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = Math.max(0, Math.floor(xs[k]!));
      const x1 = Math.min(w - 1, Math.ceil(xs[k + 1]!));
      for (let x = x0; x <= x1; x++) mask[y * w + x] = 1;
    }
  }
  // Include boundary pixels so thin lasso strokes feel responsive
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    for (const [x, y] of line(a[0], a[1], b[0], b[1])) {
      if (x >= 0 && y >= 0 && x < w && y < h) mask[y * w + x] = 1;
    }
  }
  return mask;
}

/** Transform active selection (or entire active layer cel) cleanly via @oxel/core. */
export function transformSelection(
  session: Session,
  sprite: Sprite,
  layerId: string,
  frameId: string,
  selection: SelectionState | null,
  op: "flip-h" | "flip-v" | "rot-cw" | "rot-ccw" | "clear",
) {
  const layer = sprite.layers.find((l) => l.id === layerId);
  if (!layer || layer.locked || layer.kind === "group") return;
  const w = sprite.width;
  const h = sprite.height;
  const grid = readRegion(sprite, resolveCel(sprite, celKey(layerId, frameId)), spriteRegion(sprite));
  const out = sprite.colorMode === "indexed" ? new Uint8Array(grid) : new Uint32Array(grid);

  if (op === "clear") {
    if (selection) {
      for (let i = 0; i < w * h; i++) if (selection.mask[i]) out[i] = 0;
    } else {
      out.fill(0);
    }
    session.dispatch({ t: "cel.patch", layerId, frameId, region: { x: 0, y: 0, w, h }, data: encodePixels(out) });
    return;
  }

  // Determine bounding region: selection bounds if selected, else non-empty content bounds
  let reg: Region | null = selection ? selection.bounds : null;
  if (!reg) {
    const nonEmpty = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) nonEmpty[i] = grid[i] ? 1 : 0;
    reg = maskBounds(nonEmpty, w, h);
  }
  if (!reg) return;

  const { x: rx, y: ry, w: rw, h: rh } = reg;
  const patch = sprite.colorMode === "indexed" ? new Uint8Array(rw * rh) : new Uint32Array(rw * rh);
  for (let py = 0; py < rh; py++) {
    for (let px = 0; px < rw; px++) {
      const si = (ry + py) * w + (rx + px);
      if (!selection || selection.mask[si]) {
        patch[py * rw + px] = grid[si]!;
        out[si] = 0;
      }
    }
  }

  let nextPatch: Uint8Array | Uint32Array = patch;
  let nw = rw;
  let nh = rh;

  if (op === "flip-h") {
    const f = sprite.colorMode === "indexed" ? new Uint8Array(rw * rh) : new Uint32Array(rw * rh);
    for (let py = 0; py < rh; py++) {
      for (let px = 0; px < rw; px++) f[py * rw + (rw - 1 - px)] = patch[py * rw + px]!;
    }
    nextPatch = f;
  } else if (op === "flip-v") {
    const f = sprite.colorMode === "indexed" ? new Uint8Array(rw * rh) : new Uint32Array(rw * rh);
    for (let py = 0; py < rh; py++) {
      for (let px = 0; px < rw; px++) f[(rh - 1 - py) * rw + px] = patch[py * rw + px]!;
    }
    nextPatch = f;
  } else {
    const deg = op === "rot-cw" ? 90 : -90;
    const rotated = rotateGrid(patch, rw, rh, deg);
    // rotateGrid preserves square or rotates in-place; for exact 90° transpose, compute clean lossless 90° swap
    nw = rh;
    nh = rw;
    const f = sprite.colorMode === "indexed" ? new Uint8Array(nw * nh) : new Uint32Array(nw * nh);
    for (let py = 0; py < rh; py++) {
      for (let px = 0; px < rw; px++) {
        const v = patch[py * rw + px]!;
        if (op === "rot-cw") f[px * nw + (nw - 1 - py)] = v;
        else f[(nh - 1 - px) * nw + py] = v;
      }
    }
    void rotated;
    nextPatch = f;
  }

  const dx = Math.round(rx + (rw - nw) / 2);
  const dy = Math.round(ry + (rh - nh) / 2);
  const nextMask = selection ? new Uint8Array(w * h) : null;

  for (let py = 0; py < nh; py++) {
    for (let px = 0; px < nw; px++) {
      const tx = dx + px;
      const ty = dy + py;
      if (tx < 0 || ty < 0 || tx >= w || ty >= h) continue;
      const v = nextPatch[py * nw + px]!;
      if (v) out[ty * w + tx] = v;
      if (nextMask) nextMask[ty * w + tx] = 1;
    }
  }

  session.dispatch({ t: "cel.patch", layerId, frameId, region: { x: 0, y: 0, w, h }, data: encodePixels(out) });
  if (nextMask) {
    useStore.getState().set({ selection: makeSelectionFromMask(nextMask, w, h) });
  }
}

interface DragState {
  tool: ToolName;
  start: Point;
  last: Point;
  path: Point[];
  /** For Move tool: lifted pixels & base background snapshot */
  moveData?: {
    base: Uint8Array | Uint32Array;
    lifted: { x: number; y: number; v: number }[];
    origMask: Uint8Array | null;
  };
  /** Shift/Alt selection modifier */
  selOp?: "replace" | "add" | "sub";
}

/**
 * The canvas: composite from @oxel/core (same renderer as AI & export), drawn with crisp
 * pixel edges, cached checkerboard, cached canvas dimensions, custom brush engine,
 * symmetry guides, tiled view, selection masks, and move/transform.
 */
export function CanvasView() {
  const {
    session,
    rev,
    zoom,
    onion,
    onionPrev,
    onionNext,
    onionOpacity,
    grid,
    frame,
    tool,
    color,
    secondaryColor,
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
    agentCursor,
    set,
  } = useStore();
  const { brush: activeBrush, symmetry: brushSym } = useActiveBrush();
  const symX = symmetryX || brushSym.x;
  const symY = symmetryY || brushSym.y;

  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const checkerRef = useRef<{ cs: number; pattern: CanvasPattern | null }>({ cs: 0, pattern: null });
  const drag = useRef<DragState | null>(null);
  const pan = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const prevZoomRef = useRef(zoom);

  const [off, setOff] = useState<{ x: number; y: number } | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [space, setSpace] = useState(false);
  const [panning, setPanning] = useState(false);
  const sprite = session?.doc.sprite ?? null;

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Only re-center when switching documents; preserve pan smoothly when zooming!
  useEffect(() => {
    setOff(null);
    prevZoomRef.current = useStore.getState().zoom;
  }, [session]);

  useEffect(() => {
    const prevZ = prevZoomRef.current;
    prevZoomRef.current = zoom;
    if (prevZ === zoom || !off || !sprite || size.w < 1 || size.h < 1) return;
    // Zoom around viewport center
    const cx = size.w / 2;
    const cy = size.h / 2;
    const ratio = zoom / prevZ;
    setOff({
      x: Math.round(cx - (cx - off.x) * ratio),
      y: Math.round(cy - (cy - off.y) * ratio),
    });
  }, [zoom, sprite, size.w, size.h]);

  // Space-bar pan with window blur guard so it never sticks.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      const el = e.target instanceof Element ? e.target : null;
      if (el?.closest("input, textarea, select")) return;
      e.preventDefault();
      setSpace(e.type === "keydown");
    };
    const onBlur = () => setSpace(false);
    addEventListener("keydown", onKey);
    addEventListener("keyup", onKey);
    addEventListener("blur", onBlur);
    return () => {
      removeEventListener("keydown", onKey);
      removeEventListener("keyup", onKey);
      removeEventListener("blur", onBlur);
    };
  }, []);

  // Resize canvases ONLY when viewport dimensions actually change (never on pan!).
  useLayoutEffect(() => {
    const c = canvas.current;
    const o = overlay.current;
    if (!c || !o || size.w < 1 || size.h < 1) return;
    if (c.width !== size.w || c.height !== size.h) {
      c.width = size.w;
      c.height = size.h;
      checkerRef.current = { cs: 0, pattern: null };
    }
    if (o.width !== size.w || o.height !== size.h) {
      o.width = size.w;
      o.height = size.h;
    }
  }, [size.w, size.h]);

  const W = Math.max(1, Math.round((sprite?.width ?? 0) * zoom));
  const H = Math.max(1, Math.round((sprite?.height ?? 0) * zoom));
  const pos = off ?? { x: Math.round((size.w - W) / 2), y: Math.round((size.h - H) / 2) };

  const composited = useMemo(() => {
    if (!sprite) return null;
    const f = sprite.frames[frame];
    if (!f) return null;
    return imageToCanvas(
      composite(
        sprite,
        f.id,
        onion ? { onion: { prev: onionPrev, next: onionNext, opacity: onionOpacity } } : {},
      ),
    );
  }, [sprite, rev, onion, onionPrev, onionNext, onionOpacity, frame]);

  // Render main canvas (does NOT resize canvases or recreate checkerboard on pan!).
  useEffect(() => {
    const c = canvas.current;
    if (!c || !sprite || !composited || size.w < 1 || size.h < 1) return;
    const g = c.getContext("2d")!;
    g.clearRect(0, 0, size.w, size.h);

    const vx0 = Math.max(0, pos.x);
    const vy0 = Math.max(0, pos.y);
    const vx1 = Math.min(size.w, pos.x + W);
    const vy1 = Math.min(size.h, pos.y + H);

    // Optional 3x3 tiled neighbors behind main canvas
    if (tiledView) {
      g.save();
      g.globalAlpha = 0.42;
      g.imageSmoothingEnabled = false;
      for (let ty = -1; ty <= 1; ty++) {
        for (let tx = -1; tx <= 1; tx++) {
          if (tx === 0 && ty === 0) continue;
          g.drawImage(composited, pos.x + tx * W, pos.y + ty * H, W, H);
        }
      }
      g.restore();
    }

    if (vx1 > vx0 && vy1 > vy0) {
      const cs = Math.max(4, Math.round(zoom >= 1 ? zoom * Math.max(1, Math.round(8 / zoom)) : 8));
      if (checkerRef.current.cs !== cs || !checkerRef.current.pattern) {
        const pat = document.createElement("canvas");
        pat.width = cs * 2;
        pat.height = cs * 2;
        const pg = pat.getContext("2d")!;
        pg.fillStyle = CHECK_A;
        pg.fillRect(0, 0, cs * 2, cs * 2);
        pg.fillStyle = CHECK_B;
        pg.fillRect(cs, 0, cs, cs);
        pg.fillRect(0, cs, cs, cs);
        checkerRef.current = { cs, pattern: g.createPattern(pat, "repeat") };
      }
      if (checkerRef.current.pattern) {
        g.save();
        g.translate(pos.x, pos.y);
        g.fillStyle = checkerRef.current.pattern;
        g.fillRect(vx0 - pos.x, vy0 - pos.y, vx1 - vx0, vy1 - vy0);
        g.restore();
      }
      g.imageSmoothingEnabled = false;
      g.drawImage(composited, pos.x, pos.y, W, H);
    }

    // Canvas border
    g.strokeStyle = "rgba(237,237,237,0.12)";
    g.lineWidth = 1;
    g.strokeRect(pos.x + 0.5, pos.y + 0.5, W - 1, H - 1);

    // Pixel grid
    if (grid && zoom >= 6) {
      const x0 = Math.max(1, Math.floor(-pos.x / zoom));
      const x1 = Math.min(sprite.width - 1, Math.ceil((size.w - pos.x) / zoom));
      const y0 = Math.max(1, Math.floor(-pos.y / zoom));
      const y1 = Math.min(sprite.height - 1, Math.ceil((size.h - pos.y) / zoom));
      const gx0 = Math.max(0, pos.x);
      const gx1 = Math.min(size.w, pos.x + W);
      const gy0 = Math.max(0, pos.y);
      const gy1 = Math.min(size.h, pos.y + H);
      g.strokeStyle = "rgba(255,255,255,0.05)";
      g.beginPath();
      for (let x = x0; x <= x1; x++) {
        const px = pos.x + x * zoom + 0.5;
        g.moveTo(px, gy0);
        g.lineTo(px, gy1);
      }
      for (let y = y0; y <= y1; y++) {
        const py = pos.y + y * zoom + 0.5;
        g.moveTo(gx0, py);
        g.lineTo(gx1, py);
      }
      g.stroke();
      g.strokeStyle = "rgba(255,255,255,0.13)";
      g.beginPath();
      for (let x = Math.max(8, Math.ceil(x0 / 8) * 8); x <= x1; x += 8) {
        const px = pos.x + x * zoom + 0.5;
        g.moveTo(px, gy0);
        g.lineTo(px, gy1);
      }
      for (let y = Math.max(8, Math.ceil(y0 / 8) * 8); y <= y1; y += 8) {
        const py = pos.y + y * zoom + 0.5;
        g.moveTo(gx0, py);
        g.lineTo(gx1, py);
      }
      g.stroke();
    }

    // Symmetry guides
    if (symX || symY) {
      g.save();
      g.strokeStyle = "rgba(242, 102, 46, 0.55)";
      g.lineWidth = 1;
      g.setLineDash([4, 4]);
      g.beginPath();
      if (symX) {
        const sx = pos.x + W / 2 + 0.5;
        g.moveTo(sx, Math.max(0, pos.y - 12));
        g.lineTo(sx, Math.min(size.h, pos.y + H + 12));
      }
      if (symY) {
        const sy = pos.y + H / 2 + 0.5;
        g.moveTo(Math.max(0, pos.x - 12), sy);
        g.lineTo(Math.min(size.w, pos.x + W + 12), sy);
      }
      g.stroke();
      g.restore();
    }
  }, [sprite, composited, zoom, grid, symX, symY, tiledView, W, H, pos.x, pos.y, size.w, size.h]);

  // Draw persistent overlay (selection boundary + agent cursor) when not actively dragging.
  const drawOverlayGuides = (g: CanvasRenderingContext2D) => {
    if (!sprite) return;
    if (selection && selection.width === sprite.width && selection.height === sprite.height) {
      const { mask, width: sw, height: sh, bounds } = selection;
      g.save();
      g.lineWidth = 1;
      const drawEdges = (colorStr: string, dash: number[], offset: number) => {
        g.strokeStyle = colorStr;
        g.setLineDash(dash);
        g.lineDashOffset = offset;
        g.beginPath();
        for (let y = bounds.y; y < bounds.y + bounds.h; y++) {
          for (let x = bounds.x; x < bounds.x + bounds.w; x++) {
            if (!mask[y * sw + x]) continue;
            const px = pos.x + x * zoom;
            const py = pos.y + y * zoom;
            if (y === 0 || !mask[(y - 1) * sw + x]) {
              g.moveTo(px, py + 0.5);
              g.lineTo(px + zoom, py + 0.5);
            }
            if (y === sh - 1 || !mask[(y + 1) * sw + x]) {
              g.moveTo(px, py + zoom - 0.5);
              g.lineTo(px + zoom, py + zoom - 0.5);
            }
            if (x === 0 || !mask[y * sw + (x - 1)]) {
              g.moveTo(px + 0.5, py);
              g.lineTo(px + 0.5, py + zoom);
            }
            if (x === sw - 1 || !mask[y * sw + (x + 1)]) {
              g.moveTo(px + zoom - 0.5, py);
              g.lineTo(px + zoom - 0.5, py + zoom);
            }
          }
        }
        g.stroke();
      };
      drawEdges("#0f0f10", [], 0);
      drawEdges("#ededed", [4, 4], 0);
      g.restore();
    }

    if (agentCursor) {
      const [x, y] = agentCursor;
      const sx = pos.x + x * zoom;
      const sy = pos.y + y * zoom;
      g.strokeStyle = EMBER;
      g.lineWidth = 2;
      g.strokeRect(sx - 1, sy - 1, zoom + 2, zoom + 2);
      const label = `AI  ${x},${y}`;
      g.font = "500 11px 'Geist Mono Variable', monospace";
      const tw = g.measureText(label).width + 12;
      const lx = Math.min(g.canvas.width - tw, sx + zoom + 6);
      const ly = Math.max(0, sy - 22);
      g.fillStyle = EMBER;
      g.beginPath();
      g.roundRect(lx, ly, tw, 18, 4);
      g.fill();
      g.fillStyle = "#1a0d07";
      g.fillText(label, lx + 6, ly + 13);
    }
  };

  useEffect(() => {
    const o = overlay.current;
    if (!o || !sprite || drag.current) return;
    const g = o.getContext("2d")!;
    g.clearRect(0, 0, o.width, o.height);
    drawOverlayGuides(g);
  }, [agentCursor, selection, sprite, zoom, rev, pos.x, pos.y, size.w, size.h]);

  if (!session || !sprite) return <div className="viewport" ref={wrap} />;

  const at = (e: React.PointerEvent): Point => {
    const r = wrap.current!.getBoundingClientRect();
    return [
      Math.floor(((e.clientX - r.left - pos.x) / W) * sprite.width),
      Math.floor(((e.clientY - r.top - pos.y) / H) * sprite.height),
    ];
  };
  const handMode = tool === "hand" || space;
  const fid = sprite.frames[frame]?.id;

  const activeBrushEffective = () => ({
    ...activeBrush,
    pixelPerfect: activeBrush.pixelPerfect || (activeBrush.tipKind === "pixel-perfect" && pixelPerfect),
  });

  const shapePts = (t: ToolName, a: Point, b: Point): Point[] => {
    const reg = {
      x: Math.min(a[0], b[0]),
      y: Math.min(a[1], b[1]),
      w: Math.abs(a[0] - b[0]) + 1,
      h: Math.abs(a[1] - b[1]) + 1,
    };
    let pts: Point[] = [];
    if (t === "line") pts = brushPoints(line(a[0], a[1], b[0], b[1]), brush);
    else if (t === "rect") pts = rect(reg, filled);
    else if (t === "ellipse") pts = ellipse(reg, filled);
    pts = mirrorPoints(pts, sprite.width, sprite.height, symX, symY);
    if (selection) {
      pts = pts.filter(([x, y]) => x >= 0 && y >= 0 && x < sprite.width && y < sprite.height && selection.mask[y * sprite.width + x]);
    }
    return pts;
  };

  const renderStrokePreview = (path: Point[], isErase: boolean) => {
    const o = overlay.current;
    if (!o || !fid || !layerId) return;
    const g = o.getContext("2d")!;
    g.clearRect(0, 0, o.width, o.height);
    drawOverlayGuides(g);
    const colNum = numericColor(sprite, color);
    const secNum = numericColor(sprite, secondaryColor);
    const res = computeBrushStroke(sprite, layerId, fid, path, activeBrushEffective(), {
      color: colNum,
      secondaryColor: secNum,
      erase: isErase,
      symmetry: { x: symX, y: symY },
      selectionMask: selection?.mask ?? null,
    });
    const s = Math.max(1, zoom);
    for (const ed of res.edits) {
      g.fillStyle = ed.value === 0 ? "rgba(229,72,77,0.55)" : cssColor(sprite, ed.value);
      g.fillRect(pos.x + ed.x * zoom, pos.y + ed.y * zoom, s, s);
    }
  };

  const renderShapePreview = (pts: Point[]) => {
    const o = overlay.current;
    if (!o) return;
    const g = o.getContext("2d")!;
    g.clearRect(0, 0, o.width, o.height);
    drawOverlayGuides(g);
    g.fillStyle = color === 0 ? "rgba(229,72,77,0.55)" : cssColor(sprite, color);
    const s = Math.max(1, zoom);
    for (const [x, y] of pts) {
      if (x >= 0 && y >= 0 && x < sprite.width && y < sprite.height) {
        g.fillRect(pos.x + x * zoom, pos.y + y * zoom, s, s);
      }
    }
  };

  const renderRectSelectionPreview = (a: Point, b: Point) => {
    const o = overlay.current;
    if (!o) return;
    const g = o.getContext("2d")!;
    g.clearRect(0, 0, o.width, o.height);
    drawOverlayGuides(g);
    const x0 = Math.max(0, Math.min(a[0], b[0]));
    const y0 = Math.max(0, Math.min(a[1], b[1]));
    const x1 = Math.min(sprite.width - 1, Math.max(a[0], b[0]));
    const y1 = Math.min(sprite.height - 1, Math.max(a[1], b[1]));
    g.fillStyle = "rgba(242, 102, 46, 0.14)";
    g.strokeStyle = EMBER;
    g.lineWidth = 1;
    g.fillRect(pos.x + x0 * zoom, pos.y + y0 * zoom, (x1 - x0 + 1) * zoom, (y1 - y0 + 1) * zoom);
    g.strokeRect(pos.x + x0 * zoom + 0.5, pos.y + y0 * zoom + 0.5, (x1 - x0 + 1) * zoom - 1, (y1 - y0 + 1) * zoom - 1);
  };

  const renderLassoPreview = (pts: Point[]) => {
    const o = overlay.current;
    if (!o || pts.length === 0) return;
    const g = o.getContext("2d")!;
    g.clearRect(0, 0, o.width, o.height);
    drawOverlayGuides(g);
    g.strokeStyle = EMBER;
    g.lineWidth = 1.5;
    g.beginPath();
    pts.forEach(([x, y], i) => {
      const sx = pos.x + (x + 0.5) * zoom;
      const sy = pos.y + (y + 0.5) * zoom;
      if (i === 0) g.moveTo(sx, sy);
      else g.lineTo(sx, sy);
    });
    g.stroke();
  };

  const renderMovePreview = (d: DragState, cur: Point) => {
    const o = overlay.current;
    if (!o || !d.moveData) return;
    const g = o.getContext("2d")!;
    g.clearRect(0, 0, o.width, o.height);
    const dx = cur[0] - d.start[0];
    const dy = cur[1] - d.start[1];
    const s = Math.max(1, zoom);
    // Mask out original lifted positions on overlay with subtle dark veil
    g.fillStyle = "rgba(12,12,13,0.72)";
    for (const px of d.moveData.lifted) {
      g.fillRect(pos.x + px.x * zoom, pos.y + px.y * zoom, s, s);
    }
    // Draw shifted lifted pixels
    for (const px of d.moveData.lifted) {
      const nx = px.x + dx;
      const ny = px.y + dy;
      if (nx < 0 || ny < 0 || nx >= sprite.width || ny >= sprite.height) continue;
      g.fillStyle = cssColor(sprite, px.v);
      g.fillRect(pos.x + nx * zoom, pos.y + ny * zoom, s, s);
    }
  };

  const runFill = (p: Point) => {
    if (!fid || !layerId) return;
    if (p[0] < 0 || p[1] < 0 || p[0] >= sprite.width || p[1] >= sprite.height) return;
    const layer = sprite.layers.find((l) => l.id === layerId);
    if (!layer || layer.locked || layer.kind === "group") {
      set({ status: "Active layer is locked or a group" });
      return;
    }

    const w = sprite.width;
    const h = sprite.height;
    const layerGrid = readRegion(sprite, resolveCel(sprite, celKey(layerId, fid)), spriteRegion(sprite));
    const fillVal = numericColor(sprite, color);

    // Sample grid: either active layer OR flattened visible composite when fillAllLayers is on
    let sampleGrid: Uint8Array | Uint32Array = layerGrid;
    if (fillAllLayers) {
      const flat = composite(sprite, fid, { includeNonExportable: false });
      const packed = new Uint32Array(w * h);
      for (let i = 0; i < w * h; i++) {
        const a = flat.data[i * 4 + 3]!;
        packed[i] =
          a === 0
            ? 0
            : (((flat.data[i * 4]! << 24) | (flat.data[i * 4 + 1]! << 16) | (flat.data[i * 4 + 2]! << 8) | a) >>> 0);
      }
      sampleGrid = packed;
    }

    const target = sampleGrid[p[1] * w + p[0]]!;
    let pts: Point[];
    if (fillContiguous) {
      pts = floodFillPoints(w, h, p[0], p[1], (x, y) => sampleGrid[y * w + x] === target);
    } else {
      pts = [];
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (sampleGrid[y * w + x] === target) pts.push([x, y]);
        }
      }
    }

    if (selection) pts = pts.filter(([x, y]) => selection.mask[y * w + x]);
    if (layer.alphaLock) pts = pts.filter(([x, y]) => layerGrid[y * w + x] !== 0);
    if (!pts.length) return;

    const cmd = plotToPatch(sprite, layerId, fid, [{ points: pts, value: fillVal }]);
    if (cmd) session.dispatch(cmd);
  };

  const runMagicWand = (p: Point, selOp: "replace" | "add" | "sub") => {
    if (!fid || !layerId) return;
    const w = sprite.width;
    const h = sprite.height;
    if (p[0] < 0 || p[1] < 0 || p[0] >= w || p[1] >= h) {
      if (selOp === "replace") set({ selection: null });
      return;
    }
    const gridData = readRegion(sprite, resolveCel(sprite, celKey(layerId, fid)), spriteRegion(sprite));
    const target = gridData[p[1] * w + p[0]]!;
    const pts = fillContiguous
      ? floodFillPoints(w, h, p[0], p[1], (x, y) => gridData[y * w + x] === target)
      : (() => {
          const arr: Point[] = [];
          for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (gridData[y * w + x] === target) arr.push([x, y]);
          return arr;
        })();

    const mask = selOp === "replace" || !selection ? new Uint8Array(w * h) : new Uint8Array(selection.mask);
    for (const [x, y] of pts) {
      mask[y * w + x] = selOp === "sub" ? 0 : 1;
    }
    set({ selection: makeSelectionFromMask(mask, w, h) });
  };

  const runEyedropper = (p: Point) => {
    if (!fid) return;
    if (p[0] < 0 || p[1] < 0 || p[0] >= sprite.width || p[1] >= sprite.height) return;
    const l = sprite.layers.find((x) => x.id === layerId);
    let picked = 0;
    if (l && l.kind !== "group") {
      const g = readRegion(sprite, resolveCel(sprite, celKey(l.id, fid)), spriteRegion(sprite));
      picked = g[p[1] * sprite.width + p[0]] ?? 0;
    }
    if (picked) {
      if (sprite.colorMode === "indexed") {
        set({ color: picked, tool: "pencil" });
      } else {
        set({ color: toHex(picked).slice(0, 7), tool: "pencil" });
      }
      return;
    }
    // Fallback: sample composited visible pixel
    const flat = composite(sprite, fid, { includeNonExportable: false });
    const off4 = (p[1] * sprite.width + p[0]) * 4;
    const r = flat.data[off4]!;
    const g = flat.data[off4 + 1]!;
    const b = flat.data[off4 + 2]!;
    const a = flat.data[off4 + 3]!;
    if (a === 0) return;
    const packed = (((r << 24) | (g << 16) | (b << 8) | a) >>> 0);
    if (sprite.colorMode === "rgba") {
      set({ color: toHex(packed).slice(0, 7), tool: "pencil" });
    } else {
      const idx = sprite.palette.colors.findIndex((c, i) => i > 0 && c === packed);
      if (idx > 0) set({ color: idx, tool: "pencil" });
    }
  };

  const down = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture(e.pointerId);
    if (handMode || e.button === 1) {
      pan.current = { x: e.clientX, y: e.clientY, px: pos.x, py: pos.y };
      setPanning(true);
      return;
    }
    if (e.button !== 0 || !fid) return;
    const p = at(e);

    if (tool === "fill") return runFill(p);
    if (tool === "picker") return runEyedropper(p);
    if (tool === "select-wand") {
      const op = e.shiftKey ? "add" : e.altKey ? "sub" : "replace";
      return runMagicWand(p, op);
    }

    if (tool === "move") {
      if (!layerId) return;
      const layer = sprite.layers.find((l) => l.id === layerId);
      if (!layer || layer.locked || layer.kind === "group") {
        set({ status: "Active layer is locked or a group" });
        return;
      }
      const w = sprite.width;
      const h = sprite.height;
      const gridData = readRegion(sprite, resolveCel(sprite, celKey(layerId, fid)), spriteRegion(sprite));
      const base = sprite.colorMode === "indexed" ? new Uint8Array(gridData) : new Uint32Array(gridData);
      const lifted: { x: number; y: number; v: number }[] = [];
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          if (selection && !selection.mask[i]) continue;
          const v = gridData[i]!;
          if (v !== 0) {
            lifted.push({ x, y, v });
            base[i] = 0;
          }
        }
      }
      if (!lifted.length) return;
      drag.current = {
        tool: "move",
        start: p,
        last: p,
        path: [p],
        moveData: { base, lifted, origMask: selection ? new Uint8Array(selection.mask) : null },
      };
      renderMovePreview(drag.current, p);
      return;
    }

    if (tool === "select-rect" || tool === "select-lasso") {
      const selOp = e.shiftKey ? "add" : e.altKey ? "sub" : "replace";
      drag.current = { tool, start: p, last: p, path: [p], selOp };
      if (tool === "select-rect") renderRectSelectionPreview(p, p);
      else renderLassoPreview([p]);
      return;
    }

    drag.current = { tool, start: p, last: p, path: [p] };
    if (tool === "pencil" || tool === "eraser") {
      renderStrokePreview([p], tool === "eraser");
    } else {
      renderShapePreview(shapePts(tool, p, p));
    }
  };

  const move = (e: React.PointerEvent) => {
    if (pan.current) {
      const pc = pan.current;
      setOff({ x: pc.px + e.clientX - pc.x, y: pc.py + e.clientY - pc.y });
      return;
    }
    const p = at(e);
    const inside = p[0] >= 0 && p[1] >= 0 && p[0] < sprite.width && p[1] < sprite.height;
    const h = useStore.getState().hover;
    if (!inside) h && set({ hover: null });
    else if (!h || h[0] !== p[0] || h[1] !== p[1]) set({ hover: p });

    const d = drag.current;
    if (!d) return;
    if (p[0] === d.last[0] && p[1] === d.last[1]) return;
    d.last = p;

    if (d.tool === "pencil" || d.tool === "eraser") {
      d.path.push(p);
      renderStrokePreview(d.path, d.tool === "eraser");
    } else if (d.tool === "move") {
      renderMovePreview(d, p);
    } else if (d.tool === "select-rect") {
      renderRectSelectionPreview(d.start, p);
    } else if (d.tool === "select-lasso") {
      d.path.push(p);
      renderLassoPreview(d.path);
    } else {
      renderShapePreview(shapePts(d.tool, d.start, p));
    }
  };

  const up = () => {
    if (pan.current) {
      pan.current = null;
      setPanning(false);
      return;
    }
    const d = drag.current;
    drag.current = null;
    const o = overlay.current;
    if (o) {
      const g = o.getContext("2d")!;
      g.clearRect(0, 0, o.width, o.height);
      drawOverlayGuides(g);
    }
    if (!d || !fid) return;

    if (d.tool === "select-rect") {
      const w = sprite.width;
      const h = sprite.height;
      const x0 = Math.max(0, Math.min(d.start[0], d.last[0]));
      const y0 = Math.max(0, Math.min(d.start[1], d.last[1]));
      const x1 = Math.min(w - 1, Math.max(d.start[0], d.last[0]));
      const y1 = Math.min(h - 1, Math.max(d.start[1], d.last[1]));
      // Single click outside or 1x1 without drag on replace clears selection if already selected
      if (d.start[0] === d.last[0] && d.start[1] === d.last[1] && d.selOp === "replace" && selection) {
        set({ selection: null });
        return;
      }
      if (x1 < x0 || y1 < y0) {
        if (d.selOp === "replace") set({ selection: null });
        return;
      }
      const mask = d.selOp === "replace" || !selection ? new Uint8Array(w * h) : new Uint8Array(selection.mask);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) mask[y * w + x] = d.selOp === "sub" ? 0 : 1;
      }
      set({ selection: makeSelectionFromMask(mask, w, h) });
      return;
    }

    if (d.tool === "select-lasso") {
      const w = sprite.width;
      const h = sprite.height;
      if (d.path.length < 3) {
        if (d.selOp === "replace") set({ selection: null });
        return;
      }
      const poly = polygonMask(d.path, w, h);
      const mask = d.selOp === "replace" || !selection ? new Uint8Array(w * h) : new Uint8Array(selection.mask);
      for (let i = 0; i < w * h; i++) {
        if (poly[i]) mask[i] = d.selOp === "sub" ? 0 : 1;
      }
      set({ selection: makeSelectionFromMask(mask, w, h) });
      return;
    }

    if (d.tool === "move" && d.moveData && layerId) {
      const dx = d.last[0] - d.start[0];
      const dy = d.last[1] - d.start[1];
      if (dx === 0 && dy === 0) return;
      const w = sprite.width;
      const h = sprite.height;
      const out = sprite.colorMode === "indexed" ? new Uint8Array(d.moveData.base) : new Uint32Array(d.moveData.base);
      for (const px of d.moveData.lifted) {
        const nx = px.x + dx;
        const ny = px.y + dy;
        if (nx >= 0 && ny >= 0 && nx < w && ny < h) out[ny * w + nx] = px.v;
      }
      session.dispatch({ t: "cel.patch", layerId, frameId: fid, region: { x: 0, y: 0, w, h }, data: encodePixels(out) });
      if (d.moveData.origMask) {
        const nextMask = new Uint8Array(w * h);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            if (!d.moveData.origMask[y * w + x]) continue;
            const nx = x + dx;
            const ny = y + dy;
            if (nx >= 0 && ny >= 0 && nx < w && ny < h) nextMask[ny * w + nx] = 1;
          }
        }
        set({ selection: makeSelectionFromMask(nextMask, w, h) });
      }
      return;
    }

    if (!layerId) return;

    if (d.tool === "pencil" || d.tool === "eraser") {
      const res = computeBrushStroke(sprite, layerId, fid, d.path, activeBrushEffective(), {
        color: numericColor(sprite, color),
        secondaryColor: numericColor(sprite, secondaryColor),
        erase: d.tool === "eraser",
        symmetry: { x: symX, y: symY },
        selectionMask: selection?.mask ?? null,
      });
      if (res.command) session.dispatch(res.command as Command);
      return;
    }

    const pts = shapePts(d.tool, d.start, d.last).filter(([x, y]) => x >= 0 && y >= 0 && x < sprite.width && y < sprite.height);
    if (pts.length) {
      const layer = sprite.layers.find((l) => l.id === layerId);
      const filtered =
        layer?.alphaLock
          ? (() => {
              const g = readRegion(sprite, resolveCel(sprite, celKey(layerId, fid)), spriteRegion(sprite));
              return pts.filter(([x, y]) => g[y * sprite.width + x] !== 0);
            })()
          : pts;
      const cmd = plotToPatch(sprite, layerId, fid, [{ points: filtered, value: numericColor(sprite, color) }]);
      if (cmd) session.dispatch(cmd);
    }
  };

  const wheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      set({ zoom: stepZoom(zoom, e.deltaY < 0 ? 1 : -1) });
    } else {
      setOff({ x: pos.x - e.deltaX, y: pos.y - e.deltaY });
    }
  };

  const cursorClass = handMode ? " hand" : tool === "move" ? " move" : "";

  return (
    <div
      className={`viewport${cursorClass}${panning ? " panning" : ""}`}
      ref={wrap}
      onWheel={wheel}
      onPointerLeave={() => set({ hover: null })}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onContextMenu={(e) => {
        e.preventDefault();
        // Quick right-click eyedropper on canvas!
        if (fid) runEyedropper(at(e as unknown as React.PointerEvent));
      }}
    >
      <canvas ref={canvas} />
      <canvas ref={overlay} className="overlay" />
    </div>
  );
}

/** Sync activeBrush.size with keyboard [ / ] shortcuts cleanly. */
export function nudgeActiveBrushSize(delta: number) {
  const bs = useBrushStore.getState();
  const active = bs.brushes.find((b) => b.id === bs.activeBrushId);
  if (active) {
    bs.updateBrush(active.id, { size: Math.max(1, Math.min(32, active.size + delta)) });
  }
  const st = useStore.getState();
  st.set({ brush: Math.max(1, Math.min(32, st.brush + delta)) });
}
