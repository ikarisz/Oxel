import { celKey, composite, ellipse, line, readRegion, rect, resolveCel, spriteRegion, unpack, type Point, type Sprite } from "@oxel/core";
import { useEffect, useRef } from "react";
import { RemoteSession } from "./session";
import { useStore } from "./store";

const CHECK_A = "#2a2833", CHECK_B = "#34313f";

export function imageToCanvas(img: { width: number; height: number; data: Uint8ClampedArray }) {
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return c;
}

export function cssColor(s: Sprite, v: number | string): string {
  if (typeof v === "string") return v;
  const c = s.colorMode === "indexed" ? s.palette.colors[v] ?? 0 : v;
  const [r, g, b, a] = unpack(c);
  return `rgba(${r},${g},${b},${a / 255})`;
}

/** Expand a stroke by the brush size (square brush centered on each point). */
function brushPoints(pts: Point[], size: number): Point[] {
  if (size <= 1) return pts;
  const out = new Map<string, Point>();
  const o = Math.floor((size - 1) / 2);
  for (const [x, y] of pts)
    for (let dy = 0; dy < size; dy++)
      for (let dx = 0; dx < size; dx++) out.set(`${x + dx - o},${y + dy - o}`, [x + dx - o, y + dy - o]);
  return [...out.values()];
}

export function CanvasView() {
  const { session, rev, zoom, onion, grid, frame, tool, color, brush, filled, layerId, peers } = useStore();
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ start: Point; pts: Point[]; last: Point } | null>(null);
  const sprite = session?.doc.sprite ?? null;

  // Render the composite.
  useEffect(() => {
    const c = canvas.current;
    if (!c || !sprite) return;
    const f = sprite.frames[frame];
    if (!f) return;
    const W = sprite.width * zoom, H = sprite.height * zoom;
    c.width = W;
    c.height = H;
    const g = c.getContext("2d")!;
    const cs = Math.max(4, zoom * Math.max(1, Math.round(4 / Math.max(1, zoom / 2))));
    for (let y = 0; y < H; y += cs) for (let x = 0; x < W; x += cs) {
      g.fillStyle = ((x / cs + y / cs) & 1) ? CHECK_A : CHECK_B;
      g.fillRect(x, y, cs, cs);
    }
    const img = composite(sprite, f.id, onion ? { onion: { prev: 1, next: 1, opacity: 0.3 } } : {});
    g.imageSmoothingEnabled = false;
    g.drawImage(imageToCanvas(img), 0, 0, W, H);
    if (grid && zoom >= 6) {
      g.strokeStyle = "rgba(255,255,255,0.08)";
      g.lineWidth = 1;
      g.beginPath();
      for (let x = 0; x <= sprite.width; x++) { g.moveTo(x * zoom + 0.5, 0); g.lineTo(x * zoom + 0.5, H); }
      for (let y = 0; y <= sprite.height; y++) { g.moveTo(0, y * zoom + 0.5); g.lineTo(W, y * zoom + 0.5); }
      g.stroke();
      g.strokeStyle = "rgba(255,255,255,0.18)";
      g.beginPath();
      for (let x = 0; x <= sprite.width; x += 8) { g.moveTo(x * zoom + 0.5, 0); g.lineTo(x * zoom + 0.5, H); }
      for (let y = 0; y <= sprite.height; y += 8) { g.moveTo(0, y * zoom + 0.5); g.lineTo(W, y * zoom + 0.5); }
      g.stroke();
    }
    const o = overlay.current!;
    o.width = W;
    o.height = H;
  }, [sprite, rev, zoom, onion, grid, frame]);

  // Peer / agent cursors.
  useEffect(() => {
    const o = overlay.current;
    if (!o || !sprite || drag.current) return;
    const g = o.getContext("2d")!;
    g.clearRect(0, 0, o.width, o.height);
    for (const p of peers) {
      if (!p.cursor) continue;
      const [x, y] = p.cursor;
      g.strokeStyle = p.isAgent ? "#ff9d3d" : "#5ec8ff";
      g.lineWidth = 2;
      g.strokeRect(x * zoom - 2, y * zoom - 2, zoom + 4, zoom + 4);
      g.fillStyle = g.strokeStyle;
      g.font = "12px system-ui";
      g.fillText(p.isAgent ? "Claude" : p.label.slice(0, 12), x * zoom + zoom + 6, y * zoom + 4);
    }
  }, [peers, sprite, zoom, rev]);

  if (!session || !sprite) return null;

  const at = (e: React.PointerEvent): Point => {
    const r = canvas.current!.getBoundingClientRect();
    return [Math.floor(((e.clientX - r.left) / r.width) * sprite.width), Math.floor(((e.clientY - r.top) / r.height) * sprite.height)];
  };
  const value = tool === "eraser" ? 0 : color;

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
    g.fillStyle = value === 0 ? "rgba(255,80,80,0.6)" : cssColor(sprite, value);
    for (const [x, y] of pts) g.fillRect(x * zoom, y * zoom, zoom, zoom);
  };

  const fid = sprite.frames[frame]?.id;
  const down = (e: React.PointerEvent) => {
    if (e.button !== 0 || !fid) return;
    const p = at(e);
    if (tool === "fill") return void session.tool("fill", { layer: layerId, frame: fid, at: p, color: value, preview: false });
    if (tool === "picker") {
      const l = sprite.layers.find((x) => x.id === layerId);
      if (!l) return;
      const g = readRegion(sprite, resolveCel(sprite, celKey(l.id, fid)), spriteRegion(sprite));
      const v = g[p[1] * sprite.width + p[0]] ?? 0;
      if (v) useStore.getState().set({ color: sprite.colorMode === "indexed" ? v : `#${(v >>> 8).toString(16).padStart(6, "0")}`, tool: "pencil" });
      return;
    }
    (e.target as Element).setPointerCapture(e.pointerId);
    drag.current = { start: p, pts: brushPoints([p], brush), last: p };
    preview(tool === "pencil" || tool === "eraser" ? drag.current.pts : shapePts(p, p));
  };
  const move = (e: React.PointerEvent) => {
    const p = at(e);
    if (session instanceof RemoteSession && !drag.current) session.presence(p);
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
    const d = drag.current;
    drag.current = null;
    overlay.current?.getContext("2d")!.clearRect(0, 0, overlay.current.width, overlay.current.height);
    if (!d || !fid) return;
    const pts = tool === "pencil" || tool === "eraser" ? d.pts : shapePts(d.start, d.last);
    const inside = pts.filter(([x, y]) => x >= 0 && y >= 0 && x < sprite.width && y < sprite.height);
    if (inside.length) void session.tool("draw", { layer: layerId, frame: fid, ops: [{ op: "px", at: inside, color: value }], preview: false });
  };

  return (
    <div className="canvas-wrap" onWheel={(e) => { if (!e.ctrlKey && !e.altKey) return; e.preventDefault(); }}>
      <div className="canvas-stack" style={{ width: sprite.width * zoom, height: sprite.height * zoom }}>
        <canvas ref={canvas} />
        <canvas ref={overlay} className="overlay" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
      </div>
    </div>
  );
}
