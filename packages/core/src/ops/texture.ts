import { noise2 } from "./lighting";
import type { Grid } from "./grid-ops";

/** Hand-pixeled surface materials for maps and props (top-down / 3/4 view, light from the top-left). */
export const MATERIALS = ["grass", "dirt", "sand", "water", "cobble", "rock", "bricks", "planks", "roof", "leaves"] as const;
export type SurfaceMaterial = (typeof MATERIALS)[number];

export interface TextureOpts {
  seed?: number;
  /** Feature size in pixels (stone, brick, plank, shingle, leaf clump). */
  scale?: number;
  /** 0..1 amount of small details (blades, pebbles, wave glints). */
  density?: number;
  /** World offset of the region, so neighbouring calls line up seamlessly. */
  ox?: number;
  oy?: number;
}

const DEFAULT_SCALE: Record<SurfaceMaterial, number> = { grass: 8, dirt: 8, sand: 8, water: 10, cobble: 7, rock: 12, bricks: 8, planks: 8, roof: 8, leaves: 4 };
const DEFAULT_DENSITY: Record<SurfaceMaterial, number> = { grass: 0.45, dirt: 0.2, sand: 0.15, water: 0.3, cobble: 0.15, rock: 0.2, bricks: 0.08, planks: 0.5, roof: 0.1, leaves: 0.5 };

function hash(a: number, b: number, seed: number): number {
  let n = (a * 374761393 + b * 668265263 + seed * 2246822519) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

/**
 * Texture a w×h area with a material. Returns ramp positions per pixel: 1 = darkest step … n = lightest
 * (never 0). Clusters, not noise: tufts, pebbles, stones with lit top-left edges, mortar lines, shingles.
 */
export function textureGrid(kind: SurfaceMaterial, w: number, h: number, n: number, opts: TextureOpts = {}): Uint8Array {
  const seed = opts.seed ?? 1, ox = opts.ox ?? 0, oy = opts.oy ?? 0;
  const S = Math.max(2, opts.scale ?? DEFAULT_SCALE[kind]);
  const D = Math.min(1, Math.max(0, opts.density ?? DEFAULT_DENSITY[kind]));
  const out = new Uint8Array(w * h);
  const mid = Math.ceil(n / 2);
  const cl = (v: number) => Math.max(1, Math.min(n, Math.round(v)));
  const put = (x: number, y: number, v: number) => { if (x >= 0 && y >= 0 && x < w && y < h) out[y * w + x] = cl(v); };
  const get = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? out[y * w + x]! : 0);
  const fbm = (X: number, Y: number, s: number) => 0.65 * noise2(X / s, Y / s, seed) + 0.35 * noise2(X / (s / 2.3), Y / (s / 2.3), seed + 17);
  // Tone step for a noise value with dithered borders: inside a thin band around a threshold, a checkerboard
  // mixes the two tones, so patches fade into each other instead of ending in a hard contour.
  const soft = (t: number, th: number, X: number, Y: number) => {
    const b = 0.03;
    if (t < th - b) return 1;
    if (t > th + b) return 0;
    return (X + Y) % 2 === 0 ? 1 : 0;
  };
  // Base tone with large soft patches: darker hollows, lighter sunny spots.
  const patches = (lo: number, hi: number) => {
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const X = x + ox, Y = y + oy, t = fbm(X, Y, S * 2.5);
        out[y * w + x] = cl(mid - soft(t, lo, X, Y) + (1 - soft(t, hi, X, Y)));
      }
  };
  // Calls f for each feature cell (size cw×ch, world-aligned) that wins the density roll; (x,y) in local coords.
  const cells = (cw: number, ch: number, p: number, f: (x: number, y: number, r: number) => void) => {
    const c0 = Math.floor((ox - cw) / cw), c1 = Math.floor((ox + w + cw) / cw), r0 = Math.floor((oy - ch) / ch), r1 = Math.floor((oy + h + ch) / ch);
    for (let r = r0; r <= r1; r++)
      for (let c = c0; c <= c1; c++) {
        if (hash(c, r, seed + 3) >= p) continue;
        const x = c * cw + Math.floor(hash(c, r, seed + 5) * cw) - ox, y = r * ch + Math.floor(hash(c, r, seed + 7) * ch) - oy;
        f(x, y, hash(c, r, seed + 11));
      }
  };

  switch (kind) {
    case "grass": {
      patches(0.33, 0.73);
      cells(3, 3, D, (x, y, r) => {
        const b = get(x, y) || mid;
        put(x + 1, y + 1, b - 1); // shadow at the root
        put(x, y, b + 1);
        if (r < 0.45) put(x, y - 1, b + 1); // taller blade
        if (r > 0.8) { put(x - 1, y, b + 1); put(x - 1, y + 1, b - 1); } // forked tuft
      });
      break;
    }
    case "dirt": {
      patches(0.4, 0.75);
      cells(4, 4, D, (x, y, r) => {
        const b = get(x, y) || mid;
        if (r < 0.6) { put(x, y, b + 1); put(x + 1, y, b + 1); put(x, y + 1, b - 1); put(x + 1, y + 1, b - 1); } // pebble
        else { put(x, y, b - 1); put(x + 1, y, b - 1); } // crack
      });
      break;
    }
    case "sand": {
      patches(0.3, 0.7);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const X = x + ox, Y = y + oy;
          const wave = Math.sin(((Y + noise2(X / 9, Y / 9, seed) * 5 + X * 0.15) / S) * Math.PI * 2);
          if (wave > 0.93) out[y * w + x] = cl(out[y * w + x]! - 1);
          else if (wave < -0.97) out[y * w + x] = cl(out[y * w + x]! + 1);
        }
      cells(5, 5, D, (x, y) => put(x, y, (get(x, y) || mid) + 1));
      break;
    }
    case "water": {
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const t = fbm(x + ox, y + oy, S * 2);
          out[y * w + x] = cl(mid - soft(t, 0.38, x + ox, y + oy) - soft(t, 0.22, x + ox, y + oy));
        }
      cells(7, 4, D, (x, y, r) => {
        const b = get(x, y) || mid, len = 2 + Math.floor(r * 3);
        for (let k = 0; k < len; k++) put(x + k, y, b + 1);
        put(x + Math.floor(len / 2), y, b + 2);
        put(x + 1, y + 1, b - 1);
      });
      break;
    }
    case "cobble":
    case "rock": {
      // Jittered-grid Voronoi stones: mortar where two cells meet, lit top-left rim, shaded bottom-right rim.
      const cs = S, gap = kind === "rock" ? 0.7 : 1.2;
      const pt = (c: number, r: number): [number, number] => [(c + 0.15 + 0.7 * hash(c, r, seed + 21)) * cs, (r + 0.15 + 0.7 * hash(c, r, seed + 23)) * cs];
      const W2 = w + 2, H2 = h + 2;
      const border = new Uint8Array(W2 * H2), cellOf = new Float64Array(W2 * H2);
      for (let y = 0; y < H2; y++)
        for (let x = 0; x < W2; x++) {
          const X = x - 1 + ox + 0.5, Y = y - 1 + oy + 0.5, c0 = Math.floor(X / cs), r0 = Math.floor(Y / cs);
          let d1 = 1e9, d2 = 1e9, id = 0;
          for (let r = r0 - 1; r <= r0 + 1; r++)
            for (let c = c0 - 1; c <= c0 + 1; c++) {
              const [px, py] = pt(c, r), d = Math.hypot(px - X, py - Y);
              if (d < d1) { d2 = d1; d1 = d; id = hash(c, r, seed + 29); } else if (d < d2) d2 = d;
            }
          border[y * W2 + x] = d2 - d1 < gap ? 1 : 0;
          cellOf[y * W2 + x] = id;
        }
      const B = (x: number, y: number) => border[(y + 1) * W2 + x + 1]!;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          if (B(x, y)) { out[y * w + x] = 1; continue; }
          const id = cellOf[(y + 1) * W2 + x + 1]!;
          let v = mid + (id < 0.3 ? -1 : 0) + (id > 0.85 ? 1 : 0);
          if (B(x - 1, y) || B(x, y - 1)) v += 1;
          else if (B(x + 1, y) || B(x, y + 1)) v -= 1;
          if (kind === "rock" && fbm(x + ox, y + oy, 5) < 0.3) v -= 1;
          out[y * w + x] = cl(v);
        }
      cells(6, 6, D, (x, y) => { if (get(x, y) > 1 && get(x + 1, y + 1) > 1) { put(x, y, get(x, y) - 1); put(x + 1, y + 1, get(x + 1, y + 1) - 1); } }); // chips
      break;
    }
    case "bricks": {
      const bh = Math.max(3, Math.round(S / 2)), bw = S * 2;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const X = x + ox, Y = y + oy, row = Math.floor(Y / bh), u = (((X + (row % 2 ? bw / 2 : 0)) % bw) + bw) % bw, v = ((Y % bh) + bh) % bh;
          if (v === bh - 1 || u === bw - 1) { out[y * w + x] = 1; continue; }
          const id = hash(Math.floor((X + (row % 2 ? bw / 2 : 0)) / bw), row, seed + 31);
          let t = mid + (id < 0.25 ? -1 : 0) + (id > 0.9 ? 1 : 0);
          if (v === 0 || u === 0) t += 1;
          else if (v === bh - 2 || u === bw - 2) t -= 1;
          out[y * w + x] = cl(t);
        }
      cells(5, 4, D, (x, y) => { if (get(x, y) > 1) put(x, y, get(x, y) - 1); });
      break;
    }
    case "planks": {
      const ph = Math.max(3, Math.round(S * 0.6));
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const X = x + ox, Y = y + oy, row = Math.floor(Y / ph), v = ((Y % ph) + ph) % ph;
          const len = 12 + Math.floor(hash(row, 0, seed + 41) * 14), shift = Math.floor(hash(row, 1, seed + 41) * len);
          const u = (((X + shift) % len) + len) % len;
          if (v === ph - 1 || u === len - 1) { out[y * w + x] = 1; continue; }
          let t = mid + (hash(Math.floor((X + shift) / len), row, seed + 43) < 0.3 ? -1 : 0);
          if (v === 0) t += 1;
          if (noise2(X / 7, Y * 1.7, seed + 47) > 1 - D * 0.5) t -= 1; // grain
          if ((u === 1 || u === len - 3) && v === 1) t = 1; // nails
          out[y * w + x] = cl(t);
        }
      break;
    }
    case "roof": {
      const tw = S, th = Math.max(3, Math.round(S * 0.6));
      const halfTw = Math.floor(tw / 2);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const X = x + ox, Y = y + oy, row = Math.floor(Y / th), sx = X + (row % 2 ? halfTw : 0), u = ((sx % tw) + tw) % tw, v = ((Y % th) + th) % th;
          const id = hash(Math.floor(sx / tw), row, seed + 51);
          let t = mid + (id < 0.25 ? -1 : 0) + (id > 0.9 ? 1 : 0);
          if (v === th - 1 || (v === th - 2 && (u === 0 || u === tw - 1))) t = 1;
          else if (u === tw - 1) t = Math.min(t, 2);
          else if (v === 0) t += 1;
          out[y * w + x] = cl(t);
        }
      cells(6, 5, D, (x, y) => { if (get(x, y) > 1) put(x, y, get(x, y) - 1); });
      break;
    }
    case "leaves": {
      // Overlapping round clumps, back to front: deep shadow between, lit top-left, dark bottom-right rim.
      out.fill(cl(2));
      const R = S, sp = Math.max(2, Math.round(R * 1.25));
      const blobs: [number, number, number][] = [];
      const c0 = Math.floor((ox - 2 * R) / sp), c1 = Math.floor((ox + w + 2 * R) / sp), r0 = Math.floor((oy - 2 * R) / sp), r1 = Math.floor((oy + h + 2 * R) / sp);
      for (let r = r0; r <= r1; r++)
        for (let c = c0; c <= c1; c++)
          blobs.push([c * sp + (hash(c, r, seed + 61) - 0.5) * sp - ox, r * sp + (hash(c, r, seed + 63) - 0.5) * sp - oy, R * (0.8 + 0.4 * hash(c, r, seed + 65))]);
      blobs.sort((a, b) => a[1] - b[1]);
      for (const [bx, by, br] of blobs)
        for (let y = Math.floor(by - br - 1); y <= by + br + 1; y++)
          for (let x = Math.floor(bx - br - 1); x <= bx + br + 1; x++) {
            if (x < 0 || y < 0 || x >= w || y >= h) continue;
            const dx = x + 0.5 - bx, dy = y + 0.5 - by, d = Math.hypot(dx, dy);
            if (d > br + (noise2((x + ox) / 2, (y + oy) / 2, seed + 67) - 0.5) * 1.4) continue;
            const lit = -(dx + dy) / (Math.SQRT2 * br);
            let t = mid + (lit > 0.3 ? 1 : 0) + (lit > 0.62 && n >= 5 ? 1 : 0) - (lit < -0.45 ? 1 : 0);
            if (d > br - 1.2 && dx + dy > br * 0.4) t = 2;
            out[y * w + x] = cl(t);
          }
      cells(4, 4, D * 0.6, (x, y) => { const b = get(x, y); if (b >= mid) put(x, y, b + 1); });
      break;
    }
  }
  return out;
}

/**
 * Organic edges for flat shapes (paths, ponds, bushes): bites clumps out of the border (the layer below shows
 * through) and lets the shape creep a little into empty neighbours. inShape(v) says which colors form the shape.
 */
export function roughenGrid(g: Uint8Array, w: number, h: number, inShape: (v: number) => boolean, amount?: number, seed?: number, grow?: boolean): Uint8Array;
export function roughenGrid(g: ArrayLike<number>, w: number, h: number, inShape: (v: number) => boolean, amount?: number, seed?: number, grow?: boolean): Grid;
export function roughenGrid(g: ArrayLike<number>, w: number, h: number, inShape: (v: number) => boolean, amount = 2, seed = 1, grow = true): Grid {
  const out: Grid = g instanceof Uint8Array ? new Uint8Array(g) : Uint32Array.from(g);
  const depth = Math.max(0, Math.min(1000, Math.floor(amount)));
  if (depth === 0) return out;
  const INF = 65535;
  const dIn = new Uint16Array(w * h).fill(INF), dOut = new Uint16Array(w * h).fill(INF);
  const q: number[] = [];
  for (let p = 0; p < w * h; p++) if (!inShape(g[p]!)) { dIn[p] = 0; q.push(p); }
  const bfs = (d: Uint16Array, queue: number[], ok: (p: number) => boolean) => {
    for (let k = 0; k < queue.length; k++) {
      const p = queue[k]!, x = p % w, y = (p / w) | 0;
      if (d[p]! >= depth) continue;
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as const) {
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const n = ny * w + nx;
        if (d[n] === INF && ok(n)) { d[n] = d[p]! + 1; queue.push(n); }
      }
    }
  };
  bfs(dIn, q, (n) => inShape(g[n]!));
  const q2: number[] = [];
  for (let p = 0; p < w * h; p++) if (inShape(g[p]!)) { dOut[p] = 0; q2.push(p); }
  bfs(dOut, q2, (n) => g[n] === 0);
  for (let p = 0; p < w * h; p++) {
    const x = p % w, y = (p / w) | 0;
    const d = dIn[p]!;
    if (d >= 1 && d <= depth && noise2(x / 2.2, y / 2.2, seed) < ((depth - d + 1) / (depth + 1)) * 0.9) out[p] = 0;
    const e = dOut[p]!;
    if (grow && e >= 1 && e <= depth && noise2(x / 2.2, y / 2.2, seed + 101) > 1 - ((depth - e + 1) / (depth + 1)) * 0.75) {
      // copy the colour of the nearest shape pixel
      let best = 0, bd = 1e9;
      for (let dy = -depth; dy <= depth; dy++)
        for (let dx = -depth; dx <= depth; dx++) {
          const X = x + dx, Y = y + dy;
          if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
          const v = g[Y * w + X]!, dd = dx * dx + dy * dy;
          if (inShape(v) && dd < bd) { bd = dd; best = v; }
        }
      if (best) out[p] = best;
    }
  }
  return out;
}
