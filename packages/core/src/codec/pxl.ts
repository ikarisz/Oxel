import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { LIMITS, type Document } from "../model/types";
import { deserializeSprite, serializeSprite, type SerializedSprite } from "./serialize";

export const PXL_FORMAT = 1;

interface PxlManifest {
  format: number;
  id: string;
  version: number;
  sprite: SerializedSprite | null;
}

/** `.pxl` project file: a zip holding document.json (docs/PLAN.md §8.3). */
export function encodePxl(doc: Document): Uint8Array {
  const manifest: PxlManifest = {
    format: PXL_FORMAT,
    id: doc.id,
    version: doc.version,
    sprite: doc.sprite ? serializeSprite(doc.sprite) : null,
  };
  return zipSync({ "document.json": strToU8(JSON.stringify(manifest)) }, { level: 6 });
}

export function decodePxl(bytes: Uint8Array): Document {
  const files = unzipSync(bytes);
  const json = files["document.json"];
  if (!json) throw new Error("invalid .pxl: missing document.json");
  const raw: unknown = JSON.parse(strFromU8(json));
  if (!raw || typeof raw !== "object") throw new Error("invalid .pxl: manifest must be an object");
  const m = raw as Partial<PxlManifest>;
  if (m.format !== PXL_FORMAT) throw new Error(`unsupported .pxl format ${String(m.format)}`);
  if (typeof m.id !== "string" || !m.id) throw new Error("invalid .pxl: missing document id");
  if (typeof m.version !== "number" || !Number.isInteger(m.version) || m.version < 0)
    throw new Error("invalid .pxl: invalid document version");
  if (m.sprite !== null && m.sprite !== undefined) {
    validateSerializedSprite(m.sprite);
    return { id: m.id, version: m.version, sprite: deserializeSprite(m.sprite) };
  }
  return { id: m.id, version: m.version, sprite: null };
}

function validateSerializedSprite(s: unknown): asserts s is SerializedSprite {
  if (!s || typeof s !== "object") throw new Error("invalid .pxl: sprite must be an object");
  const sp = s as Partial<SerializedSprite>;
  if (
    typeof sp.width !== "number" || !Number.isInteger(sp.width) || sp.width < 1 || sp.width > LIMITS.maxSize ||
    typeof sp.height !== "number" || !Number.isInteger(sp.height) || sp.height < 1 || sp.height > LIMITS.maxSize
  ) {
    throw new Error(`invalid .pxl: sprite size must be 1..${LIMITS.maxSize}`);
  }
  if (sp.colorMode !== "indexed" && sp.colorMode !== "rgba") {
    throw new Error(`invalid .pxl: unsupported colorMode ${String(sp.colorMode)}`);
  }
  if (!sp.palette || typeof sp.palette !== "object" || !Array.isArray(sp.palette.colors) || !Array.isArray(sp.palette.ramps)) {
    throw new Error("invalid .pxl: missing palette");
  }
  const colors = sp.palette.colors;
  if (colors.length < 1 || colors.length > LIMITS.maxColors) {
    throw new Error(`invalid .pxl: palette must have 1..${LIMITS.maxColors} colors`);
  }
  if (colors[0] !== 0) {
    throw new Error("invalid .pxl: palette[0] must be 0 (transparent)");
  }
  for (let i = 0; i < colors.length; i++) {
    if (typeof colors[i] !== "number" || !Number.isInteger(colors[i])) {
      throw new Error(`invalid .pxl: invalid palette color at index ${i}`);
    }
  }
  for (const r of sp.palette.ramps) {
    if (!r || !Array.isArray(r.indices)) throw new Error("invalid .pxl: invalid ramp");
    for (const idx of r.indices) {
      if (typeof idx !== "number" || !Number.isInteger(idx) || idx < 0 || idx >= colors.length) {
        throw new Error(`invalid .pxl: ramp index ${String(idx)} out of range`);
      }
    }
  }
  if (!Array.isArray(sp.layers) || sp.layers.length > LIMITS.maxLayers) {
    throw new Error(`invalid .pxl: layers must be an array of at most ${LIMITS.maxLayers}`);
  }
  for (const l of sp.layers) {
    if (!l || typeof l.id !== "string" || !l.id) throw new Error("invalid .pxl: layer missing id");
    if (typeof l.opacity !== "number" || !Number.isFinite(l.opacity) || l.opacity < 0 || l.opacity > 1) {
      throw new Error(`invalid .pxl: layer ${l.id} has invalid opacity`);
    }
  }
  if (!Array.isArray(sp.frames) || sp.frames.length < 1 || sp.frames.length > LIMITS.maxFrames) {
    throw new Error(`invalid .pxl: frames must have 1..${LIMITS.maxFrames} entries`);
  }
  for (const f of sp.frames) {
    if (!f || typeof f.id !== "string" || !f.id) throw new Error("invalid .pxl: frame missing id");
    if (typeof f.durationMs !== "number" || !Number.isInteger(f.durationMs) || f.durationMs < 1 || f.durationMs > 65535) {
      throw new Error(`invalid .pxl: frame ${f.id} has invalid durationMs`);
    }
  }
  if (!Array.isArray(sp.tags) || sp.tags.length > LIMITS.maxTags) {
    throw new Error(`invalid .pxl: tags must have at most ${LIMITS.maxTags} entries`);
  }
  for (const t of sp.tags) {
    if (
      !t || !Number.isInteger(t.from) || !Number.isInteger(t.to) ||
      t.from < 0 || t.from > t.to || t.to >= sp.frames.length
    ) {
      throw new Error("invalid .pxl: tag range out of bounds");
    }
  }
  if (!Array.isArray(sp.slices)) throw new Error("invalid .pxl: slices must be an array");
  for (const sl of sp.slices) {
    if (!sl || !sl.rect || !Number.isInteger(sl.rect.x) || !Number.isInteger(sl.rect.y) || !Number.isInteger(sl.rect.w) || !Number.isInteger(sl.rect.h) || sl.rect.w < 1 || sl.rect.h < 1) {
      throw new Error("invalid .pxl: invalid slice rect");
    }
  }
  if (!Array.isArray(sp.cels)) throw new Error("invalid .pxl: cels must be an array");
  for (const c of sp.cels) {
    if (!c || typeof c.layerId !== "string" || typeof c.frameId !== "string") {
      throw new Error("invalid .pxl: cel missing layerId/frameId");
    }
    if (c.region) {
      const r = c.region;
      if (
        !Number.isInteger(r.x) || !Number.isInteger(r.y) || !Number.isInteger(r.w) || !Number.isInteger(r.h) ||
        r.w < 1 || r.h < 1 || r.x < 0 || r.y < 0 || r.x + r.w > sp.width || r.y + r.h > sp.height
      ) {
        throw new Error("invalid .pxl: cel region out of bounds");
      }
    }
  }
  if (sp.rig !== undefined) {
    if (!sp.rig || typeof sp.rig !== "object" || !Array.isArray(sp.rig.parts)) {
      throw new Error("invalid .pxl: invalid rig");
    }
    const ids = new Set<string>();
    const parentOf = new Map<string, string | undefined>();
    for (const p of sp.rig.parts) {
      if (!p || typeof p.id !== "string" || !p.id || ids.has(p.id)) {
        throw new Error("invalid .pxl: invalid or duplicate rig part id");
      }
      ids.add(p.id);
      parentOf.set(p.id, p.parentId);
    }
    for (const p of sp.rig.parts) {
      const seen = new Set<string>([p.id]);
      let cur = p.parentId;
      while (cur !== undefined) {
        if (!ids.has(cur) || seen.has(cur)) throw new Error("invalid .pxl: invalid or cyclic rig parent");
        seen.add(cur);
        cur = parentOf.get(cur);
      }
    }
  }
}
