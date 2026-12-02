import { celKey, composite, ellipse, line, readRegion, rect, resolveCel, spriteRegion, unpack, type Point, type Sprite } from "@oxel/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "./store";

const CHECK_A = "#1d1d20", CHECK_B = "#252528";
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

/** Square brush centered on each point. */
function brushPoints(pts: Point[], size: number): Point[] {
  if (size <= 1) return pts;
  const out = new Map<string, Point>();
  const o = Math.floor((size - 1) / 2);
  for (const [x, y] of pts)
    for (let dy = 0; dy < size; dy++)
      for (let dx = 0; dx < size; dx++) out.set(`${x + dx - o},${y + dy - o}`, [x + dx - o, y + dy - o]);
  return [...out.values()];
}

/**
 * The canvas: composite from @oxel/core (same renderer as the agent and exports), drawn
 * at integer zoom with pan. Strokes preview on an overlay and commit as one `draw` call.
 */
export function CanvasView() {
  const { session, rev, zoom, onion, grid, frame, tool, color, brush, filled, layerId, agentCursor, set } = useStore();
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ start: Point; pts: Point[]; last: Point } | null>(null);
  const pan = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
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
  // Center when the document or zoom changes (keeps the user's pan otherwise).
  useEffect(() => setOff(null), [session, zoom]);
  useEffect(() => {
    const d = (e: KeyboardEvent) => e.code === "Space" && !(e.target as HTMLElement).closest("input, textarea") && (e.preventDefault(), setSpace(e.type === "keydown"));
    addEventListener("keydown", d);
    addEventListener("keyup", d);
    return () => {
      removeEventListener("keydown", d);
      removeEventListener("keyup", d);
    };
  }, []);

  const W = (sprite?.width ?? 0) * zoom, H = (sprite?.height ?? 0) * zoom;
  const pos = off ?? { x: Math.round((size.w - W) / 2), y: Math.round((size.h - H) / 2) };

  useEffect(() => {
    const c = canvas.current;
    if (!c || !sprite) return;
    const f = sprite.frames[frame];
    if (!f) return;
    const dpr = 1; // pixel art: integer CSS pixels are already crisp
    c.width = W * dpr;
    c.height = H * dpr;
    const g = c.getContext("2d")!;
    const cs = Math.max(4, zoom * Math.max(1, Math.round(8 / zoom)));
    for (let y = 0; y < H; y += cs) for (let x = 0; x < W; x += cs) {
      g.fillStyle = (x / cs + y / cs) & 1 ? CHECK_A : CHECK_B;
      g.fillRect(x, y, cs, cs);
    }
    const img = composite(sprite, f.id, onion ? { onion: { prev: 1, next: 1, opacity: 0.3 } } : {});
    g.imageSmoothingEnabled = false;
    g.drawImage(imageToCanvas(img), 0, 0, W, H);
    if (grid && zoom >= 6) {
      g.strokeStyle = "rgba(255,255,255,0.06)";
      g.lineWidth = 1;
      g.beginPath();
      for (let x = 1; x < sprite.width; x++) { g.moveTo(x * zoom + 0.5, 0); g.lineTo(x * zoom + 0.5, H); }
      for (let y = 1; y < sprite.height; y++) { g.moveTo(0, y * zoom + 0.5); g.lineTo(W, y * zoom + 0.5); }
      g.stroke();
      g.strokeStyle = "rgba(255,255,255,0.14)";
      g.beginPath();
      for (let x = 8; x < sprite.width; x += 8) { g.moveTo(x * zoom + 0.5, 0); g.lineTo(x * zoom + 0.5, H); }
      for (let y = 8; y < sprite.height; y += 8) { g.moveTo(0, y * zoom + 0.5); g.lineTo(W, y * zoom + 0.5); }
      g.stroke();
    }
    const o = overlay.current!;
    o.width = W;
    o.height = H;
  }, [sprite, rev, zoom, onion, grid, frame, W, H]);

  // Agent cursor: an ember frame around the pixel it is working on, with its coordinates.
  useEffect(() => {
    const o = overlay.current;
    if (!o || !sprite || drag.current) return;
    const g = o.getContext("2d")!;
    g.clearRect(0, 0, o.width, o.height);
    if (!agentCursor) return;
    const [x, y] = agentCursor;
    g.strokeStyle = EMBER;
    g.lineWidth = 2;
    g.strokeRect(x * zoom - 1, y * zoom - 1, zoom + 2, zoom + 2);
    const label = `Claude  ${x},${y}`;
    g.font = "500 11px 'Geist Mono Variable', monospace";
    const tw = g.measureText(label).width + 12;
    const lx = Math.min(o.width - tw, x * zoom + zoom + 6), ly = Math.max(0, y * zoom - 22);
    g.fillStyle = EMBER;
    g.beginPath();
    g.roundRect(lx, ly, tw, 18, 4);
    g.fill();
    g.fillStyle = "#1a0d07";
    g.fillText(label, lx + 6, ly + 13);
  }, [agentCursor, sprite, zoom, rev]);

  if (!session || !sprite) return <div className="viewport" ref={wrap} />;

  const at = (e: React.PointerEvent): Point => {
    const r = canvas.current!.getBoundingClientRect();
    return [Math.floor(((e.clientX - r.left) / r.width) * sprite.width), Math.floor(((e.clientY - r.top) / r.height) * sprite.height)];
  };
  const value = tool === "eraser" ? 0 : color;
  const handMode = tool === "hand" || space;

  const shapePts = (a: Point, b: Point): Point[] => {
    const reg = { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]) + 1, h: Math.abs(a[1] - b[1]) + 1 };
    if (tool === "line") return brushPoints(line(a[0], a[1], b[0], b[1]), brush);
    if (tool === "rect") return rect(reg, filled);
    if (tool === "ellipse") return ellipse(reg, filled);
    return [];
  };
  const preview = (pts: Point[]) => {
    const o = overlay.current!;
    const g = o.getContext("2d")!;
    g.clearRect(0, 0, o.width, o.height);
    g.fillStyle = value === 0 ? "rgba(229,72,77,0.55)" : cssColor(sprite, value);
    for (const [x, y] of pts) g.fillRect(x * zoom, y * zoom, zoom, zoom);
  };

  const fid = sprite.frames[frame]?.id;
  const down = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture(e.pointerId);
    if (handMode || e.button === 1) {
      pan.current = { x: e.clientX, y: e.clientY, px: pos.x, py: pos.y };
      setPanning(true);
      return;
    }
    if (e.button !== 0 || !fid) return;
    const p = at(e);
    if (tool === "fill") return void session.tool("fill", { layer: layerId, frame: fid, at: p, color: value, preview: false });
    if (tool === "picker") {
      const l = sprite.layers.find((x) => x.id === layerId);
      if (!l) return;
      const g = readRegion(sprite, resolveCel(sprite, celKey(l.id, fid)), spriteRegion(sprite));
      const v = g[p[1] * sprite.width + p[0]] ?? 0;
      if (v) set({ color: sprite.colorMode === "indexed" ? v : `#${(v >>> 8).toString(16).padStart(6, "0")}`, tool: "pencil" });
      return;
    }
    drag.current = { start: p, pts: brushPoints([p], brush), last: p };
    preview(tool === "pencil" || tool === "eraser" ? drag.current.pts : shapePts(p, p));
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
    if (tool === "pencil" || tool === "eraser") {
      d.pts.push(...brushPoints(line(d.last[0], d.last[1], p[0], p[1]), brush));
      d.last = p;
      preview(d.pts);
    } else {
      d.last = p;
      preview(shapePts(d.start, p));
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
    overlay.current?.getContext("2d")!.clearRect(0, 0, overlay.current.width, overlay.current.height);
    if (!d || !fid) return;
    const pts = tool === "pencil" || tool === "eraser" ? d.pts : shapePts(d.start, d.last);
    const inside = pts.filter(([x, y]) => x >= 0 && y >= 0 && x < sprite.width && y < sprite.height);
    if (inside.length) void session.tool("draw", { layer: layerId, frame: fid, ops: [{ op: "px", at: inside, color: value }], preview: false });
  };
  const wheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      const next = Math.max(1, Math.min(64, e.deltaY < 0 ? zoom + Math.max(1, Math.round(zoom * 0.15)) : zoom - Math.max(1, Math.round(zoom * 0.15))));
      set({ zoom: next });
    } else setOff({ x: pos.x - e.deltaX, y: pos.y - e.deltaY });
  };

  return (
    <div className={`viewport${handMode ? " hand" : ""}${panning ? " panning" : ""}`} ref={wrap} onWheel={wheel} onPointerLeave={() => set({ hover: null })} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <canvas ref={canvas} style={{ left: pos.x, top: pos.y, width: W, height: H, boxShadow: "0 0 0 1px rgb(237 237 237 / 0.08)" }} />
      <canvas ref={overlay} className="overlay" style={{ left: pos.x, top: pos.y, width: W, height: H }} />
    </div>
  );
}
