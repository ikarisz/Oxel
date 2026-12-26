import type { Sprite } from "../model/types";
import type { Sheet } from "../render/sheet";

/**
 * Engine metadata for a packed sheet (docs/PLAN.md §13).
 * `image` is the sheet file name the metadata points at.
 */

function sheetScale(sprite: Sprite, sheet: Sheet): number {
  if (sheet.scale && sheet.scale >= 1) return sheet.scale;
  const first = sheet.frames[0];
  if (!first || sprite.width <= 0) return 1;
  const srcW = first.sourceSize?.w ?? first.rect.w;
  return Math.max(1, Math.round(srcW / sprite.width));
}

const escapeGodot = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

/** Aseprite-compatible JSON ("hash" or "array" frames). */
export function asepriteJson(sprite: Sprite, sheet: Sheet, image: string, kind: "hash" | "array" = "hash") {
  const k = sheetScale(sprite, sheet);
  const includedIndices = new Set(sheet.frames.map((f) => f.index));
  const frameIndexById = new Map(sprite.frames.map((f, i) => [f.id, i]));
  const entries = sheet.frames.map((f) => ({
    filename: `${image.replace(/\.png$/, "")} ${f.index}.png`,
    frame: { x: f.rect.x, y: f.rect.y, w: f.rect.w, h: f.rect.h },
    rotated: false,
    trimmed: !!f.trimmed,
    spriteSourceSize: f.spriteSourceSize ? { ...f.spriteSourceSize } : { x: 0, y: 0, w: f.rect.w, h: f.rect.h },
    sourceSize: f.sourceSize ? { ...f.sourceSize } : { w: f.rect.w, h: f.rect.h },
    duration: f.durationMs,
  }));
  const frames = kind === "array" ? entries : Object.fromEntries(entries.map(({ filename, ...rest }) => [filename, rest]));
  const frameTags = sprite.tags
    .filter((t) => {
      for (let i = t.from; i <= t.to; i++) if (includedIndices.has(i)) return true;
      return false;
    })
    .map((t) => ({ name: t.name, from: t.from, to: t.to, direction: t.direction, color: t.color ?? "#000000ff" }));
  return {
    frames,
    meta: {
      app: "oxel",
      version: "1",
      image,
      format: "RGBA8888",
      size: { w: sheet.image.width, h: sheet.image.height },
      scale: String(k),
      frameTags,
      layers: sprite.layers
        .filter((l) => l.exportable && l.kind !== "reference")
        .map((l) => ({ name: l.name, opacity: Math.round(l.opacity * 255), blendMode: l.blend })),
      slices: sprite.slices.map((s) => {
        const frame = s.frameId ? (frameIndexById.get(s.frameId) ?? 0) : 0;
        const bounds = { x: s.rect.x * k, y: s.rect.y * k, w: s.rect.w * k, h: s.rect.h * k };
        const key: { frame: number; bounds: typeof bounds; pivot?: { x: number; y: number } } = { frame, bounds };
        if (s.kind === "pivot") {
          key.pivot = { x: Math.round((s.rect.x + s.rect.w / 2) * k), y: Math.round((s.rect.y + s.rect.h / 2) * k) };
        }
        return { name: s.name, color: "#0000ffff", data: s.kind, keys: [key] };
      }),
    },
  };
}

/** Godot 4 SpriteFrames resource (.tres) with one animation per tag (or "default"). */
export function godotSpriteFrames(sprite: Sprite, sheet: Sheet, imagePath: string): string {
  const lines: string[] = [];
  const atlasIds = new Map<number, string>();
  sheet.frames.forEach((f, n) => {
    atlasIds.set(f.index, `atlas_${n}`);
    lines.push(`[sub_resource type="AtlasTexture" id="atlas_${n}"]`, `atlas = ExtResource("1_sheet")`, `region = Rect2(${f.rect.x}, ${f.rect.y}, ${f.rect.w}, ${f.rect.h})`, "");
  });
  const rawAnims = sprite.tags.length
    ? sprite.tags.map((t) => ({ name: t.name, idx: range(t.from, t.to, t.direction).filter((i) => atlasIds.has(i)) }))
    : [{ name: "default", idx: sheet.frames.map((f) => f.index) }];
  const anims = rawAnims.filter((a) => a.idx.length > 0);
  const fps = (idx: number[]) => {
    const avg = idx.reduce((s, i) => s + (sprite.frames[i]?.durationMs ?? 100), 0) / Math.max(1, idx.length);
    return Math.round((1000 / avg) * 100) / 100;
  };
  const animText = anims.map((a) => {
    const avg = 1000 / fps(a.idx);
    const frames = a.idx.map((i) => `{\n"duration": ${((sprite.frames[i]?.durationMs ?? avg) / avg).toFixed(3)},\n"texture": SubResource("${atlasIds.get(i)!}")\n}`).join(", ");
    return `{\n"frames": [${frames}],\n"loop": true,\n"name": &"${escapeGodot(a.name)}",\n"speed": ${fps(a.idx)}\n}`;
  });
  return [
    `[gd_resource type="SpriteFrames" load_steps=${sheet.frames.length + 2} format=3]`,
    "",
    `[ext_resource type="Texture2D" path="${escapeGodot(imagePath)}" id="1_sheet"]`,
    "",
    ...lines,
    "[resource]",
    `animations = [${animText.join(", ")}]`,
    "",
  ].join("\n");
}

/** Phaser 3: texture atlas JSON + animations JSON (for this.anims.fromJSON). */
export function phaserFiles(sprite: Sprite, sheet: Sheet, image: string, key: string) {
  const k = sheetScale(sprite, sheet);
  const includedIndices = new Set(sheet.frames.map((f) => f.index));
  const atlas = {
    frames: sheet.frames.map((f) => ({
      filename: `${key}_${f.index}`,
      frame: { x: f.rect.x, y: f.rect.y, w: f.rect.w, h: f.rect.h },
      rotated: false,
      trimmed: !!f.trimmed,
      spriteSourceSize: f.spriteSourceSize ? { ...f.spriteSourceSize } : { x: 0, y: 0, w: f.rect.w, h: f.rect.h },
      sourceSize: f.sourceSize ? { ...f.sourceSize } : { w: f.rect.w, h: f.rect.h },
    })),
    meta: { app: "oxel", image, size: { w: sheet.image.width, h: sheet.image.height }, scale: String(k) },
  };
  const tags = sprite.tags.length ? sprite.tags : [{ name: "default", from: 0, to: sprite.frames.length - 1, direction: "forward" as const }];
  const anims = {
    anims: tags
      .map((t) => ({
        key: `${key}_${t.name}`,
        type: "frame",
        repeat: -1,
        frames: range(t.from, t.to, t.direction)
          .filter((i) => includedIndices.has(i))
          .map((i) => ({ key, frame: `${key}_${i}`, duration: sprite.frames[i]?.durationMs ?? 100 })),
      }))
      .filter((a) => a.frames.length > 0),
  };
  return { atlas, anims };
}

/** Unity: grid slicing data (import the PNG as Sprite Mode = Multiple, then apply these rects). */
export function unitySlices(sprite: Sprite, sheet: Sheet, image: string) {
  const k = sheetScale(sprite, sheet);
  const includedIndices = new Set(sheet.frames.map((f) => f.index));
  const globalPivot = sprite.slices.find((sl) => sl.kind === "pivot" && !sl.frameId);
  const pivotForFrame = (frameId: string) => {
    const sl = sprite.slices.find((s) => s.kind === "pivot" && s.frameId === frameId) ?? globalPivot;
    if (!sl) return { x: 0.5, y: 0 };
    const px = (sl.rect.x + sl.rect.w / 2) / sprite.width;
    const py = 1 - (sl.rect.y + sl.rect.h / 2) / sprite.height;
    return { x: Math.round(px * 10000) / 10000, y: Math.round(py * 10000) / 10000 };
  };
  return {
    image,
    pixelsPerUnit: Math.max(sprite.width, sprite.height) * k,
    filterMode: "Point",
    sprites: sheet.frames.map((f) => ({
      name: `${image.replace(/\.png$/, "")}_${f.index}`,
      // Unity rects start at the bottom-left.
      rect: { x: f.rect.x, y: sheet.image.height - f.rect.y - f.rect.h, width: f.rect.w, height: f.rect.h },
      pivot: pivotForFrame(f.frameId),
      durationMs: f.durationMs,
    })),
    animations: sprite.tags
      .map((t) => ({ name: t.name, frames: range(t.from, t.to, t.direction).filter((i) => includedIndices.has(i)) }))
      .filter((a) => a.frames.length > 0),
  };
}

export function range(from: number, to: number, dir: "forward" | "reverse" | "pingpong"): number[] {
  const fwd = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  if (dir === "reverse") return fwd.reverse();
  if (dir === "pingpong") return [...fwd, ...fwd.slice(1, -1).reverse()];
  return fwd;
}
