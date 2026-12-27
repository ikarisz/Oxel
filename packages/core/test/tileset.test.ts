import { describe, expect, it } from "vitest";
import {
  BLOB47_VALID_MASKS,
  blob47TileIndex,
  computeBlob47Mask,
  exportGodotTileSet,
  exportLdtkJson,
  exportTiledTmj,
  renderNineSlice,
  resolveAutotile47Grid,
} from "../src/index";
import { addLayer, makeDoc, plot } from "./helpers";

describe("Tileset & Autotile 47", () => {
  it("contains exactly 47 canonical corner-gated blob bitmasks", () => {
    expect(BLOB47_VALID_MASKS).toHaveLength(47);
    expect(blob47TileIndex(0)).toBe(0); // isolated tile
    expect(blob47TileIndex(255)).toBe(46); // completely surrounded tile
  });

  it("computes corner-gated neighbor bitmasks and resolves a map grid", () => {
    const occ = new Uint8Array([
      1, 1, 0,
      1, 1, 0,
      0, 0, 0,
    ]);
    // (0,0) has E(4), S(16), SE(8) => 28
    expect(computeBlob47Mask(occ, 3, 3, 0, 0)).toBe(28);
    // (2,2) is empty => -1
    expect(computeBlob47Mask(occ, 3, 3, 2, 2)).toBe(-1);

    const grid = resolveAutotile47Grid(occ, 3, 3);
    expect(grid[0]).toBeGreaterThan(0);
    expect(grid[8]).toBe(-1);
  });

  it("exports valid Tiled .tmj, Godot TileSet .tres, and LDtk .ldtk", () => {
    const doc = makeDoc(64, 64, "indexed");
    const lyr = addLayer(doc, "tiles");
    plot(doc, lyr.id, [[0, 0], [16, 0]], 1);

    const occ = new Uint8Array([1, 1, 0, 0]);
    const map = resolveAutotile47Grid(occ, 2, 2);
    const col = new Uint8Array([1, 0, 0, 0]);

    const tmj = JSON.parse(exportTiledTmj(doc.sprite!, 16, map, 2, 2, "tiles.png", col));
    expect(tmj.type).toBe("map");
    expect(tmj.layers).toHaveLength(2);
    expect(tmj.layers[1].name).toBe("Collisions");
    expect(tmj.tilesets[0].tilecount).toBe(16);

    const tres = exportGodotTileSet(doc.sprite!, 16, "res://tiles.png", new Set([map[0]!]));
    expect(tres).toContain('[gd_resource type="TileSet"');
    expect(tres).toContain("physics_layer_0/collision_layer = 1");

    const ldtk = JSON.parse(exportLdtkJson(doc.sprite!, 16, map, 2, 2, "tiles.png"));
    expect(ldtk.levels[0].layerInstances[0].gridTiles).toHaveLength(2);
  });
});

describe("9-Slice UI", () => {
  it("stretches center while preserving crisp 1px corners", () => {
    const doc = makeDoc(12, 12, "indexed");
    const lyr = addLayer(doc, "ui");
    // Draw distinct corner pixel (0,0) = 8, center (6,6) = 3
    plot(doc, lyr.id, [[0, 0], [11, 0], [0, 11], [11, 11]], 8);
    plot(doc, lyr.id, [[6, 6]], 3);

    const img = renderNineSlice(
      doc.sprite!,
      { x: 0, y: 0, w: 12, h: 12 },
      { l: 2, r: 2, t: 2, b: 2 },
      40,
      24,
    );
    expect(img.width).toBe(40);
    expect(img.height).toBe(24);
    // Top-left & bottom-right corners remain non-transparent (color index 8)
    expect(img.data[3]).toBe(255);
    expect(img.data[(23 * 40 + 39) * 4 + 3]).toBe(255);
  });
});
