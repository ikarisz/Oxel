import type { Sprite, Tag } from "../model/types";
import { composite, type Image } from "../render/composite";

export interface AtlasFrameInput {
  /** Logical sprite/asset name (e.g. "hero", "slime", "sword"). */
  spriteName: string;
  /** Zero-based frame index within that sprite. */
  frameIndex: number;
  /** Frame duration in milliseconds. */
  durationMs: number;
  /** Optional animation tag name this frame belongs to. */
  tag?: string;
  /** Full untrimmed RGBA image for this frame. */
  image: Image;
}

export interface AtlasSpriteSource {
  name: string;
  sprite: Sprite;
  /** Optional tag filter; when omitted all frames and all tags are included. */
  onlyTag?: string;
}

export interface AtlasPackOptions {
  /** Trim transparent outer borders while preserving source offsets (default true). */
  trim?: boolean;
  /** Deduplicate bit-identical frames so they share one atlas rect (default true). */
  dedupe?: boolean;
  /** Pixel spacing between packed sprites (0..16, default 2). */
  padding?: number;
  /** Duplicate 1px edge pixels outward into padding to prevent UV bleed in WebGL/Godot/Unity (default false). */
  extrude?: boolean;
  /** Round final atlas width & height up to powers of two (default false). */
  powerOfTwo?: boolean;
  /** Max atlas dimension (64..4096, default 2048). */
  maxSize?: number;
}

export interface PackedAtlasEntry {
  /** Unique frame key, e.g. "hero_0" or "coin_3". */
  key: string;
  spriteName: string;
  frameIndex: number;
  durationMs: number;
  /** Packed rectangle inside the output atlas PNG. */
  frame: { x: number; y: number; w: number; h: number };
  trimmed: boolean;
  /** Offset and size of the trimmed sub-rect inside the original untrimmed sprite frame. */
  spriteSourceSize: { x: number; y: number; w: number; h: number };
  /** Original untrimmed dimensions. */
  sourceSize: { w: number; h: number };
}

export interface PackedAtlasTag {
  spriteName: string;
  name: string;
  fromKey: string;
  toKey: string;
  frameKeys: string[];
  direction: Tag["direction"];
}

export interface PackedAtlas {
  image: Image;
  entries: PackedAtlasEntry[];
  tags: PackedAtlasTag[];
  /** Ratio of non-padding packed pixel area to total atlas area in [0, 1]. */
  occupancy: number;
  dedupedCount: number;
}

function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

function trimImage(img: Image): { cropped: Image; x: number; y: number; trimmed: boolean } {
  const { width: w, height: h, data } = img;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3]! > 0) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  // Completely transparent frame: keep a 1x1 transparent pixel at (0,0) so engine atlases stay valid
  if (maxX < minX || maxY < minY) {
    return {
      cropped: { width: 1, height: 1, data: new Uint8ClampedArray(4) },
      x: 0,
      y: 0,
      trimmed: w > 1 || h > 1,
    };
  }
  if (minX === 0 && minY === 0 && maxX === w - 1 && maxY === h - 1) {
    return { cropped: img, x: 0, y: 0, trimmed: false };
  }
  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  const out = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    const srcStart = ((minY + y) * w + minX) * 4;
    out.set(data.subarray(srcStart, srcStart + cw * 4), y * cw * 4);
  }
  return { cropped: { width: cw, height: ch, data: out }, x: minX, y: minY, trimmed: true };
}

function hashImage(img: Image): string {
  // FNV-1a 32-bit + dimensions + length check
  let h = 0x811c9dc5;
  const d = img.data;
  for (let i = 0; i < d.length; i++) {
    h ^= d[i]!;
    h = Math.imul(h, 0x01000193);
  }
  return `${img.width}x${img.height}:${(h >>> 0).toString(16)}`;
}

function imagesEqual(a: Image, b: Image): boolean {
  if (a.width !== b.width || a.height !== b.height) return false;
  for (let i = 0; i < a.data.length; i++) {
    if (a.data[i] !== b.data[i]) return false;
  }
  return true;
}

interface FreeRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** MaxRects Best-Short-Side-Fit packer inside a given bin width x height. */
function tryPackMaxRects(
  items: Array<{ id: number; w: number; h: number }>,
  binW: number,
  binH: number,
): Map<number, { x: number; y: number }> | null {
  let free: FreeRect[] = [{ x: 0, y: 0, w: binW, h: binH }];
  const placed = new Map<number, { x: number; y: number }>();

  for (const item of items) {
    if (item.w > binW || item.h > binH) return null;
    let bestIdx = -1;
    let bestShort = Infinity;
    let bestLong = Infinity;

    for (let i = 0; i < free.length; i++) {
      const r = free[i]!;
      if (r.w >= item.w && r.h >= item.h) {
        const remW = r.w - item.w;
        const remH = r.h - item.h;
        const shortSide = Math.min(remW, remH);
        const longSide = Math.max(remW, remH);
        if (shortSide < bestShort || (shortSide === bestShort && longSide < bestLong)) {
          bestIdx = i;
          bestShort = shortSide;
          bestLong = longSide;
        }
      }
    }

    if (bestIdx < 0) return null;
    const chosen = free[bestIdx]!;
    const px = chosen.x;
    const py = chosen.y;
    placed.set(item.id, { x: px, y: py });

    // Split intersecting free rectangles
    const nextFree: FreeRect[] = [];
    for (const r of free) {
      if (px >= r.x + r.w || px + item.w <= r.x || py >= r.y + r.h || py + item.h <= r.y) {
        nextFree.push(r);
        continue;
      }
      if (px > r.x) nextFree.push({ x: r.x, y: r.y, w: px - r.x, h: r.h });
      if (px + item.w < r.x + r.w) nextFree.push({ x: px + item.w, y: r.y, w: r.x + r.w - (px + item.w), h: r.h });
      if (py > r.y) nextFree.push({ x: r.x, y: r.y, w: r.w, h: py - r.y });
      if (py + item.h < r.y + r.h) nextFree.push({ x: r.x, y: py + item.h, w: r.w, h: r.y + r.h - (py + item.h) });
    }

    // Prune redundant contained free rects
    free = nextFree.filter(
      (a, idx) =>
        !nextFree.some(
          (b, jdx) =>
            idx !== jdx &&
            a.x >= b.x &&
            a.y >= b.y &&
            a.x + a.w <= b.x + b.w &&
            a.y + a.h <= b.y + b.h,
        ),
    );
  }
  return placed;
}

/** Expand AtlasSpriteSource[] into raw frames + animation tag metadata. */
export function collectSpritesForAtlas(sources: AtlasSpriteSource[]): {
  frames: AtlasFrameInput[];
  tags: PackedAtlasTag[];
} {
  const frames: AtlasFrameInput[] = [];
  const tags: PackedAtlasTag[] = [];

  for (const src of sources) {
    const s = src.sprite;
    if (!s.frames.length) continue;
    const cleanName = src.name.replace(/[^a-zA-Z0-9_-]+/g, "_") || "sprite";

    let startIdx = 0;
    let endIdx = s.frames.length - 1;
    if (src.onlyTag) {
      const t = s.tags.find((x) => x.name === src.onlyTag);
      if (t) {
        startIdx = Math.max(0, t.from);
        endIdx = Math.min(s.frames.length - 1, t.to);
      }
    }

    for (let fi = startIdx; fi <= endIdx; fi++) {
      const f = s.frames[fi]!;
      frames.push({
        spriteName: cleanName,
        frameIndex: fi,
        durationMs: f.durationMs,
        image: composite(s, f.id),
      });
    }

    for (const t of s.tags) {
      if (src.onlyTag && t.name !== src.onlyTag) continue;
      const from = Math.max(startIdx, t.from);
      const to = Math.min(endIdx, t.to);
      if (to < from) continue;
      const frameKeys: string[] = [];
      for (let fi = from; fi <= to; fi++) {
        frameKeys.push(s.frames.length === 1 ? cleanName : `${cleanName}_${fi}`);
      }
      tags.push({
        spriteName: cleanName,
        name: `${cleanName}/${t.name}`,
        fromKey: frameKeys[0]!,
        toKey: frameKeys[frameKeys.length - 1]!,
        frameKeys,
        direction: t.direction,
      });
    }
  }

  return { frames, tags };
}

/** Pack multiple sprites or frames into one tight Texture Atlas using MaxRects bin-packing. */
export function packSpriteAtlas(
  sources: AtlasSpriteSource[] | { frames: AtlasFrameInput[]; tags?: PackedAtlasTag[] },
  opts: AtlasPackOptions = {},
): PackedAtlas {
  const { frames, tags } = Array.isArray(sources)
    ? collectSpritesForAtlas(sources)
    : { frames: sources.frames, tags: sources.tags ?? [] };

  if (frames.length === 0) {
    throw new Error("Atlas packer received 0 frames");
  }

  const trim = opts.trim ?? true;
  const dedupe = opts.dedupe ?? true;
  const padding = Math.max(0, Math.min(16, Math.round(opts.padding ?? 2)));
  const extrude = Boolean(opts.extrude);
  const powerOfTwo = Boolean(opts.powerOfTwo);
  const maxSize = Math.max(64, Math.min(4096, Math.round(opts.maxSize ?? 2048)));
  const border = extrude ? 1 : 0;

  // Count frames per spriteName to format clean keys ("sword" if 1 frame, "hero_0" if multi-frame)
  const countBySprite = new Map<string, number>();
  for (const f of frames) countBySprite.set(f.spriteName, (countBySprite.get(f.spriteName) ?? 0) + 1);

  interface UniquePatch {
    id: number;
    cropped: Image;
  }

  const uniquePatches: UniquePatch[] = [];
  const hashBuckets = new Map<string, UniquePatch[]>();
  const prepared: Array<{
    key: string;
    input: AtlasFrameInput;
    patchId: number;
    srcOffX: number;
    srcOffY: number;
    trimmed: boolean;
    croppedW: number;
    croppedH: number;
  }> = [];

  let dedupedCount = 0;

  for (const f of frames) {
    const { cropped, x, y, trimmed } = trim ? trimImage(f.image) : { cropped: f.image, x: 0, y: 0, trimmed: false };
    let patchId = -1;
    if (dedupe) {
      const h = hashImage(cropped);
      const bucket = hashBuckets.get(h) ?? [];
      const match = bucket.find((u) => imagesEqual(u.cropped, cropped));
      if (match) {
        patchId = match.id;
        dedupedCount++;
      } else {
        patchId = uniquePatches.length;
        const up: UniquePatch = { id: patchId, cropped };
        uniquePatches.push(up);
        bucket.push(up);
        hashBuckets.set(h, bucket);
      }
    } else {
      patchId = uniquePatches.length;
      uniquePatches.push({ id: patchId, cropped });
    }

    const totalForSprite = countBySprite.get(f.spriteName) ?? 1;
    const key = totalForSprite === 1 ? f.spriteName : `${f.spriteName}_${f.frameIndex}`;
    prepared.push({
      key,
      input: f,
      patchId,
      srcOffX: x,
      srcOffY: y,
      trimmed,
      croppedW: cropped.width,
      croppedH: cropped.height,
    });
  }

  // Sort unique patches largest-height/area first for optimal MaxRects packing
  const packItems = uniquePatches
    .map((u) => ({
      id: u.id,
      w: u.cropped.width + border * 2 + padding,
      h: u.cropped.height + border * 2 + padding,
    }))
    .sort((a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h) || b.w * b.h - a.w * a.h);

  const totalArea = packItems.reduce((acc, it) => acc + it.w * it.h, 0);
  const minW = Math.max(...packItems.map((it) => it.w), Math.ceil(Math.sqrt(totalArea)));
  const minH = Math.max(...packItems.map((it) => it.h), Math.ceil(totalArea / minW));

  let chosenW = powerOfTwo ? nextPow2(minW) : minW;
  let chosenH = powerOfTwo ? nextPow2(minH) : minH;
  let placement: Map<number, { x: number; y: number }> | null = null;

  while (chosenW <= maxSize && chosenH <= maxSize) {
    placement = tryPackMaxRects(packItems, chosenW + padding, chosenH + padding);
    if (placement) break;
    if (chosenW <= chosenH) {
      chosenW = powerOfTwo ? chosenW * 2 : Math.min(maxSize, Math.ceil(chosenW * 1.2) + 4);
    } else {
      chosenH = powerOfTwo ? chosenH * 2 : Math.min(maxSize, Math.ceil(chosenH * 1.2) + 4);
    }
    if (chosenW === maxSize && chosenH === maxSize) {
      placement = tryPackMaxRects(packItems, maxSize + padding, maxSize + padding);
      break;
    }
  }

  if (!placement) {
    throw new Error(`Sprites do not fit within ${maxSize}×${maxSize} atlas. Increase maxSize or reduce sprite count.`);
  }

  // Tighten final canvas bounds if !powerOfTwo
  let finalW = chosenW;
  let finalH = chosenH;
  if (!powerOfTwo) {
    let maxRight = 1;
    let maxBottom = 1;
    for (const u of uniquePatches) {
      const pos = placement.get(u.id)!;
      maxRight = Math.max(maxRight, pos.x + u.cropped.width + border * 2);
      maxBottom = Math.max(maxBottom, pos.y + u.cropped.height + border * 2);
    }
    finalW = maxRight;
    finalH = maxBottom;
  }

  const outData = new Uint8ClampedArray(finalW * finalH * 4);
  const putPx = (dx: number, dy: number, src: Image, sx: number, sy: number) => {
    if (dx < 0 || dy < 0 || dx >= finalW || dy >= finalH) return;
    const si = (sy * src.width + sx) * 4;
    const di = (dy * finalW + dx) * 4;
    outData[di] = src.data[si]!;
    outData[di + 1] = src.data[si + 1]!;
    outData[di + 2] = src.data[si + 2]!;
    outData[di + 3] = src.data[si + 3]!;
  };

  for (const u of uniquePatches) {
    const pos = placement.get(u.id)!;
    const ox = pos.x + border;
    const oy = pos.y + border;
    const cw = u.cropped.width;
    const ch = u.cropped.height;

    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        putPx(ox + x, oy + y, u.cropped, x, y);
      }
    }

    if (extrude) {
      for (let x = 0; x < cw; x++) {
        putPx(ox + x, oy - 1, u.cropped, x, 0);
        putPx(ox + x, oy + ch, u.cropped, x, ch - 1);
      }
      for (let y = 0; y < ch; y++) {
        putPx(ox - 1, oy + y, u.cropped, 0, y);
        putPx(ox + cw, oy + y, u.cropped, cw - 1, y);
      }
      putPx(ox - 1, oy - 1, u.cropped, 0, 0);
      putPx(ox + cw, oy - 1, u.cropped, cw - 1, 0);
      putPx(ox - 1, oy + ch, u.cropped, 0, ch - 1);
      putPx(ox + cw, oy + ch, u.cropped, cw - 1, ch - 1);
    }
  }

  let usedPixels = 0;
  for (const u of uniquePatches) usedPixels += u.cropped.width * u.cropped.height;

  const entries: PackedAtlasEntry[] = prepared.map((p) => {
    const pos = placement!.get(p.patchId)!;
    return {
      key: p.key,
      spriteName: p.input.spriteName,
      frameIndex: p.input.frameIndex,
      durationMs: p.input.durationMs,
      frame: { x: pos.x + border, y: pos.y + border, w: p.croppedW, h: p.croppedH },
      trimmed: p.trimmed,
      spriteSourceSize: { x: p.srcOffX, y: p.srcOffY, w: p.croppedW, h: p.croppedH },
      sourceSize: { w: p.input.image.width, h: p.input.image.height },
    };
  });

  return {
    image: { width: finalW, height: finalH, data: outData },
    entries,
    tags,
    occupancy: Math.min(1, usedPixels / Math.max(1, finalW * finalH)),
    dedupedCount,
  };
}

/** Phaser 3 / PixiJS / TexturePacker JSON Hash atlas format (with animation tags in meta). */
export function formatAtlasPhaserJson(atlas: PackedAtlas, imageFilename: string): string {
  const frames: Record<string, unknown> = {};
  for (const e of atlas.entries) {
    frames[e.key] = {
      frame: e.frame,
      rotated: false,
      trimmed: e.trimmed,
      spriteSourceSize: e.spriteSourceSize,
      sourceSize: e.sourceSize,
      duration: e.durationMs,
    };
  }
  const anims: Record<string, string[]> = {};
  for (const t of atlas.tags) anims[t.name] = t.frameKeys;

  return JSON.stringify(
    {
      frames,
      animations: anims,
      meta: {
        app: "Oxel Atlas Packer",
        version: "1.0",
        image: imageFilename,
        format: "RGBA8888",
        size: { w: atlas.image.width, h: atlas.image.height },
        scale: "1",
      },
    },
    null,
    2,
  );
}

/** Godot 4 `SpriteFrames` `.tres` resource referencing sub-regions of the packed Texture Atlas! */
export function formatAtlasGodotTres(atlas: PackedAtlas, resTexturePath: string): string {
  const subResources: string[] = [];
  const subIdByKey = new Map<string, string>();
  let idx = 1;

  for (const e of atlas.entries) {
    if (subIdByKey.has(e.key)) continue;
    const subId = `AtlasTexture_${idx++}`;
    subIdByKey.set(e.key, subId);
    const marginRight = e.sourceSize.w - (e.spriteSourceSize.x + e.spriteSourceSize.w);
    const marginBottom = e.sourceSize.h - (e.spriteSourceSize.y + e.spriteSourceSize.h);
    subResources.push(
      `[sub_resource type="AtlasTexture" id="${subId}"]`,
      `atlas = ExtResource("1_atlas")`,
      `region = Rect2(${e.frame.x}, ${e.frame.y}, ${e.frame.w}, ${e.frame.h})`,
      ...(e.trimmed
        ? [`margin = Rect2(${e.spriteSourceSize.x}, ${e.spriteSourceSize.y}, ${marginRight}, ${marginBottom})`]
        : []),
      ``,
    );
  }

  // Group animations by tag if tags exist, else by spriteName
  const animGroups: Array<{ name: string; keys: string[]; fps: number; loop: boolean }> = [];
  if (atlas.tags.length > 0) {
    for (const t of atlas.tags) {
      const firstEntry = atlas.entries.find((e) => e.key === t.fromKey);
      const fps = Math.max(1, Math.round(1000 / Math.max(16, firstEntry?.durationMs ?? 100)));
      animGroups.push({ name: t.name.replace(/\//g, "_"), keys: t.frameKeys, fps, loop: true });
    }
  } else {
    const bySprite = new Map<string, PackedAtlasEntry[]>();
    for (const e of atlas.entries) {
      const arr = bySprite.get(e.spriteName) ?? [];
      arr.push(e);
      bySprite.set(e.spriteName, arr);
    }
    for (const [sName, list] of bySprite) {
      const fps = Math.max(1, Math.round(1000 / Math.max(16, list[0]?.durationMs ?? 100)));
      animGroups.push({ name: sName, keys: list.map((x) => x.key), fps, loop: list.length > 1 });
    }
  }

  const animStrings = animGroups.map((g) => {
    const frameEntries = g.keys
      .map((k) => {
        const sid = subIdByKey.get(k);
        return sid ? `{\n"duration": 1.0,\n"texture": SubResource("${sid}")\n}` : null;
      })
      .filter(Boolean)
      .join(", ");
    return `{\n"frames": [${frameEntries}],\n"loop": ${g.loop ? "true" : "false"},\n"name": &"${g.name}",\n"speed": ${g.fps}.0\n}`;
  });

  return [
    `[gd_resource type="SpriteFrames" load_steps=${idx + 1} format=3]`,
    ``,
    `[ext_resource type="Texture2D" path="${resTexturePath}" id="1_atlas"]`,
    ``,
    ...subResources,
    `[resource]`,
    `animations = [${animStrings.join(", ")}]`,
    ``,
  ].join("\n");
}

/** Unity TexturePacker `.tpsheet` / JSON Sprite Sheet metadata (Y-up bottom-left coordinates for Unity). */
export function formatAtlasUnityJson(atlas: PackedAtlas, imageFilename: string): string {
  const H = atlas.image.height;
  const sprites = atlas.entries.map((e) => ({
    name: e.key,
    rect: {
      x: e.frame.x,
      // Unity Texture2D rect origin is bottom-left!
      y: H - (e.frame.y + e.frame.h),
      width: e.frame.w,
      height: e.frame.h,
    },
    pivot: {
      x: (0.5 * e.sourceSize.w - e.spriteSourceSize.x) / Math.max(1, e.frame.w),
      y: (0.5 * e.sourceSize.h - (e.sourceSize.h - (e.spriteSourceSize.y + e.spriteSourceSize.h))) / Math.max(1, e.frame.h),
    },
    sourceSize: e.sourceSize,
    durationMs: e.durationMs,
  }));

  return JSON.stringify(
    {
      texture: imageFilename,
      width: atlas.image.width,
      height: atlas.image.height,
      sprites,
    },
    null,
    2,
  );
}
