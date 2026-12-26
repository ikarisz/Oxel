import { clone } from "../runtime";
import { deserializeSprite, serializeSprite } from "../codec/serialize";
import { decodeMask, decodePixels, encodeMask, encodePixels } from "../codec/patch";
import { allocPixels, celBounds, getOrCreateCel, readRegion, resolveCel, writeRegion } from "../model/pixels";
import { LIMITS, celKey, type Cel, type CelKey, type Document, type Layer, type Rig, type Slice, type Sprite, type Tag } from "../model/types";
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
    if (cmd.colorMode !== "indexed" && cmd.colorMode !== "rgba") fail(cmd.t, `invalid colorMode ${String(cmd.colorMode)}`);
    if (cmd.palette.length > LIMITS.maxColors) fail(cmd.t, `palette exceeds ${LIMITS.maxColors} colors`);
    validatePaletteColors(cmd.t, cmd.palette);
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
      validatePaletteColors(cmd.t, cmd.colors);
      const before = [...s.palette.colors];
      s.palette.colors = normalizePalette(cmd.colors);
      return { inverse: { t: "palette.set", colors: before } };
    }

    case "palette.ramps": {
      for (const r of cmd.ramps)
        for (const i of r.indices)
          if (!Number.isInteger(i) || i < 0 || i >= s.palette.colors.length)
            fail(cmd.t, `ramp "${r.name}" uses missing index ${i}`);
      const before = clone(s.palette.ramps);
      s.palette.ramps = clone(cmd.ramps);
      return { inverse: { t: "palette.ramps", ramps: before } };
    }

    case "layer.add": {
      if (s.layers.length >= LIMITS.maxLayers) fail(cmd.t, `max ${LIMITS.maxLayers} layers`);
      if (findLayer(s, cmd.layer.id)) fail(cmd.t, `layer ${cmd.layer.id} already exists`);
      validateOpacity(cmd.t, cmd.layer.opacity);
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
      if (cmd.patch.opacity !== undefined) validateOpacity(cmd.t, cmd.patch.opacity);
      if (cmd.patch.kind !== undefined && cmd.patch.kind !== layer.kind) {
        if (layer.kind === "group" && s.layers.some((l) => l.parentId === cmd.id))
          fail(cmd.t, "cannot change kind of non-empty group");
        if (cmd.patch.kind === "group") {
          for (const cel of s.cels.values())
            if (cel.layerId === cmd.id && (cel.tiles.size > 0 || cel.linkedTo))
              fail(cmd.t, "cannot change layer with cels into a group");
        }
      }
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
      const restoredLayer = clone(layer);
      const needsUnlock = restoredLayer.locked || restoredLayer.alphaLock;
      if (needsUnlock) {
        restoredLayer.locked = false;
        restoredLayer.alphaLock = false;
      }
      const restore: Command[] = [{ t: "layer.add", layer: restoredLayer, index }];
      const removedCels: Cel[] = [];
      for (const [key, cel] of [...s.cels]) {
        if (cel.layerId !== cmd.id) continue;
        removedCels.push(cel);
        s.cels.delete(key);
      }
      restore.push(...restoreCelsInOrder(s, removedCels));
      if (needsUnlock) {
        restore.push({
          t: "layer.update",
          id: layer.id,
          patch: { locked: layer.locked, alphaLock: layer.alphaLock },
        });
      }
      if (s.rig && s.rig.parts.some((p) => p.layerId === cmd.id)) {
        const rigBefore = clone(s.rig);
        const removedPartIds = new Set(s.rig.parts.filter((p) => p.layerId === cmd.id).map((p) => p.id));
        s.rig.parts = s.rig.parts.filter((p) => !removedPartIds.has(p.id));
        for (const p of s.rig.parts) if (p.parentId && removedPartIds.has(p.parentId)) delete p.parentId;
        for (const framePoses of Object.values(s.rig.poses)) {
          for (const pid of removedPartIds) delete framePoses[pid];
        }
        if (s.rig.parts.length === 0) delete s.rig;
        restore.push({ t: "rig.set", rig: rigBefore });
      }
      s.layers.splice(index, 1);
      return { inverse: { t: "batch", label: "restore layer", cmds: restore } };
    }

    case "frame.add": {
      if (s.frames.length >= LIMITS.maxFrames) fail(cmd.t, `max ${LIMITS.maxFrames} frames`);
      if (s.frames.some((f) => f.id === cmd.frame.id)) fail(cmd.t, `frame ${cmd.frame.id} already exists`);
      validateDuration(cmd.t, cmd.frame.durationMs);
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
      if (cmd.patch.durationMs !== undefined) validateDuration(cmd.t, cmd.patch.durationMs);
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
      const removedCels: Cel[] = [];
      for (const [key, cel] of [...s.cels]) {
        if (cel.frameId !== cmd.id) continue;
        removedCels.push(cel);
        s.cels.delete(key);
      }
      const lockedLayers = new Map<string, { locked: boolean; alphaLock: boolean }>();
      for (const cel of removedCels) {
        const l = findLayer(s, cel.layerId);
        if (l && (l.locked || l.alphaLock) && !lockedLayers.has(l.id)) {
          lockedLayers.set(l.id, { locked: l.locked, alphaLock: l.alphaLock });
        }
      }
      for (const id of lockedLayers.keys()) {
        restore.push({ t: "layer.update", id, patch: { locked: false, alphaLock: false } });
      }
      restore.push(...restoreCelsInOrder(s, removedCels));
      for (const [id, flags] of lockedLayers) {
        restore.push({ t: "layer.update", id, patch: flags });
      }

      const oldTags = clone(s.tags);
      s.frames.splice(index, 1);
      s.tags = s.tags.filter((t) => {
        if (t.from > index) t.from--;
        if (t.to >= index) t.to--;
        return t.from <= t.to && t.to >= 0;
      });
      if (s.tags.length < oldTags.length) {
        for (const t of s.tags) restore.push({ t: "tag.remove", id: t.id });
      }
      for (const t of oldTags) restore.push({ t: "tag.set", tag: t });

      if (s.rig && cmd.id in s.rig.poses) {
        const rigBefore = clone(s.rig);
        delete s.rig.poses[cmd.id];
        restore.push({ t: "rig.set", rig: rigBefore });
      }
      if (s.slices.some((sl) => sl.frameId === cmd.id)) {
        const oldSlices = clone(s.slices);
        s.slices = s.slices.filter((sl) => sl.frameId !== cmd.id);
        for (const sl of s.slices) restore.push({ t: "slice.remove", id: sl.id });
        for (const sl of oldSlices) restore.push({ t: "slice.set", slice: sl });
      }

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
      if (layer.locked) fail(cmd.t, `layer ${layer.id} is locked`);
      if (!s.frames.some((f) => f.id === cmd.frameId)) fail(cmd.t, `frame ${cmd.frameId} not found`);
      const r = cmd.region;
      if (
        !Number.isInteger(r.x) || !Number.isInteger(r.y) || !Number.isInteger(r.w) || !Number.isInteger(r.h) ||
        r.w < 1 || r.h < 1 || r.x < 0 || r.y < 0 || r.x + r.w > s.width || r.y + r.h > s.height
      )
        fail(cmd.t, `region ${r.x},${r.y} ${r.w}x${r.h} is outside the ${s.width}x${s.height} sprite`);
      let data, mask;
      try {
        data = decodePixels(cmd.data, s.colorMode, r.w * r.h);
        mask = cmd.mask ? decodeMask(cmd.mask, r.w * r.h) : undefined;
      } catch (e) {
        fail(cmd.t, (e as Error).message);
      }
      if (s.colorMode === "indexed") {
        const maxIdx = s.palette.colors.length;
        for (let i = 0; i < data.length; i++) {
          if (mask && !mask[i]) continue;
          const v = data[i]!;
          if (v >= maxIdx) fail(cmd.t, `pixel index ${v} out of palette range 0..${maxIdx - 1}`);
        }
      }
      const cel = getOrCreateCel(s, cmd.layerId, cmd.frameId);
      const before = readRegion(s, cel, r);
      const owner = celOwnerKey(s, cmd.layerId, cmd.frameId);
      const [lid, fid] = splitKey(owner);
      if (layer.alphaLock) {
        const effData = allocPixels(s.colorMode, data.length);
        const effMask = new Uint8Array(data.length);
        for (let i = 0; i < data.length; i++) {
          if (mask && !mask[i]) continue;
          const oldV = before[i]!;
          const newV = data[i]!;
          if (s.colorMode === "indexed") {
            if (oldV === 0 || newV === 0) continue;
            effData[i] = newV;
            effMask[i] = 1;
          } else {
            const oldA = oldV & 0xff;
            const newA = newV & 0xff;
            if (oldA === 0 || newA === 0) continue;
            effData[i] = ((newV & 0xffffff00) | oldA) >>> 0;
            effMask[i] = 1;
          }
        }
        writeRegion(s, cel, r, effData, effMask);
        return {
          inverse: {
            t: "cel.patch",
            layerId: lid,
            frameId: fid,
            region: { ...r },
            data: encodePixels(before),
            mask: encodeMask(effMask),
          },
        };
      }
      writeRegion(s, cel, r, data, mask);
      return { inverse: { t: "cel.patch", layerId: lid, frameId: fid, region: { ...r }, data: encodePixels(before) } };
    }

    case "cel.clear": {
      const layer = mustLayer(s, cmd.t, cmd.layerId);
      if (layer.kind === "group") fail(cmd.t, "cannot clear a group layer");
      if (layer.locked) fail(cmd.t, `layer ${layer.id} is locked`);
      if (layer.alphaLock) fail(cmd.t, `layer ${layer.id} alpha is locked`);
      if (!s.frames.some((f) => f.id === cmd.frameId)) fail(cmd.t, `frame ${cmd.frameId} not found`);
      const cel = resolveCel(s, celKey(cmd.layerId, cmd.frameId));
      if (!cel) return { inverse: { t: "batch", label: "noop", cmds: [] } };
      const restore = celRestoreCommands(s, cel);
      cel.tiles.clear();
      return { inverse: { t: "batch", label: "restore cel", cmds: restore } };
    }

    case "cel.link": {
      const layer = mustLayer(s, cmd.t, cmd.layerId);
      if (layer.kind === "group") fail(cmd.t, "cannot link a group layer");
      if (layer.locked) fail(cmd.t, `layer ${layer.id} is locked`);
      if (!s.frames.some((f) => f.id === cmd.frameId)) fail(cmd.t, `frame ${cmd.frameId} not found`);
      const key = celKey(cmd.layerId, cmd.frameId);
      const existing = s.cels.get(key);
      if (cmd.to) {
        if (cmd.to === key) fail(cmd.t, "cannot link a cel to itself");
        if (!s.cels.has(cmd.to)) fail(cmd.t, `target cel ${cmd.to} not found`);
        // Detect cycles along the target's linkedTo chain.
        const seen = new Set<string>([key]);
        let cur: CelKey | undefined = cmd.to;
        while (cur) {
          if (seen.has(cur)) fail(cmd.t, "cannot create a linked-cel cycle");
          seen.add(cur);
          cur = s.cels.get(cur)?.linkedTo;
        }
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
        validateRig(s, cmd.t, cmd.rig);
        s.rig = clone(cmd.rig);
      } else delete s.rig;
      return { inverse: { t: "rig.set", rig: before } };
    }

    case "slice.set": {
      validateSlice(s, cmd.t, cmd.slice);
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

function celRestoreCommands(s: Sprite, cel: Cel, preserveEmpty = false): Command[] {
  if (cel.linkedTo) return [{ t: "cel.link", layerId: cel.layerId, frameId: cel.frameId, to: cel.linkedTo }];
  const region = celBounds(s, cel);
  if (!region) {
    if (!preserveEmpty) return [];
    return [{
      t: "cel.patch",
      layerId: cel.layerId,
      frameId: cel.frameId,
      region: { x: 0, y: 0, w: 1, h: 1 },
      data: encodePixels(allocPixels(s.colorMode, 1)),
    }];
  }
  return [{ t: "cel.patch", layerId: cel.layerId, frameId: cel.frameId, region, data: encodePixels(readRegion(s, cel, region)) }];
}

/**
 * Emit restore commands for a set of removed cels in topological order:
 * link targets are always restored before any cel linking to them, and empty
 * targets referenced by a link are preserved.
 */
function restoreCelsInOrder(s: Sprite, cels: Cel[]): Command[] {
  const byKey = new Map<CelKey, Cel>();
  const linkTargets = new Set<CelKey>();
  for (const cel of cels) {
    byKey.set(celKey(cel.layerId, cel.frameId), cel);
    if (cel.linkedTo) linkTargets.add(cel.linkedTo);
  }
  const ordered: Cel[] = [];
  const visited = new Set<CelKey>();
  const visit = (key: CelKey) => {
    if (visited.has(key)) return;
    visited.add(key);
    const cel = byKey.get(key);
    if (!cel) return;
    if (cel.linkedTo && byKey.has(cel.linkedTo)) visit(cel.linkedTo);
    ordered.push(cel);
  };
  for (const key of byKey.keys()) visit(key);
  const out: Command[] = [];
  for (const cel of ordered) {
    const key = celKey(cel.layerId, cel.frameId);
    out.push(...celRestoreCommands(s, cel, linkTargets.has(key)));
  }
  return out;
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

function validateOpacity(t: Command["t"], opacity: number) {
  if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) fail(t, "opacity must be 0..1");
}

function validateDuration(t: Command["t"], durationMs: number) {
  if (!Number.isInteger(durationMs) || durationMs < 1 || durationMs > 65535) fail(t, "durationMs must be 1..65535");
}

function validatePaletteColors(t: Command["t"], colors: number[]) {
  for (let i = 0; i < colors.length; i++) {
    const c = colors[i]!;
    if (!Number.isInteger(c)) fail(t, `palette color at ${i} must be a finite integer`);
  }
}

function validateTag(s: Sprite, tag: Tag) {
  if (!Number.isInteger(tag.from) || !Number.isInteger(tag.to) || !(tag.from >= 0 && tag.from <= tag.to && tag.to < s.frames.length))
    fail("tag.set", `range ${tag.from}..${tag.to} is outside 0..${s.frames.length - 1}`);
  if (tag.direction !== "forward" && tag.direction !== "reverse" && tag.direction !== "pingpong")
    fail("tag.set", `invalid tag direction ${String(tag.direction)}`);
}

function validateRig(s: Sprite, t: Command["t"], rig: Rig) {
  const partIds = new Set<string>();
  const parentOf = new Map<string, string | undefined>();
  for (const p of rig.parts) {
    if (!p.id) fail(t, "rig part id must be non-empty");
    if (partIds.has(p.id)) fail(t, `duplicate rig part id ${p.id}`);
    partIds.add(p.id);
    parentOf.set(p.id, p.parentId);
    mustLayer(s, t, p.layerId);
    if (!Array.isArray(p.pivot) || p.pivot.length !== 2 || !Number.isFinite(p.pivot[0]) || !Number.isFinite(p.pivot[1]))
      fail(t, `rig part ${p.id} has invalid pivot`);
  }
  for (const p of rig.parts) {
    if (p.parentId === undefined) continue;
    if (p.parentId === p.id) fail(t, `rig part ${p.id} cannot parent itself`);
    if (!partIds.has(p.parentId)) fail(t, `rig parent part ${p.parentId} not found`);
  }
  for (const p of rig.parts) {
    const seen = new Set<string>([p.id]);
    let cur = p.parentId;
    while (cur !== undefined) {
      if (seen.has(cur)) fail(t, `rig parts contain a cycle at ${cur}`);
      seen.add(cur);
      cur = parentOf.get(cur);
    }
  }
  for (const [fid, framePoses] of Object.entries(rig.poses)) {
    for (const [pid, pose] of Object.entries(framePoses)) {
      if (!Number.isFinite(pose.dx) || !Number.isFinite(pose.dy) || !Number.isFinite(pose.rot))
        fail(t, `rig pose ${fid}/${pid} has non-finite transform`);
    }
  }
}

function validateSlice(s: Sprite, t: Command["t"], slice: Slice) {
  if (!slice.id) fail(t, "slice id must be non-empty");
  if (slice.kind !== "pivot" && slice.kind !== "hitbox" && slice.kind !== "nine")
    fail(t, `invalid slice kind ${String(slice.kind)}`);
  const r = slice.rect;
  if (!r || !Number.isInteger(r.x) || !Number.isInteger(r.y) || !Number.isInteger(r.w) || !Number.isInteger(r.h) || r.w < 1 || r.h < 1)
    fail(t, "slice rect must have integer coordinates and positive width/height");
  if (slice.frameId !== undefined && !s.frames.some((f) => f.id === slice.frameId))
    fail(t, `frame ${slice.frameId} not found`);
}

function checkIndex(t: Command["t"], index: number, size: number) {
  if (!Number.isInteger(index) || index < 0 || index >= size) fail(t, `index ${index} out of range 0..${size - 1}`);
}

function fail(t: Command["t"], message: string): never {
  throw new CommandError(t, message);
}
