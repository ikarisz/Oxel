import type { Sprite } from "../model/types";
import type { Sheet } from "../render/sheet";

/**
 * Engine metadata for a packed sheet (docs/PLAN.md §13).
 * `image` is the sheet file name the metadata points at.
 */

/** Aseprite-compatible JSON ("hash" or "array" frames). */
export function asepriteJson(sprite: Sprite, sheet: Sheet, image: string, kind: "hash" | "array" = "hash") {
  const entries = sheet.frames.map((f) => ({
    filename: `${image.replace(/\.png$/, "")} ${f.index}.png`,
    frame: { x: f.rect.x, y: f.rect.y, w: f.rect.w, h: f.rect.h },
    rotated: false,
    trimmed: false,
    spriteSourceSize: { x: 0, y: 0, w: f.rect.w, h: f.rect.h },
    sourceSize: { w: f.rect.w, h: f.rect.h },
    duration: f.durationMs,
  }));
  const frames = kind === "array" ? entries : Object.fromEntries(entries.map(({ filename, ...rest }) => [filename, rest]));
  return {
    frames,
    meta: {
      app: "pixel",
      version: "1",
      image,
      format: "RGBA8888",
      size: { w: sheet.image.width, h: sheet.image.height },
      scale: "1",
      frameTags: sprite.tags.map((t) => ({ name: t.name, from: t.from, to: t.to, direction: t.direction, color: t.color ?? "#000000ff" })),
      layers: sprite.layers.filter((l) => l.exportable).map((l) => ({ name: l.name, opacity: Math.round(l.opacity * 255), blendMode: l.blend })),
      slices: sprite.slices.map((s) => ({ name: s.name, color: "#0000ffff", keys: [{ frame: 0, bounds: s.rect }] })),
    },
  };
}

/** Godot 4 SpriteFrames resource (.tres) with one animation per tag (or "default"). */
export function godotSpriteFrames(sprite: Sprite, sheet: Sheet, imagePath: string): string {
  const anims = sprite.tags.length
    ? sprite.tags.map((t) => ({ name: t.name, idx: range(t.from, t.to, t.direction) }))
    : [{ name: "default", idx: sprite.frames.map((_, i) => i) }];
  const lines: string[] = [];
  const atlasIds: string[] = [];
  sheet.frames.forEach((f, n) => {
    atlasIds[f.index] = `atlas_${n}`;
    lines.push(`[sub_resource type="AtlasTexture" id="atlas_${n}"]`, `atlas = ExtResource("1_sheet")`, `region = Rect2(${f.rect.x}, ${f.rect.y}, ${f.rect.w}, ${f.rect.h})`, "");
  });
  const fps = (idx: number[]) => {
    const avg = idx.reduce((s, i) => s + (sprite.frames[i]?.durationMs ?? 100), 0) / Math.max(1, idx.length);
    return Math.round((1000 / avg) * 100) / 100;
  };
  const animText = anims.map((a) => {
    const avg = 1000 / fps(a.idx);
    const frames = a.idx.map((i) => `{\n"duration": ${((sprite.frames[i]?.durationMs ?? avg) / avg).toFixed(3)},\n"texture": SubResource("${atlasIds[i]}")\n}`).join(", ");
    return `{\n"frames": [${frames}],\n"loop": true,\n"name": &"${a.name}",\n"speed": ${fps(a.idx)}\n}`;
  });
  return [
    `[gd_resource type="SpriteFrames" load_steps=${sheet.frames.length + 2} format=3]`,
    "",
    `[ext_resource type="Texture2D" path="${imagePath}" id="1_sheet"]`,
    "",
    ...lines,
    "[resource]",
    `animations = [${animText.join(", ")}]`,
    "",
  ].join("\n");
}

/** Phaser 3: texture atlas JSON + animations JSON (for this.anims.fromJSON). */
export function phaserFiles(sprite: Sprite, sheet: Sheet, image: string, key: string) {
  const atlas = {
    frames: sheet.frames.map((f) => ({
      filename: `${key}_${f.index}`,
      frame: { x: f.rect.x, y: f.rect.y, w: f.rect.w, h: f.rect.h },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: f.rect.w, h: f.rect.h },
      sourceSize: { w: f.rect.w, h: f.rect.h },
    })),
    meta: { app: "pixel", image, size: { w: sheet.image.width, h: sheet.image.height }, scale: "1" },
  };
  const tags = sprite.tags.length ? sprite.tags : [{ name: "default", from: 0, to: sprite.frames.length - 1, direction: "forward" as const }];
  const anims = {
    anims: tags.map((t) => ({
      key: `${key}_${t.name}`,
      type: "frame",
      repeat: -1,
      frames: range(t.from, t.to, t.direction).map((i) => ({ key, frame: `${key}_${i}`, duration: sprite.frames[i]?.durationMs ?? 100 })),
    })),
  };
  return { atlas, anims };
}

/** Unity: grid slicing data (import the PNG as Sprite Mode = Multiple, then apply these rects). */
export function unitySlices(sprite: Sprite, sheet: Sheet, image: string) {
  return {
    image,
    pixelsPerUnit: Math.max(sprite.width, sprite.height),
    filterMode: "Point",
    sprites: sheet.frames.map((f) => ({
      name: `${image.replace(/\.png$/, "")}_${f.index}`,
      // Unity rects start at the bottom-left.
      rect: { x: f.rect.x, y: sheet.image.height - f.rect.y - f.rect.h, width: f.rect.w, height: f.rect.h },
      pivot: { x: 0.5, y: 0 },
      durationMs: f.durationMs,
    })),
    animations: sprite.tags.map((t) => ({ name: t.name, frames: range(t.from, t.to, t.direction) })),
  };
}

export function range(from: number, to: number, dir: "forward" | "reverse" | "pingpong"): number[] {
  const fwd = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  if (dir === "reverse") return fwd.reverse();
  if (dir === "pingpong") return [...fwd, ...fwd.slice(1, -1).reverse()];
  return fwd;
}
