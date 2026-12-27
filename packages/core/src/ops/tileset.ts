import type { Region, Sprite } from "../model/types";
import { composite, type Image } from "../render/composite";

/**
 * Standard 47-tile Blob Autotile bitmasking.
 * Neighbor bits: N=1, NE=2, E=4, SE=8, S=16, SW=32, W=64, NW=128.
 * Corners (NE, SE, SW, NW) are only active when both adjacent cardinals are present.
 */
export function computeBlob47Mask(
  grid: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
): number {
  const has = (nx: number, ny: number) =>
    nx >= 0 && ny >= 0 && nx < width && ny < height && grid[ny * width + nx]! > 0;

  if (!has(x, y)) return -1;
  const n = has(x, y - 1);
  const e = has(x + 1, y);
  const s = has(x, y + 1);
  const w = has(x - 1, y);
  const ne = n && e && has(x + 1, y - 1);
  const se = s && e && has(x + 1, y + 1);
  const sw = s && w && has(x - 1, y + 1);
  const nw = n && w && has(x - 1, y - 1);

  return (n ? 1 : 0) | (ne ? 2 : 0) | (e ? 4 : 0) | (se ? 8 : 0) | (s ? 16 : 0) | (sw ? 32 : 0) | (w ? 64 : 0) | (nw ? 128 : 0);
}

/**
 * Canonical ordered list of the 47 valid masked bitmask values in a 47-tile blob tileset.
 * Index 0..46 maps directly to the tile ID in a 47-tile sheet.
 */
export const BLOB47_VALID_MASKS: readonly number[] = (() => {
  const set = new Set<number>();
  for (let mask = 0; mask < 256; mask++) {
    const n = (mask & 1) !== 0;
    const e = (mask & 4) !== 0;
    const s = (mask & 16) !== 0;
    const w = (mask & 64) !== 0;
    let clean = mask & (1 | 4 | 16 | 64);
    if (n && e && (mask & 2)) clean |= 2;
    if (s && e && (mask & 8)) clean |= 8;
    if (s && w && (mask & 32)) clean |= 32;
    if (n && w && (mask & 128)) clean |= 128;
    set.add(clean);
  }
  return [...set].sort((a, b) => a - b);
})();

const MASK_TO_BLOB47 = new Map<number, number>(BLOB47_VALID_MASKS.map((m, i) => [m, i]));

/** Convert an 8-neighbor bitmask (with corner gating) into a 0..46 tile index. */
export function blob47TileIndex(mask: number): number {
  if (mask < 0) return -1;
  return MASK_TO_BLOB47.get(mask) ?? 0;
}

/** Compute 0..46 tile indices for an entire painted occupancy grid. */
export function resolveAutotile47Grid(occupancy: Uint8Array, width: number, height: number): Int16Array {
  const out = new Int16Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const m = computeBlob47Mask(occupancy, width, height, x, y);
      out[y * width + x] = blob47TileIndex(m);
    }
  }
  return out;
}

/** Export Tiled `.tmj` (JSON map v1.10) with embedded tileset and optional collision layer. */
export function exportTiledTmj(
  sprite: Sprite,
  tileSize: number,
  mapGrid: Int16Array,
  mapW: number,
  mapH: number,
  imageName: string,
  collisions?: Uint8Array,
): string {
  const cols = Math.max(1, Math.floor(sprite.width / tileSize));
  const rows = Math.max(1, Math.floor(sprite.height / tileSize));
  const tileCount = cols * rows;
  const tiledData = Array.from(mapGrid, (v) => (v < 0 ? 0 : (v % tileCount) + 1));

  const layers: Record<string, unknown>[] = [
    {
      id: 1,
      name: "Ground",
      type: "tilelayer",
      visible: true,
      opacity: 1,
      x: 0,
      y: 0,
      width: mapW,
      height: mapH,
      data: tiledData,
    },
  ];

  if (collisions && collisions.some((c) => c > 0)) {
    const objects: Record<string, unknown>[] = [];
    let oid = 1;
    for (let y = 0; y < mapH; y++) {
      for (let x = 0; x < mapW; x++) {
        if (collisions[y * mapW + x]) {
          objects.push({
            id: oid++,
            name: "",
            type: "solid",
            x: x * tileSize,
            y: y * tileSize,
            width: tileSize,
            height: tileSize,
            rotation: 0,
            visible: true,
          });
        }
      }
    }
    layers.push({
      id: 2,
      name: "Collisions",
      type: "objectgroup",
      visible: true,
      opacity: 1,
      x: 0,
      y: 0,
      draworder: "topdown",
      objects,
    });
  }

  return JSON.stringify(
    {
      compressionlevel: -1,
      height: mapH,
      width: mapW,
      infinite: false,
      orientation: "orthogonal",
      renderorder: "right-down",
      tiledversion: "1.10.2",
      tileheight: tileSize,
      tilewidth: tileSize,
      type: "map",
      version: "1.10",
      nextlayerid: layers.length + 1,
      nextobjectid: 1,
      layers,
      tilesets: [
        {
          firstgid: 1,
          name: "oxel_tileset",
          image: imageName,
          imagewidth: sprite.width,
          imageheight: sprite.height,
          tilewidth: tileSize,
          tileheight: tileSize,
          tilecount: tileCount,
          columns: cols,
          margin: 0,
          spacing: 0,
        },
      ],
    },
    null,
    2,
  );
}

/** Export Godot 4 `TileSet` `.tres` resource referencing the exported PNG sheet. */
export function exportGodotTileSet(
  sprite: Sprite,
  tileSize: number,
  textureResPath: string,
  solidTiles: Set<number> = new Set(),
): string {
  const cols = Math.max(1, Math.floor(sprite.width / tileSize));
  const rows = Math.max(1, Math.floor(sprite.height / tileSize));
  const half = tileSize / 2;

  const tileLines: string[] = [];
  for (let ty = 0; ty < rows; ty++) {
    for (let tx = 0; tx < cols; tx++) {
      const idx = ty * cols + tx;
      if (solidTiles.has(idx)) {
        tileLines.push(
          `${tx}:${ty}/0 = 0`,
          `${tx}:${ty}/0/physics_layer_0/polygon_0/points = PackedVector2Array(-${half}, -${half}, ${half}, -${half}, ${half}, ${half}, -${half}, ${half})`,
        );
      } else {
        tileLines.push(`${tx}:${ty}/0 = 0`);
      }
    }
  }

  return [
    `[gd_resource type="TileSet" load_steps=3 format=3]`,
    ``,
    `[ext_resource type="Texture2D" path="${textureResPath}" id="1_tex"]`,
    ``,
    `[sub_resource type="TileSetAtlasSource" id="TileSetAtlasSource_1"]`,
    `texture = ExtResource("1_tex")`,
    `texture_region_size = Vector2i(${tileSize}, ${tileSize})`,
    ...tileLines,
    ``,
    `[resource]`,
    `tile_size = Vector2i(${tileSize}, ${tileSize})`,
    `physics_layer_0/collision_layer = 1`,
    `sources/0 = SubResource("TileSetAtlasSource_1")`,
    ``,
  ].join("\n");
}

/** Export LDtk (`.ldtk` JSON) with a single level & AutoLayer/IntGrid tilemap. */
export function exportLdtkJson(
  sprite: Sprite,
  tileSize: number,
  mapGrid: Int16Array,
  mapW: number,
  mapH: number,
  imageName: string,
): string {
  const cols = Math.max(1, Math.floor(sprite.width / tileSize));
  const rows = Math.max(1, Math.floor(sprite.height / tileSize));
  const tileCount = cols * rows;

  const gridTiles: Array<{ px: [number, number]; src: [number, number]; f: number; t: number; d: number[] }> = [];
  for (let y = 0; y < mapH; y++) {
    for (let x = 0; x < mapW; x++) {
      const raw = mapGrid[y * mapW + x]!;
      if (raw < 0) continue;
      const t = raw % tileCount;
      const tx = t % cols;
      const ty = Math.floor(t / cols);
      gridTiles.push({
        px: [x * tileSize, y * tileSize],
        src: [tx * tileSize, ty * tileSize],
        f: 0,
        t,
        d: [y * mapW + x],
      });
    }
  }

  return JSON.stringify(
    {
      jsonVersion: "1.5.3",
      defaultGridSize: tileSize,
      defs: {
        tilesets: [
          {
            identifier: "OxelTileset",
            uid: 1,
            relPath: imageName,
            pxWid: sprite.width,
            pxHei: sprite.height,
            tileGridSize: tileSize,
            spacing: 0,
            padding: 0,
          },
        ],
      },
      levels: [
        {
          identifier: "Level_0",
          uid: 100,
          pxWid: mapW * tileSize,
          pxHei: mapH * tileSize,
          layerInstances: [
            {
              __identifier: "Tiles",
              __type: "Tiles",
              __cWid: mapW,
              __cHei: mapH,
              __gridSize: tileSize,
              __tilesetDefUid: 1,
              __tilesetRelPath: imageName,
              gridTiles,
            },
          ],
        },
      ],
    },
    null,
    2,
  );
}

export interface NineSliceBorder {
  l: number;
  r: number;
  t: number;
  b: number;
}

/**
 * Render a 9-slice stretched RGBA image from a sprite frame and source rect + borders.
 * Corners remain pixel-crisp; edges & center tile or stretch cleanly to `targetW x targetH`.
 */
export function renderNineSlice(
  sprite: Sprite,
  bounds: Region,
  border: NineSliceBorder,
  targetW: number,
  targetH: number,
  frameId?: string,
  tileMiddle = false,
): Image {
  const fid = frameId ?? sprite.frames[0]?.id;
  if (!fid) throw new Error("Sprite has no frames");
  const src = composite(sprite, fid);
  const tw = Math.max(1, Math.round(targetW));
  const th = Math.max(1, Math.round(targetH));
  const out = new Uint8ClampedArray(tw * th * 4);

  const sx0 = Math.max(0, Math.min(src.width - 1, bounds.x));
  const sy0 = Math.max(0, Math.min(src.height - 1, bounds.y));
  const sw = Math.max(1, Math.min(src.width - sx0, bounds.w));
  const sh = Math.max(1, Math.min(src.height - sy0, bounds.h));

  const l = Math.max(0, Math.min(sw - 1, border.l));
  const r = Math.max(0, Math.min(sw - 1 - l, border.r));
  const t = Math.max(0, Math.min(sh - 1, border.t));
  const b = Math.max(0, Math.min(sh - 1 - t, border.b));
  const midSrcW = Math.max(1, sw - l - r);
  const midSrcH = Math.max(1, sh - t - b);

  const mapCoord = (dst: number, dstTotal: number, startPad: number, endPad: number, midSrc: number, srcTotal: number): number => {
    if (dst < startPad) return Math.min(srcTotal - 1, dst);
    if (dst >= dstTotal - endPad) return Math.max(0, srcTotal - (dstTotal - dst));
    const midDst = Math.max(1, dstTotal - startPad - endPad);
    const local = dst - startPad;
    if (tileMiddle) return startPad + (local % midSrc);
    return startPad + Math.min(midSrc - 1, Math.floor((local * midSrc) / midDst));
  };

  for (let dy = 0; dy < th; dy++) {
    const sy = sy0 + mapCoord(dy, th, t, b, midSrcH, sh);
    for (let dx = 0; dx < tw; dx++) {
      const sx = sx0 + mapCoord(dx, tw, l, r, midSrcW, sw);
      const si = (sy * src.width + sx) * 4;
      const di = (dy * tw + dx) * 4;
      out[di] = src.data[si]!;
      out[di + 1] = src.data[si + 1]!;
      out[di + 2] = src.data[si + 2]!;
      out[di + 3] = src.data[si + 3]!;
    }
  }

  return { width: tw, height: th, data: out };
}
