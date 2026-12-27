import { describe, expect, it } from "vitest";
import {
  applyCommand,
  formatAtlasGodotTres,
  formatAtlasPhaserJson,
  formatAtlasUnityJson,
  packSpriteAtlas,
} from "../src/index";
import { addLayer, makeDoc, plot } from "./helpers";

describe("Multi-Sprite Atlas Packer", () => {
  it("packs multiple sprites, trims margins, deduplicates identical frames, extrudes borders, and exports Phaser/Godot/Unity", () => {
    // Sprite 1: 3-frame hero where frame 0 and frame 2 are bit-identical
    const heroDoc = makeDoc(32, 32, "indexed");
    const heroLyr = addLayer(heroDoc, "hero");
    applyCommand(heroDoc, { t: "frame.add", frame: { id: "f1", durationMs: 100 }, index: 1 });
    applyCommand(heroDoc, { t: "frame.add", frame: { id: "f2", durationMs: 100 }, index: 2 });
    applyCommand(heroDoc, {
      t: "tag.set",
      tag: { id: "tag_idle", name: "idle", from: 0, to: 2, direction: "forward" },
    });

    // Frame 0 & 2: 4x4 square at (10, 12)
    const boxPts: [number, number][] = [];
    for (let y = 12; y < 16; y++) for (let x = 10; x < 14; x++) boxPts.push([x, y]);
    plot(heroDoc, heroLyr.id, boxPts, 8, "f0");
    plot(heroDoc, heroLyr.id, [...boxPts.map(([x, y]): [number, number] => [x + 2, y]), [12, 12]], 9, "f1");
    plot(heroDoc, heroLyr.id, boxPts, 8, "f2");

    // Sprite 2: 1-frame item
    const swordDoc = makeDoc(16, 16, "indexed");
    const swordLyr = addLayer(swordDoc, "sword");
    plot(swordDoc, swordLyr.id, [[4, 4], [5, 5], [6, 6], [7, 7]], 10, "f0");

    const atlas = packSpriteAtlas(
      [
        { name: "hero", sprite: heroDoc.sprite! },
        { name: "sword", sprite: swordDoc.sprite! },
      ],
      { trim: true, dedupe: true, padding: 2, extrude: true, powerOfTwo: true },
    );

    expect(atlas.entries).toHaveLength(4);
    expect(atlas.dedupedCount).toBe(1);
    // Power-of-two dimensions
    expect(atlas.image.width & (atlas.image.width - 1)).toBe(0);
    expect(atlas.image.height & (atlas.image.height - 1)).toBe(0);

    const f0 = atlas.entries.find((e) => e.key === "hero_0")!;
    const f2 = atlas.entries.find((e) => e.key === "hero_2")!;
    expect(f0.frame).toEqual(f2.frame);
    expect(f0.trimmed).toBe(true);
    expect(f0.spriteSourceSize).toEqual({ x: 10, y: 12, w: 4, h: 4 });
    expect(f0.sourceSize).toEqual({ w: 32, h: 32 });

    // Extruded border pixel at (f0.frame.x - 1, f0.frame.y) must be opaque
    const extAlpha = atlas.image.data[(f0.frame.y * atlas.image.width + (f0.frame.x - 1)) * 4 + 3];
    expect(extAlpha).toBe(255);

    // Engine formats
    const phaser = JSON.parse(formatAtlasPhaserJson(atlas, "atlas.png"));
    expect(phaser.frames.hero_0.frame.w).toBe(4);
    expect(phaser.animations["hero/idle"]).toEqual(["hero_0", "hero_1", "hero_2"]);

    const godot = formatAtlasGodotTres(atlas, "res://atlas.png");
    expect(godot).toContain('[gd_resource type="SpriteFrames"');
    expect(godot).toContain('name": &"hero_idle"');

    const unity = JSON.parse(formatAtlasUnityJson(atlas, "atlas.png"));
    expect(unity.sprites).toHaveLength(4);
    expect(unity.sprites[0].rect.y).toBe(atlas.image.height - (f0.frame.y + f0.frame.h));
  });
});
