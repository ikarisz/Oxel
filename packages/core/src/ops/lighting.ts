import { rgba } from "../model/color";
import type { Image } from "../render/composite";
import type { Grid } from "./grid-ops";

/**
 * Height from a silhouette: distance to the nearest transparent pixel (chamfer 3-4),
 * scaled to 0..255 and softened so shapes read as rounded.
 */
export function heightFromSilhouette(solid: ArrayLike<number>, w: number, h: number): Uint8Array {
  const INF = 1e9;
  const d = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) d[i] = solid[i] ? INF : 0;
  const pass = (xs: number[], ys: number[], k: [number, number, number][]) => {
    for (const y of ys)
      for (const x of xs) {
        const i = y * w + x;
        if (!d[i]) continue;
        for (const [dx, dy, c] of k) {
          const nx = x + dx, ny = y + dy;
          const nd = nx < 0 || ny < 0 || nx >= w || ny >= h ? c : d[ny * w + nx]! + c;
          if (nd < d[i]!) d[i] = nd;
        }
      }
  };
  const xs = [...Array(w).keys()], ys = [...Array(h).keys()];
  pass(xs, ys, [[-1, 0, 3], [0, -1, 3], [-1, -1, 4], [1, -1, 4]]);
  pass([...xs].reverse(), [...ys].reverse(), [[1, 0, 3], [0, 1, 3], [1, 1, 4], [-1, 1, 4]]);
  let max = 0;
  for (const v of d) if (v < INF && v > max) max = v;
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (solid[i]) out[i] = Math.round(255 * Math.sqrt(Math.min(1, d[i]! / (max || 1))));
  return out;
}

/** Tangent-space normal map (RGBA packed) from a height grid. Transparent where solid=0. */
export function normalMap(height: ArrayLike<number>, solid: ArrayLike<number>, w: number, h: number, strength = 2): Uint32Array {
  const out = new Uint32Array(w * h);
  const H = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h || !solid[y * w + x] ? 0 : height[y * w + x]! / 255);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!solid[y * w + x]) continue;
      const dx = (H(x + 1, y) - H(x - 1, y)) * strength;
      const dy = (H(x, y + 1) - H(x, y - 1)) * strength;
      const len = Math.hypot(dx, dy, 1);
      const nx = -dx / len, ny = -dy / len, nz = 1 / len;
      // OpenGL convention (Y up): green = up.
      out[y * w + x] = rgba(Math.round((nx * 0.5 + 0.5) * 255), Math.round((-ny * 0.5 + 0.5) * 255), Math.round((nz * 0.5 + 0.5) * 255));
    }
  return out;
}

export interface PointLight {
  /** Position in sprite pixels; z = height above the sprite plane in pixels. */
  pos: [number, number, number];
  color: [number, number, number];
  radius: number;
}

/** Preview dynamic lighting: diffuse color × (ambient + Σ N·L attenuation). */
export function lightImage(diffuse: Image, normals: Uint32Array, lights: PointLight[], ambient = 0.25): Image {
  const { width: w, height: h } = diffuse;
  const data = new Uint8ClampedArray(diffuse.data.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x, o = i * 4;
      const a = diffuse.data[o + 3]!;
      if (!a) continue;
      const n = normals[i]!;
      let nx = ((n >>> 24) & 255) / 127.5 - 1, ny = -(((n >>> 16) & 255) / 127.5 - 1), nz = ((n >>> 8) & 255) / 127.5 - 1;
      if (!n) { nx = 0; ny = 0; nz = 1; }
      let lr = ambient, lg = ambient, lb = ambient;
      for (const L of lights) {
        if (L.radius <= 0) continue;
        const dx = L.pos[0] - (x + 0.5), dy = L.pos[1] - (y + 0.5), dz = L.pos[2];
        const dist = Math.hypot(dx, dy, dz);
        const ndl = dist === 0 ? Math.max(0, nz) : Math.max(0, (nx * dx + ny * dy + nz * dz) / dist);
        const att = Math.max(0, 1 - dist / L.radius);
        lr += (L.color[0] / 255) * ndl * att;
        lg += (L.color[1] / 255) * ndl * att;
        lb += (L.color[2] / 255) * ndl * att;
      }
      data[o] = diffuse.data[o]! * lr;
      data[o + 1] = diffuse.data[o + 1]! * lg;
      data[o + 2] = diffuse.data[o + 2]! * lb;
      data[o + 3] = a;
    }
  return { width: w, height: h, data };
}

/** Deterministic value noise in [0,1). */
export function noise2(x: number, y: number, seed: number): number {
  const h = (ix: number, iy: number) => {
    let n = (ix * 374761393 + iy * 668265263 + seed * 2246822519) | 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = h(x0, y0), b = h(x0 + 1, y0), c = h(x0, y0 + 1), d = h(x0 + 1, y0 + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

export type FxKind = "burst" | "slash" | "smoke" | "spark" | "glow" | "magic-circle" | "bolt";

/**
 * Procedural FX frame: returns ramp positions (0 = empty, 1..n = ramp index+1, n = brightest)
 * for frame `f` of `frames`, size w×h. Tools map positions onto a palette ramp.
 */
export function fxFrame(kind: FxKind, w: number, h: number, f: number, frames: number, rampLen: number, seed = 1): Uint8Array {
  const out = new Uint8Array(w * h);
  const t = frames <= 1 ? 1 : f / (frames - 1); // 0..1
  const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2;
  const put = (x: number, y: number, level: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h || level <= 0) return;
    const v = Math.min(rampLen, Math.max(1, Math.round(level * rampLen)));
    const i = Math.floor(y) * w + Math.floor(x);
    if (v > out[i]!) out[i] = v;
  };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy, r = Math.hypot(dx, dy) / R, ang = Math.atan2(dy, dx);
      const n = noise2(x / 3, y / 3, seed + f * 7);
      switch (kind) {
        case "burst": {
          // Expanding ring that fades; core bright early.
          const front = 0.15 + t * 0.85, width = 0.18 + 0.2 * (1 - t);
          const e = 1 - Math.abs(r - front) / width;
          const core = t < 0.4 ? (1 - r / (0.5 - t)) * (1 - t * 2) : 0;
          put(x, y, Math.max(e * (1 - t * 0.7) + (n - 0.5) * 0.4, core));
          break;
        }
        case "glow": {
          const pulse = 0.6 + 0.4 * Math.sin(t * Math.PI * 2);
          put(x, y, (1 - r / pulse) * 1.1 - n * 0.15);
          break;
        }
        case "smoke": {
          const rise = t * 0.6;
          const ry = Math.hypot(dx / R, (dy / R + rise) * 1.2) / (0.4 + t * 0.6);
          put(x, y, (1 - ry) * (1 - t * 0.6) + (n - 0.5) * 0.6 - 0.1);
          break;
        }
        case "magic-circle": {
          const ring = 1 - Math.abs(r - 0.8) / 0.08;
          const inner = 1 - Math.abs(r - 0.55) / 0.05;
          const spokes = Math.abs(Math.sin(ang * 3 + t * Math.PI)) > 0.96 && r < 0.8 ? 0.7 : 0;
          put(x, y, Math.max(ring, inner, spokes) * (0.5 + 0.5 * Math.min(1, t * 3)));
          break;
        }
        default:
          break;
      }
    }
  if (kind === "slash") {
    // Crescent arc sweeping across; thickness peaks mid-animation (smear).
    const sweep = -2.4 + t * 3.2, span = 0.6 + Math.sin(t * Math.PI) * 1.6;
    for (let a = sweep - span; a <= sweep; a += 0.01) {
      const k = (a - (sweep - span)) / span; // 0 tail → 1 head
      const thick = Math.max(1, R * 0.28 * Math.sin(k * Math.PI) * (1 - t * 0.5));
      for (let d = 0; d < thick; d++) put(cx + Math.cos(a) * (R * 0.85 - d), cy + Math.sin(a) * (R * 0.85 - d), (0.4 + 0.6 * k) * (1 - d / (thick + 1)) * (1 - t * 0.4));
    }
  }
  if (kind === "bolt") {
    // Lightning left → right: jagged polyline (new path every frame = flicker), bright 1px core,
    // dimmer 1px glow above/below, short forks. Strikes fast, holds, fades.
    let s = seed * 9973 + f * 131;
    const rand = () => ((s = Math.imul(s ^ (s >>> 15), 2654435761) + 1) >>> 0) / 4294967296;
    const reach = Math.min(1, (t + 0.25) / 0.45);
    const life = t < 0.75 ? 1 : Math.max(0, (1 - t) / 0.25 + 0.2);
    const line = (x0: number, y0: number, x1: number, y1: number, lv: number, glow: boolean) => {
      const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
      for (let k = 0; k <= n; k++) {
        const x = Math.round(x0 + ((x1 - x0) * k) / n), y = Math.round(y0 + ((y1 - y0) * k) / n);
        if (glow) { put(x, y - 1, lv * 0.5); put(x, y + 1, lv * 0.5); }
        put(x, y, lv);
      }
    };
    const amp = Math.max(2, h * 0.38);
    let x = 0, y = Math.round(cy);
    const end = Math.round((w - 1) * reach);
    while (x < end) {
      const nx = Math.min(end, x + 3 + Math.floor(rand() * 5));
      const ny = Math.round(cy + (rand() * 2 - 1) * amp);
      line(x, y, nx, ny, life, true);
      if (rand() < 0.3) {
        const fx = nx + 3 + Math.floor(rand() * 4), fy = ny + Math.round((rand() < 0.5 ? -1 : 1) * (2 + rand() * amp * 0.6));
        line(nx, ny, fx, fy, life * 0.6, false);
      }
      x = nx; y = ny;
    }
  }
  if (kind === "spark") {
    let s = seed;
    const rand = () => ((s = Math.imul(s ^ (s >>> 15), 2654435761) + 1) >>> 0) / 4294967296;
    for (let p = 0; p < 10; p++) {
      const a = rand() * Math.PI * 2, speed = 0.4 + rand() * 0.6;
      const d = t * speed * R, len = Math.max(1, (1 - t) * 3);
      for (let k = 0; k < len; k++) put(cx + Math.cos(a) * (d - k), cy + Math.sin(a) * (d - k), (1 - t) * (1 - k / (len + 1)) + 0.2);
    }
  }
  return out;
}

export type { Grid };
