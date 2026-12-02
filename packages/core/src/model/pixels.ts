import { LIMITS, celKey, type Cel, type CelKey, type ColorMode, type Region, type Sprite, type TileArray } from "./types";

const T = LIMITS.tileSize;

export type PixelArray = Uint8Array | Uint32Array;

export const allocPixels = (mode: ColorMode, n: number): PixelArray =>
  mode === "indexed" ? new Uint8Array(n) : new Uint32Array(n);

const tilesX = (width: number) => Math.ceil(width / T);

/** Follow linkedTo to the cel that actually owns pixels. */
export function resolveCel(sprite: Sprite, key: CelKey): Cel | undefined {
  let cel = sprite.cels.get(key);
  for (let i = 0; cel?.linkedTo && i < 8; i++) cel = sprite.cels.get(cel.linkedTo);
  return cel;
}

export function getOrCreateCel(sprite: Sprite, layerId: string, frameId: string): Cel {
  const key = celKey(layerId, frameId);
  const existing = resolveCel(sprite, key);
  if (existing) return existing;
  const cel: Cel = { layerId, frameId, tiles: new Map() };
  sprite.cels.set(key, cel);
  return cel;
}

export function getPixel(sprite: Sprite, cel: Cel | undefined, x: number, y: number): number {
  if (!cel || x < 0 || y < 0 || x >= sprite.width || y >= sprite.height) return 0;
  const tile = cel.tiles.get(Math.floor(y / T) * tilesX(sprite.width) + Math.floor(x / T));
  return tile ? tile[(y % T) * T + (x % T)]! : 0;
}

export function intersect(a: Region, b: Region): Region | null {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

export const spriteRegion = (s: Sprite): Region => ({ x: 0, y: 0, w: s.width, h: s.height });

/** Read a region (row-major). Pixels outside the sprite read as 0. */
export function readRegion(sprite: Sprite, cel: Cel | undefined, r: Region): PixelArray {
  const out = allocPixels(sprite.colorMode, r.w * r.h);
  if (!cel) return out;
  const tx = tilesX(sprite.width);
  for (let y = 0; y < r.h; y++) {
    const sy = r.y + y;
    if (sy < 0 || sy >= sprite.height) continue;
    for (let x = 0; x < r.w; x++) {
      const sx = r.x + x;
      if (sx < 0 || sx >= sprite.width) continue;
      const tile = cel.tiles.get(Math.floor(sy / T) * tx + Math.floor(sx / T));
      if (tile) out[y * r.w + x] = tile[(sy % T) * T + (sx % T)]!;
    }
  }
  return out;
}

/**
 * Write a region. `mask[i] === 0` skips that pixel. Pixels outside the sprite are ignored.
 * Tiles that become fully empty are dropped.
 */
export function writeRegion(
  sprite: Sprite,
  cel: Cel,
  r: Region,
  data: ArrayLike<number>,
  mask?: ArrayLike<number>,
): void {
  const tx = tilesX(sprite.width);
  const touched = new Set<number>();
  for (let y = 0; y < r.h; y++) {
    const sy = r.y + y;
    if (sy < 0 || sy >= sprite.height) continue;
    for (let x = 0; x < r.w; x++) {
      const sx = r.x + x;
      if (sx < 0 || sx >= sprite.width) continue;
      const i = y * r.w + x;
      if (mask && !mask[i]) continue;
      const v = data[i]!;
      const key = Math.floor(sy / T) * tx + Math.floor(sx / T);
      let tile = cel.tiles.get(key);
      if (!tile) {
        if (v === 0) continue;
        tile = allocPixels(sprite.colorMode, T * T) as TileArray;
        cel.tiles.set(key, tile);
      }
      tile[(sy % T) * T + (sx % T)] = v;
      if (v === 0) touched.add(key);
    }
  }
  for (const key of touched) {
    const tile = cel.tiles.get(key);
    if (tile && tile.every((v) => v === 0)) cel.tiles.delete(key);
  }
}

/** Bounding box of non-empty pixels, or null when empty. */
export function celBounds(sprite: Sprite, cel: Cel | undefined): Region | null {
  if (!cel || cel.tiles.size === 0) return null;
  const tx = tilesX(sprite.width);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [key, tile] of cel.tiles) {
    const ox = (key % tx) * T;
    const oy = Math.floor(key / tx) * T;
    for (let i = 0; i < tile.length; i++) {
      if (tile[i] === 0) continue;
      const x = ox + (i % T);
      const y = oy + Math.floor(i / T);
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
  }
  return x0 === Infinity ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
