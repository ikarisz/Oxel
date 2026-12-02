import { clone } from "../runtime";
import { deserializeSprite, serializeSprite } from "../codec/serialize";
import { decodeMask, decodePixels, encodePixels } from "../codec/patch";
import { celBounds, getOrCreateCel, readRegion, resolveCel, writeRegion } from "../model/pixels";
import { LIMITS, celKey, type Cel, type Document, type Layer, type Sprite, type Tag } from "../model/types";
import { CommandError, type Command } from "./types";

export interface ApplyResult {
  /** Command that undoes this one when applied to the resulting document. */
  inverse: Command;
}

/**
 * Apply a command to the document **in place** and return its inverse.
 * Throws CommandError (document unchanged) when the command is invalid.
 */
export function applyCommand(doc: Document, cmd: Command): ApplyResult {
  if (cmd.t === "batch") return applyBatch(doc, cmd);
  if (cmd.t === "sprite.create") {
    validateSize(cmd.t, cmd.width, cmd.height);
    if (cmd.palette.length > LIMITS.maxColors) fail(cmd.t, `palette exceeds ${LIMITS.maxColors} colors`);
    const before = doc.sprite ? serializeSprite(doc.sprite) : null;
    doc.sprite = {
      width: cmd.width,
      height: cmd.height,
      colorMode: cmd.colorMode,
      palette: { colors: normalizePalette(cmd.palette), ramps: [] },
      layers: [],
      frames: [{ id: cmd.frameId, durationMs: 100 }],
      cels: new Map(),
      tags: [],
      slices: [],
    };
    return { inverse: { t: "doc.restore", sprite: before } };
  }
  if (cmd.t === "doc.restore") {
    const before = doc.sprite ? serializeSprite(doc.sprite) : null;
    doc.sprite = cmd.sprite ? deserializeSprite(cmd.sprite) : null;
    return { inverse: { t: "doc.restore", sprite: before } };
  }

  const s = doc.sprite;
  if (!s) fail(cmd.t, "document has no sprite; run sprite.create first");

  switch (cmd.t) {
    case "sprite.resize": {
      validateSize(cmd.t, cmd.width, cmd.height);
      const before = serializeSprite(s);
      const ox = cmd.anchor === "c" ? Math.floor((cmd.width - s.width) / 2) : 0;
      const oy = cmd.anchor === "c" ? Math.floor((cmd.height - s.height) / 2) : 0;
      const old = before;
      s.width = cmd.width;
      s.height = cmd.height;
      s.cels = new Map();
      for (const c of old.cels) {
        const cel: Cel = { layerId: c.layerId, frameId: c.frameId, tiles: new Map() };
        if (c.linkedTo) cel.linkedTo = c.linkedTo;
        s.cels.set(celKey(c.layerId, c.frameId), cel);
        if (c.region && c.data) {
          const px = decodePixels(c.data, s.colorMode, c.region.w * c.region.h);
          writeRegion(s, cel, { ...c.region, x: c.region.x + ox, y: c.region.y + oy }, px);
        }
      }
      for (const sl of s.slices) {
        sl.rect.x += ox;
        sl.rect.y += oy;
      }
      if (s.rig) for (const p of s.rig.parts) p.pivot = [p.pivot[0] + ox, p.pivot[1] + oy];
      return { inverse: { t: "doc.restore", sprite: before } };
    }

    case "palette.set": {
      if (cmd.colors.length < 1 || cmd.colors.length > LIMITS.maxColors) fail(cmd.t, "palette must have 1..256 colors");
      const before = [...s.palette.colors];
      s.palette.colors = normalizePalette(cmd.colors);
      return { inverse: { t: "palette.set", colors: before } };
    }

    case "palette.ramps": {
      for (const r of cmd.ramps)
        for (const i of r.indices)
          if (i < 0 || i >= s.palette.colors.length) fail(cmd.t, `ramp "${r.name}" uses missing index ${i}`);
      const before = clone(s.palette.ramps);
      s.palette.ramps = clone(cmd.ramps);
      return { inverse: { t: "palette.ramps", ramps: before } };
    }

    case "layer.add": {
      if (s.layers.length >= LIMITS.maxLayers) fail(cmd.t, `max ${LIMITS.maxLayers} layers`);
      if (findLayer(s, cmd.layer.id)) fail(cmd.t, `layer ${cmd.layer.id} already exists`);
      if (cmd.layer.parentId) {
        const parent = findLayer(s, cmd.layer.parentId);
        if (!parent || parent.kind !== "group") fail(cmd.t, `parent ${cmd.layer.parentId} is not a group`);
      }
      checkIndex(cmd.t, cmd.index, s.layers.length + 1);
      s.layers.splice(cmd.index, 0, clone(cmd.layer));
      return { inverse: { t: "layer.remove", id: cmd.layer.id } };
    }

    case "layer.update": {
      const layer = mustLayer(s, cmd.t, cmd.id);
      if ("id" in cmd.patch || "parentId" in cmd.patch) fail(cmd.t, "use layer.move to change parent");
      if (cmd.patch.opacity !== undefined && (cmd.patch.opacity < 0 || cmd.patch.opacity > 1))
        fail(cmd.t, "opacity must be 0..1");
      const before: Record<string, unknown> = {};
      for (const k of Object.keys(cmd.patch) as (keyof Layer)[]) before[k] = layer[k];
      Object.assign(layer, clone(cmd.patch));
      return { inverse: { t: "layer.update", id: cmd.id, patch: before } };
    }

    case "layer.move": {
      const layer = mustLayer(s, cmd.t, cmd.id);
      if (cmd.parentId) {
        const parent = findLayer(s, cmd.parentId);
        if (!parent || parent.kind !== "group") fail(cmd.t, `parent ${cmd.parentId} is not a group`);
        if (isAncestor(s, cmd.id, cmd.parentId)) fail(cmd.t, "cannot move a group into itself");
      }
      const from = s.layers.indexOf(layer);
      checkIndex(cmd.t, cmd.index, s.layers.length);
      const inverse: Command = { t: "layer.move", id: cmd.id, index: from };
      if (layer.parentId) inverse.parentId = layer.parentId;
      s.layers.splice(from, 1);
      s.layers.splice(cmd.index, 0, layer);
      if (cmd.parentId) layer.parentId = cmd.parentId;
      else delete layer.parentId;
      return { inverse };
    }

    case "layer.remove": {
      const layer = mustLayer(s, cmd.t, cmd.id);
      if (s.layers.some((l) => l.parentId === cmd.id)) fail(cmd.t, "group is not empty");
      for (const cel of s.cels.values()) {
        if (cel.layerId !== cmd.id && cel.linkedTo?.startsWith(`${cmd.id}:`))
          fail(cmd.t, "other cels are linked to this layer; unlink them first");
      }
      const index = s.layers.indexOf(layer);
      const restore: Command[] = [{ t: "layer.add", layer: clone(layer), index }];
      for (const [key, cel] of [...s.cels]) {
        if (cel.layerId !== cmd.id) continue;
        restore.push(...celRestoreCommands(s, cel));
        s.cels.delete(key);
      }
      s.layers.splice(index, 1);
      return { inverse: { t: "batch", label: "restore layer", cmds: restore } };
    }

    case "frame.add": {
      if (s.frames.length >= LIMITS.maxFrames) fail(cmd.t, `max ${LIMITS.maxFrames} frames`);
      if (s.frames.some((f) => f.id === cmd.frame.id)) fail(cmd.t, `frame ${cmd.frame.id} already exists`);
      checkIndex(cmd.t, cmd.index, s.frames.length + 1);
      if (cmd.copyFrom && !s.frames.some((f) => f.id === cmd.copyFrom)) fail(cmd.t, `frame ${cmd.copyFrom} not found`);
      s.frames.splice(cmd.index, 0, clone(cmd.frame));
      for (const t of s.tags) {
        if (t.from >= cmd.index) t.from++;
        if (t.to >= cmd.index) t.to++;
      }
      if (cmd.copyFrom) {
        for (const cel of [...s.cels.values()]) {
          if (cel.frameId !== cmd.copyFrom) continue;
          const src = resolveCel(s, celKey(cel.layerId, cel.frameId));
          const copy: Cel = { layerId: cel.layerId, frameId: cmd.frame.id, tiles: new Map() };
          if (src) for (const [k, tile] of src.tiles) copy.tiles.set(k, tile.slice());
          s.cels.set(celKey(cel.layerId, cmd.frame.id), copy);
        }
      }
      return { inverse: { t: "frame.remove", id: cmd.frame.id } };
    }

    case "frame.update": {
      const frame = s.frames.find((f) => f.id === cmd.id) ?? fail(cmd.t, `frame ${cmd.id} not found`);
      if (cmd.patch.durationMs !== undefined && !(cmd.patch.durationMs >= 1 && cmd.patch.durationMs <= 65535))
        fail(cmd.t, "durationMs must be 1..65535");
      const before: Record<string, unknown> = {};
      for (const k of Object.keys(cmd.patch)) before[k] = frame[k as keyof typeof frame];
      Object.assign(frame, cmd.patch);
      return { inverse: { t: "frame.update", id: cmd.id, patch: before } };
    }

    case "frame.move": {
      const from = s.frames.findIndex((f) => f.id === cmd.id);
      if (from < 0) fail(cmd.t, `frame ${cmd.id} not found`);
      checkIndex(cmd.t, cmd.index, s.frames.length);
      const [frame] = s.frames.splice(from, 1);
      s.frames.splice(cmd.index, 0, frame!);
      return { inverse: { t: "frame.move", id: cmd.id, index: from } };
    }

    case "frame.remove": {
      const index = s.frames.findIndex((f) => f.id === cmd.id);
      if (index < 0) fail(cmd.t, `frame ${cmd.id} not found`);
      if (s.frames.length === 1) fail(cmd.t, "cannot remove the last frame");
      for (const cel of s.cels.values()) {
        if (cel.frameId !== cmd.id && cel.linkedTo?.endsWith(`:${cmd.id}`))
          fail(cmd.t, "other cels are linked to this frame; unlink them first");
      }
      const frame = s.frames[index]!;
      const restore: Command[] = [{ t: "frame.add", frame: clone(frame), index }];
      for (const [key, cel] of [...s.cels]) {
        if (cel.frameId !== cmd.id) continue;
        restore.push(...celRestoreCommands(s, cel));
        s.cels.delete(key);
      }
      for (const t of s.tags) restore.push({ t: "tag.set", tag: clone(t) });
      s.frames.splice(index, 1);
      s.tags = s.tags.filter((t) => {
        if (t.from > index) t.from--;
        if (t.to >= index) t.to--;
        return t.from <= t.to && t.to >= 0;
      });
      return { inverse: { t: "batch", label: "restore frame", cmds: restore } };
    }

    case "tag.set": {
      validateTag(s, cmd.tag);
      const i = s.tags.findIndex((t) => t.id === cmd.tag.id);
      if (i < 0 && s.tags.length >= LIMITS.maxTags) fail(cmd.t, `max ${LIMITS.maxTags} tags`);
      const before = i >= 0 ? s.tags[i]! : null;
      if (i >= 0) s.tags[i] = clone(cmd.tag);
      else s.tags.push(clone(cmd.tag));
      return { inverse: before ? { t: "tag.set", tag: before } : { t: "tag.remove", id: cmd.tag.id } };
    }

    case "tag.remove": {
      const i = s.tags.findIndex((t) => t.id === cmd.id);
      if (i < 0) fail(cmd.t, `tag ${cmd.id} not found`);
      const [tag] = s.tags.splice(i, 1);
      return { inverse: { t: "tag.set", tag: tag! } };
    }

    case "cel.patch": {
      const layer = mustLayer(s, cmd.t, cmd.layerId);
      if (layer.kind === "group") fail(cmd.t, "cannot draw on a group layer");
      if (!s.frames.some((f) => f.id === cmd.frameId)) fail(cmd.t, `frame ${cmd.frameId} not found`);
      const r = cmd.region;
      if (r.w < 1 || r.h < 1 || r.x < 0 || r.y < 0 || r.x + r.w > s.width || r.y + r.h > s.height)
        fail(cmd.t, `region ${r.x},${r.y} ${r.w}x${r.h} is outside the ${s.width}x${s.height} sprite`);
      let data, mask;
      try {
        data = decodePixels(cmd.data, s.colorMode, r.w * r.h);
        mask = cmd.mask ? decodeMask(cmd.mask, r.w * r.h) : undefined;
      } catch (e) {
        fail(cmd.t, (e as Error).message);
      }
      const cel = getOrCreateCel(s, cmd.layerId, cmd.frameId);
      const before = readRegion(s, cel, r);
      writeRegion(s, cel, r, data, mask);
      const owner = celOwnerKey(s, cmd.layerId, cmd.frameId);
      const [lid, fid] = splitKey(owner);
      return { inverse: { t: "cel.patch", layerId: lid, frameId: fid, region: { ...r }, data: encodePixels(before) } };
    }

    case "cel.clear": {
      mustLayer(s, cmd.t, cmd.layerId);
      const cel = resolveCel(s, celKey(cmd.layerId, cmd.frameId));
      if (!cel) return { inverse: { t: "batch", label: "noop", cmds: [] } };
      const restore = celRestoreCommands(s, cel);
      cel.tiles.clear();
      return { inverse: { t: "batch", label: "restore cel", cmds: restore } };
    }

    case "cel.link": {
      mustLayer(s, cmd.t, cmd.layerId);
      const key = celKey(cmd.layerId, cmd.frameId);
      const existing = s.cels.get(key);
      if (cmd.to) {
        if (cmd.to === key) fail(cmd.t, "cannot link a cel to itself");
        if (!s.cels.has(cmd.to)) fail(cmd.t, `target cel ${cmd.to} not found`);
        if (existing && !existing.linkedTo && existing.tiles.size > 0) fail(cmd.t, "clear the cel before linking it");
      }
      const before = existing?.linkedTo ?? null;
      if (cmd.to) s.cels.set(key, { layerId: cmd.layerId, frameId: cmd.frameId, tiles: new Map(), linkedTo: cmd.to });
      else if (existing) delete existing.linkedTo;
      return { inverse: { t: "cel.link", layerId: cmd.layerId, frameId: cmd.frameId, to: before } };
    }

    case "rig.set": {
      const before = s.rig ? clone(s.rig) : null;
      if (cmd.rig) {
        for (const p of cmd.rig.parts) mustLayer(s, cmd.t, p.layerId);
        s.rig = clone(cmd.rig);
      } else delete s.rig;
      return { inverse: { t: "rig.set", rig: before } };
    }

    case "slice.set": {
      const i = s.slices.findIndex((x) => x.id === cmd.slice.id);
      const before = i >= 0 ? s.slices[i]! : null;
      if (i >= 0) s.slices[i] = clone(cmd.slice);
      else s.slices.push(clone(cmd.slice));
      return { inverse: before ? { t: "slice.set", slice: before } : { t: "slice.remove", id: cmd.slice.id } };
    }

    case "slice.remove": {
      const i = s.slices.findIndex((x) => x.id === cmd.id);
      if (i < 0) fail(cmd.t, `slice ${cmd.id} not found`);
      const [slice] = s.slices.splice(i, 1);
      return { inverse: { t: "slice.set", slice: slice! } };
    }
  }
}

function applyBatch(doc: Document, cmd: Extract<Command, { t: "batch" }>): ApplyResult {
  const inverses: Command[] = [];
  try {
    for (const c of cmd.cmds) inverses.push(applyCommand(doc, c).inverse);
  } catch (e) {
    // Roll back the part that was applied so a failed batch leaves the document unchanged.
    for (let i = inverses.length - 1; i >= 0; i--) applyCommand(doc, inverses[i]!);
    throw e;
  }
  return { inverse: { t: "batch", label: `undo ${cmd.label}`, cmds: inverses.reverse() } };
}

function celRestoreCommands(s: Sprite, cel: Cel): Command[] {
  if (cel.linkedTo) return [{ t: "cel.link", layerId: cel.layerId, frameId: cel.frameId, to: cel.linkedTo }];
  const region = celBounds(s, cel);
  if (!region) return [];
  return [{ t: "cel.patch", layerId: cel.layerId, frameId: cel.frameId, region, data: encodePixels(readRegion(s, cel, region)) }];
}

function celOwnerKey(s: Sprite, layerId: string, frameId: string): string {
  let key = celKey(layerId, frameId) as string;
  for (let i = 0; i < 8; i++) {
    const next = s.cels.get(key as `${string}:${string}`)?.linkedTo;
    if (!next) break;
    key = next;
  }
  return key;
}

function splitKey(key: string): [string, string] {
  const i = key.lastIndexOf(":");
  return [key.slice(0, i), key.slice(i + 1)];
}

const normalizePalette = (colors: number[]) => [0, ...colors.slice(1).map((c) => c >>> 0)];

const findLayer = (s: Sprite, id: string) => s.layers.find((l) => l.id === id);

function mustLayer(s: Sprite, t: Command["t"], id: string): Layer {
  return findLayer(s, id) ?? fail(t, `layer ${id} not found`);
}

function isAncestor(s: Sprite, ancestorId: string, id: string | undefined): boolean {
  for (let i = 0; id && i < LIMITS.maxLayers; i++) {
    if (id === ancestorId) return true;
    id = findLayer(s, id)?.parentId;
  }
  return false;
}

function validateSize(t: Command["t"], w: number, h: number) {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > LIMITS.maxSize || h > LIMITS.maxSize)
    fail(t, `size must be 1..${LIMITS.maxSize}`);
}

function validateTag(s: Sprite, tag: Tag) {
  if (!(tag.from >= 0 && tag.from <= tag.to && tag.to < s.frames.length))
    fail("tag.set", `range ${tag.from}..${tag.to} is outside 0..${s.frames.length - 1}`);
}

function checkIndex(t: Command["t"], index: number, size: number) {
  if (!Number.isInteger(index) || index < 0 || index >= size) fail(t, `index ${index} out of range 0..${size - 1}`);
}

function fail(t: Command["t"], message: string): never {
  throw new CommandError(t, message);
}
