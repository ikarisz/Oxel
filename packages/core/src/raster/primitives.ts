import type { Region } from "../model/types";

export type Point = [number, number];

/** Bresenham line, inclusive of both ends. */
export function line(x0: number, y0: number, x1: number, y1: number): Point[] {
  if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1)) return [];
  x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
  const pts: Point[] = [];
  const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
  const dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    pts.push([x0, y0]);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
  return pts;
}

/**
 * Remove "L" corners from a stroke so diagonal steps are one pixel wide
 * (the classic pixel-perfect pencil). Input is an ordered, 8-connected path.
 */
export function pixelPerfect(path: Point[]): Point[] {
  const pts = dedupe(path);
  if (pts.length < 3) return pts;
  const out: Point[] = [pts[0]!];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1]!, b = pts[i]!, c = pts[i + 1]!;
    const corner = (a[0] === b[0] || a[1] === b[1]) && (b[0] === c[0] || b[1] === c[1]) &&
      a[0] !== c[0] && a[1] !== c[1];
    if (!corner) out.push(b);
  }
  out.push(pts[pts.length - 1]!);
  return out;
}

export function polyline(points: Point[], closed = false): Point[] {
  const out: Point[] = [];
  const n = points.length;
  for (let i = 0; i < n - 1 + (closed ? 1 : 0); i++) {
    const a = points[i]!, b = points[(i + 1) % n]!;
    const seg = line(a[0], a[1], b[0], b[1]);
    out.push(...(out.length ? seg.slice(1) : seg));
  }
  if (n === 1) out.push([Math.round(points[0]![0]), Math.round(points[0]![1])]);
  return out;
}

export function rect(r: Region, filled: boolean): Point[] {
  const pts: Point[] = [];
  for (let y = r.y; y < r.y + r.h; y++)
    for (let x = r.x; x < r.x + r.w; x++)
      if (filled || x === r.x || y === r.y || x === r.x + r.w - 1 || y === r.y + r.h - 1) pts.push([x, y]);
  return pts;
}

/** Ellipse inscribed in a region. Outline is the 4-connected border of the filled shape. */
export function ellipse(r: Region, filled: boolean): Point[] {
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  const rx = r.w / 2, ry = r.h / 2;
  const inside = (x: number, y: number) =>
    x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h &&
    ((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 <= 1.0001;
  const pts: Point[] = [];
  for (let y = r.y; y < r.y + r.h; y++)
    for (let x = r.x; x < r.x + r.w; x++) {
      if (!inside(x, y)) continue;
      if (filled || !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1)) pts.push([x, y]);
    }
  return pts;
}

/** Even-odd scanline fill sampled at pixel centers, plus the outline so edges are closed. */
export function polygon(points: Point[]): Point[] {
  if (points.length === 0) return [];
  const set = new Set<string>();
  const out: Point[] = [];
  const add = (x: number, y: number) => {
    const k = `${x},${y}`;
    if (!set.has(k)) { set.add(k); out.push([x, y]); }
  };
  const ys = points.map((p) => p[1]);
  const minY = Math.floor(Math.min(...ys)), maxY = Math.ceil(Math.max(...ys));
  for (let y = minY; y <= maxY; y++) {
    const cyy = y + 0.5;
    const xs: number[] = [];
    for (let i = 0; i < points.length; i++) {
      const [ax, ay] = points[i]!, [bx, by] = points[(i + 1) % points.length]!;
      if ((ay <= cyy && by > cyy) || (by <= cyy && ay > cyy)) xs.push(ax + ((cyy - ay) / (by - ay)) * (bx - ax));
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2)
      for (let x = Math.ceil(xs[i]! - 0.5); x <= Math.floor(xs[i + 1]! - 0.5); x++) add(x, y);
  }
  for (const [x, y] of polyline(points, true)) add(x, y);
  return out;
}

/** Bezier through control points (quadratic for 3, cubic for 4, De Casteljau for more), pixel-perfect. */
export function curve(ctrl: Point[]): Point[] {
  if (ctrl.length < 2) return ctrl.map(([x, y]) => [Math.round(x), Math.round(y)] as Point);
  let len = 0;
  for (let i = 1; i < ctrl.length; i++)
    len += Math.hypot(ctrl[i]![0] - ctrl[i - 1]![0], ctrl[i]![1] - ctrl[i - 1]![1]);
  const steps = Math.max(2, Math.ceil(len * 2));
  const samples: Point[] = [];
  for (let s = 0; s <= steps; s++) samples.push(deCasteljau(ctrl, s / steps));
  return pixelPerfect(polyline(samples.map(([x, y]) => [Math.round(x), Math.round(y)] as Point)));
}

/** Integer Pool-Adjacent-Violators (PAVA) isotonic regression preserving exact integer sum. */
function isotonicInt(arr: number[], dir: 1 | -1): number[] {
  const n = arr.length;
  if (n <= 1) return arr.slice();
  const vals = dir === 1 ? arr.slice() : arr.map((v) => -v);
  const blocks: { sum: number; count: number }[] = [];
  for (const v of vals) {
    blocks.push({ sum: v, count: 1 });
    while (blocks.length >= 2) {
      const b = blocks[blocks.length - 1]!;
      const a = blocks[blocks.length - 2]!;
      if (a.sum / a.count > b.sum / b.count) {
        blocks.pop();
        a.sum += b.sum;
        a.count += b.count;
      } else break;
    }
  }
  const out: number[] = [];
  for (const b of blocks) {
    const base = Math.floor(b.sum / b.count);
    const rem = Math.round(b.sum - base * b.count);
    for (let k = 0; k < b.count; k++) {
      const v = k < b.count - rem ? base : base + 1;
      out.push(dir === 1 ? v : -v);
    }
  }
  return out;
}

/**
 * PAVA monotonic-step pixel curve (H3): splits a Bezier at x/y extrema and inflections
 * and enforces monotonic step lengths via integer PAVA so stair-step jaggies are eliminated
 * while preserving exact start and end coordinates.
 */
export function cleanCurve(ctrl: Point[]): Point[] {
  if (ctrl.length === 0) return [];
  if (ctrl.length === 1) return [[Math.round(ctrl[0]![0]), Math.round(ctrl[0]![1])]];
  if (ctrl.length === 2) return line(ctrl[0]![0], ctrl[0]![1], ctrl[1]![0], ctrl[1]![1]);
  for (const [x, y] of ctrl) if (!Number.isFinite(x) || !Number.isFinite(y)) return [];

  const evalC = (t: number): Point => deCasteljau(ctrl, t);

  // Split at x/y extrema and inflections: inside such an arc the slope only ever turns one way.
  const samples = 256;
  const pts: Point[] = [];
  for (let k = 0; k <= samples; k++) pts.push(evalC(k / samples));
  const splits = [0];
  const prevSign = [0, 0, 0];
  let pdx = 0, pdy = 0;
  for (let k = 1; k <= samples; k++) {
    const dx = pts[k]![0] - pts[k - 1]![0], dy = pts[k]![1] - pts[k - 1]![1];
    [dx, dy, pdx * dy - pdy * dx].forEach((v, m) => {
      if (Math.abs(v) < 1e-9) return;
      const sg = Math.sign(v);
      if (prevSign[m] !== 0 && sg !== prevSign[m] && k - 1 - splits[splits.length - 1]! >= 4 && samples - k >= 4) splits.push(k - 1);
      prevSign[m] = sg;
    });
    pdx = dx; pdy = dy;
  }
  splits.push(samples);

  const out: Point[] = [];
  for (let s = 0; s < splits.length - 1; s++) {
    const arc = monotonicArc(evalC, splits[s]! / samples, splits[s + 1]! / samples);
    out.push(...(s === 0 ? arc : arc.slice(1)));
  }
  return pixelPerfect(out);
}

/**
 * Pixels of one arc with step lengths forced monotonic. Between two diagonal steps the path moves n px
 * horizontally (+n) or vertically (-n); on a convex arc that signed sequence only rises or only falls,
 * also across 45°, so isotonic regression removes every spike and dip without bending the shape.
 */
function monotonicArc(evalC: (t: number) => Point, tA: number, tB: number): Point[] {
  const N = 256;
  const dense: Point[] = [];
  for (let k = 0; k <= N; k++) dense.push(evalC(tA + ((tB - tA) * k) / N));
  const raw = pixelPerfect(polyline(dense.map(([x, y]) => [Math.round(x), Math.round(y)] as Point)));
  const first = raw[0]!, last = raw[raw.length - 1]!;
  if (raw.length < 4) return raw;

  const seq = [0];
  for (let i = 1; i < raw.length; i++) {
    const h = raw[i]![0] !== raw[i - 1]![0], v = raw[i]![1] !== raw[i - 1]![1];
    if (h && v) seq.push(0);
    else seq[seq.length - 1]! += h ? 1 : -1;
  }
  const flatness = (a: Point, b: Point) => Math.atan2(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
  const clean = isotonicInt(seq, flatness(dense[N - 8]!, dense[N]!) >= flatness(dense[0]!, dense[8]!) ? 1 : -1);

  // Pooling a horizontal with a vertical run turns both into diagonals: keep the end point exact.
  const adx = Math.abs(last[0] - first[0]);
  const diagonals = adx - clean.reduce((sum, n) => sum + Math.max(0, n), 0);
  const at = clean.findIndex((n, i) => n === 0 || (i > 0 && Math.sign(n) !== Math.sign(clean[i - 1]!)));
  for (let extra = diagonals - (clean.length - 1); extra > 0; extra--) clean.splice(at < 0 ? clean.length : at, 0, 0);
  if (diagonals !== clean.length - 1) return raw;

  const sx = Math.sign(last[0] - first[0]), sy = Math.sign(last[1] - first[1]);
  const out: Point[] = [[first[0], first[1]]];
  let [x, y] = first;
  clean.forEach((n, i) => {
    if (i > 0) out.push([(x += sx), (y += sy)]);
    for (let j = 0; j < Math.abs(n); j++) out.push(n > 0 ? [(x += sx), y] : [x, (y += sy)]);
  });
  if (x !== last[0] || y !== last[1]) return raw;
  // Shape first: when evening out the steps would visibly move the line (long, nearly straight arcs), keep it as drawn.
  const drift = Math.max(...out.map(([ox, oy]) => Math.min(...dense.map(([px, py]) => Math.hypot(px - ox, py - oy)))));
  return drift <= 1.25 ? out : raw;
}

function deCasteljau(pts: Point[], t: number): Point {
  let p = pts.map((q) => [...q] as Point);
  while (p.length > 1) {
    const next: Point[] = [];
    for (let i = 0; i < p.length - 1; i++)
      next.push([p[i]![0] + (p[i + 1]![0] - p[i]![0]) * t, p[i]![1] + (p[i + 1]![1] - p[i]![1]) * t]);
    p = next;
  }
  return p[0]!;
}

function dedupe(path: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of path) {
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
  return out;
}

/**
 * Flood fill over a w×h value grid starting at (x, y).
 * Returns a 0/1 mask of the filled area. contiguous=false selects every pixel with the same value.
 */
export function floodMask(
  values: ArrayLike<number>,
  w: number,
  h: number,
  x: number,
  y: number,
  contiguous = true,
): Uint8Array {
  const mask = new Uint8Array(w * h);
  if (x < 0 || y < 0 || x >= w || y >= h) return mask;
  const target = values[y * w + x]!;
  if (!contiguous) {
    for (let i = 0; i < w * h; i++) if (values[i] === target) mask[i] = 1;
    return mask;
  }
  const stack: number[] = [y * w + x];
  while (stack.length) {
    const i = stack.pop()!;
    if (mask[i] || values[i] !== target) continue;
    // Scanline: extend left/right, push rows above/below.
    const row = Math.floor(i / w);
    let l = i, r = i;
    while (l % w > 0 && !mask[l - 1] && values[l - 1] === target) l--;
    while (r % w < w - 1 && !mask[r + 1] && values[r + 1] === target) r++;
    for (let j = l; j <= r; j++) {
      mask[j] = 1;
      if (row > 0 && !mask[j - w] && values[j - w] === target) stack.push(j - w);
      if (row < h - 1 && !mask[j + w] && values[j + w] === target) stack.push(j + w);
    }
  }
  return mask;
}
