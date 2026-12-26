import type { Image } from "../render/composite";
import type { Region } from "../model/types";
import type { Point } from "../raster/primitives";

/**
 * Analysis helpers used by the AI's `analyze` tool (docs/AI-TOOLS.md §3.1).
 * They work on value grids (palette indices or packed colors, 0 = empty) or rendered images.
 */

export interface ColorCount {
  value: number;
  count: number;
}

export function colorStats(values: ArrayLike<number>): ColorCount[] {
  const counts = new Map<number, number>();
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (v !== 0) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);
}

/**
 * Orphan pixels: non-empty pixels whose 8 neighbors all hold a different value.
 * Usually noise left by downscaling or careless shading.
 */
export function findOrphans(values: ArrayLike<number>, w: number, h: number, limit = 50): [number, number][] {
  const out: [number, number][] = [];
  for (let y = 0; y < h && out.length < limit; y++)
    for (let x = 0; x < w && out.length < limit; x++) {
      const v = values[y * w + x]!;
      if (v === 0) continue;
      let alone = true;
      for (let dy = -1; dy <= 1 && alone; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx, ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < w && ny < h && values[ny * w + nx] === v) { alone = false; break; }
        }
      if (alone) out.push([x, y]);
    }
  return out;
}

export interface Silhouette {
  bbox: Region | null;
  area: number;
  /** Fraction of the bbox that is filled (low = spindly / noisy shape). */
  fill: number;
  /** Number of separate 8-connected islands. */
  islands: number;
}

export function silhouette(img: Image, alphaThreshold = 1): Silhouette {
  const { width: w, height: h, data } = img;
  const solid = new Uint8Array(w * h);
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1, area = 0;
  for (let i = 0; i < w * h; i++) {
    if (data[i * 4 + 3]! < alphaThreshold) continue;
    solid[i] = 1;
    area++;
    const x = i % w, y = Math.floor(i / w);
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  if (!area) return { bbox: null, area: 0, fill: 0, islands: 0 };
  const seen = new Uint8Array(w * h);
  let islands = 0;
  for (let i = 0; i < w * h; i++) {
    if (!solid[i] || seen[i]) continue;
    islands++;
    const stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const j = stack.pop()!;
      const x = j % w, y = Math.floor(j / w);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const k = ny * w + nx;
          if (solid[k] && !seen[k]) { seen[k] = 1; stack.push(k); }
        }
    }
  }
  const bbox = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  return { bbox, area, fill: area / (bbox.w * bbox.h), islands };
}

export interface ImageDiff {
  changed: number;
  bbox: Region | null;
}

export function diffImages(a: Image, b: Image): ImageDiff {
  if (a.width !== b.width || a.height !== b.height) throw new Error("images differ in size");
  let changed = 0, x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let i = 0; i < a.width * a.height; i++) {
    const o = i * 4;
    if (a.data[o] === b.data[o] && a.data[o + 1] === b.data[o + 1] && a.data[o + 2] === b.data[o + 2] && a.data[o + 3] === b.data[o + 3]) continue;
    changed++;
    const x = i % a.width, y = Math.floor(i / a.width);
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return { changed, bbox: changed ? { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } : null };
}

export interface JaggyInfo {
  at: Point;
  reason: string;
  runs: [number, number, number];
}

interface RunSeg {
  axis: "h" | "v";
  len: number;
  startIdx: number;
  endIdx: number;
}

function segmentRuns(pts: Point[]): RunSeg[] {
  if (pts.length < 2) return [];
  const raw: { axis: "h" | "v" | "d"; start: number; end: number; len: number }[] = [];
  let i = 0;
  while (i < pts.length) {
    let j = i;
    while (j + 1 < pts.length && pts[j + 1]![1] === pts[i]![1] && Math.abs(pts[j + 1]![0] - pts[j]![0]) === 1) j++;
    if (j > i) { raw.push({ axis: "h", start: i, end: j, len: j - i + 1 }); i = j + 1; continue; }
    while (j + 1 < pts.length && pts[j + 1]![0] === pts[i]![0] && Math.abs(pts[j + 1]![1] - pts[j]![1]) === 1) j++;
    if (j > i) { raw.push({ axis: "v", start: i, end: j, len: j - i + 1 }); i = j + 1; continue; }
    raw.push({ axis: "d", start: i, end: i, len: 1 });
    i++;
  }
  return raw.map((r, k) => {
    if (r.axis !== "d") return { axis: r.axis, len: r.len, startIdx: r.start, endIdx: r.end };
    const prev = raw[k - 1]?.axis;
    const next = raw[k + 1]?.axis;
    const axis = prev && prev !== "d" ? prev : next && next !== "d" ? next : "h";
    return { axis, len: 1, startIdx: r.start, endIdx: r.end };
  });
}

/**
 * Octant-aware stair-step jaggy detector on an ordered 8-connected pixel path (H3).
 * Flags non-monotonic spikes (`1-2-1` without direction reversal) and dips (`3-1-2`, `2-1-3`).
 */
export function detectJaggies(path: Point[]): JaggyInfo[] {
  const segs = segmentRuns(path);
  const out: JaggyInfo[] = [];
  for (let i = 1; i < segs.length - 1; i++) {
    const a = segs[i - 1]!, b = segs[i]!, c = segs[i + 1]!;
    if (b.len >= 2 && a.len === 1 && c.len === 1) {
      const pBefore = path[Math.max(0, a.startIdx - 1)]!;
      const pAfter = path[Math.min(path.length - 1, c.endIdx + 1)]!;
      const pMidA = path[b.startIdx]!, pMidB = path[b.endIdx]!;
      const dyIn = Math.sign(pMidA[1] - pBefore[1]), dyOut = Math.sign(pAfter[1] - pMidB[1]);
      const dxIn = Math.sign(pMidA[0] - pBefore[0]), dxOut = Math.sign(pAfter[0] - pMidB[0]);
      if (dyIn === dyOut && dxIn === dxOut) {
        out.push({ at: path[b.startIdx]!, reason: `spike ${a.len}-${b.len}-${c.len}`, runs: [a.len, b.len, c.len] });
      }
    } else if (a.axis === b.axis && b.axis === c.axis && b.len < a.len && b.len < c.len) {
      const pBefore = path[a.startIdx]!;
      const pAfter = path[c.endIdx]!;
      const pMid = path[b.startIdx]!;
      const dxIn = Math.sign(pMid[0] - pBefore[0]), dxOut = Math.sign(pAfter[0] - pMid[0]);
      const dyIn = Math.sign(pMid[1] - pBefore[1]), dyOut = Math.sign(pAfter[1] - pMid[1]);
      if ((dxIn === 0 || dxOut === 0 || dxIn === dxOut) && (dyIn === 0 || dyOut === 0 || dyIn === dyOut)) {
        out.push({ at: path[b.startIdx]!, reason: `dip ${a.len}-${b.len}-${c.len}`, runs: [a.len, b.len, c.len] });
      }
    }
  }
  return out;
}

const MOORE: Point[] = [[-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1]];

/**
 * Trace outer silhouette contours of a value grid via Moore-neighbor tracing and report stair-step jaggies.
 */
export function detectGridJaggies(grid: ArrayLike<number>, w: number, h: number, limit = 50): JaggyInfo[] {
  const solid = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && grid[y * w + x]! !== 0;
  const visited = new Uint8Array(w * h);
  const out: JaggyInfo[] = [];
  const seenAt = new Set<string>();

  for (let y = 0; y < h && out.length < limit; y++) {
    for (let x = 0; x < w && out.length < limit; x++) {
      if (!solid(x, y) || visited[y * w + x]) continue;
      // Only start on outer left boundary pixels (empty pixel to the left).
      if (solid(x - 1, y)) continue;
      const contour: Point[] = [];
      let cx = x, cy = y;
      let backDir = 0; // entered from (-1, 0)
      const maxSteps = w * h * 2 + 16;
      for (let step = 0; step < maxSteps; step++) {
        visited[cy * w + cx] = 1;
        contour.push([cx, cy]);
        let found = false;
        for (let k = 1; k <= 8; k++) {
          const dir = (backDir + k) % 8;
          const [dx, dy] = MOORE[dir]!;
          const nx = cx + dx, ny = cy + dy;
          if (solid(nx, ny)) {
            cx = nx; cy = ny;
            backDir = (dir + 4) % 8;
            found = true;
            break;
          }
        }
        if (!found || (cx === x && cy === y && contour.length > 2)) break;
      }
      if (contour.length >= 6) {
        for (const j of detectJaggies(contour)) {
          const key = `${j.at[0]},${j.at[1]}`;
          if (!seenAt.has(key)) {
            seenAt.add(key);
            out.push(j);
            if (out.length >= limit) break;
          }
        }
      }
    }
  }
  return out;
}
