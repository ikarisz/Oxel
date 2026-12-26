import { bakeRigFrame, clone, SUBPIXEL_MAX_ROT, makeLayer, newId, shiftGrid, worldPose, type Command, type Grid, type PartPose, type Rig, type RigPart } from "@oxel/core";
import { z } from "zod";
import {
  color,
  ColorValue,
  commitGrids,
  drawableLayer,
  emptyGrid,
  frame,
  frameIndex,
  frameList,
  FrameRef,
  FramesRef,
  layer,
  LayerRef,
  PointSchema,
  readGrid,
  RegionSchema,
  resolveSingleFrame,
  sprite,
} from "../helpers";
import { defineTool, ok, text, ToolError } from "../registry";

const PoseSchema = z.object({
  dx: z.number().int().default(0),
  dy: z.number().int().default(0),
  rot: z.number().default(0),
  flipX: z.boolean().optional(),
  hidden: z.boolean().optional().describe("Do not draw this part (and its children) on these frames: props before pickup / after drop"),
});

export const rigDefine = defineTool({
  name: "rig_define",
  group: "animation",
  description:
    "Define a cutout rig: each part is a layer drawn ONCE on the rest frame, with a pivot (joint, in sprite pixels) and optional parent part (e.g. head→torso, forearm→upper arm). Replaces any existing rig. Rejects duplicate names, self-parenting, and cycles. Then pose parts per frame (rig_pose / motion_template) and rig_bake.",
  input: z.object({
    parts: z.array(z.object({ name: z.string().min(1), layer: LayerRef, pivot: PointSchema, parent: z.string().optional() })).min(1).max(32),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const seenNames = new Set<string>();
    const parts: RigPart[] = [];
    for (const p of i.parts) {
      if (seenNames.has(p.name)) throw new ToolError(`Duplicate rig part name "${p.name}".`);
      seenNames.add(p.name);
      const l = layer(s, p.layer);
      if (l.kind === "group") throw new ToolError(`Rig part "${p.name}" must be a raster layer.`);
      parts.push({ id: newId("prt"), name: p.name, layerId: l.id, pivot: [Math.round(p.pivot[0]), Math.round(p.pivot[1])] });
    }
    i.parts.forEach((p, n) => {
      if (!p.parent) return;
      if (p.parent === p.name) throw new ToolError(`Rig part "${p.name}" cannot be its own parent.`);
      const parent = parts.find((x) => x.name === p.parent);
      if (!parent) throw new ToolError(`Parent "${p.parent}" of "${p.name}" is not a part.`);
      parts[n]!.parentId = parent.id;
    });
    // Cycle detection across all parts
    const byId = new Map(parts.map((p) => [p.id, p]));
    for (const part of parts) {
      const visited = new Set<string>([part.id]);
      let cur = part.parentId;
      while (cur) {
        if (visited.has(cur)) throw new ToolError(`Cycle detected in rig parent hierarchy involving "${part.name}".`);
        visited.add(cur);
        cur = byId.get(cur)?.parentId;
      }
    }
    host.apply([{ t: "rig.set", rig: { parts, poses: {} } }], "define rig");
    return ok(text(`Rig: ${parts.map((p) => `${p.name}(${p.id}) pivot ${p.pivot.join(",")}${p.parentId ? ` ← ${parts.find((x) => x.id === p.parentId)!.name}` : ""}`).join("; ")}`));
  },
});

function rigOf(host: Parameters<typeof sprite>[0]): Rig {
  const r = sprite(host).rig;
  if (!r) throw new ToolError("No rig. Call rig_define first.");
  return r;
}
const partByName = (rig: Rig, n: string) => {
  const p = rig.parts.find((x) => x.name === n || x.id === n);
  if (!p) throw new ToolError(`Rig part "${n}" not found. Parts: ${rig.parts.map((x) => x.name).join(", ")}`);
  return p;
};

export const rigPose = defineTool({
  name: "rig_pose",
  group: "animation",
  description: "Set part poses (dx,dy offset in px; rot in degrees, positive = clockwise; flipX) on frames. Poses are relative to the rest drawing and inherited by child parts.",
  input: z.object({ frames: z.array(FrameRef).min(1), poses: z.record(z.string(), PoseSchema), merge: z.boolean().default(true) }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const rig = clone(rigOf(host));
    for (const fr of i.frames) {
      const f = frame(s, fr);
      const cur = i.merge ? { ...(rig.poses[f.id] ?? {}) } : {};
      for (const [name, pose] of Object.entries(i.poses)) cur[partByName(rig, name).id] = pose as PartPose;
      rig.poses[f.id] = cur;
    }
    host.apply([{ t: "rig.set", rig }], "pose rig");
    return ok(text(`Posed ${Object.keys(i.poses).length} part(s) on ${i.frames.length} frame(s). Call rig_bake to render.`));
  },
});

/** Measure opaque pixel count, perimeter, and bbox of a grid for edge-aware pixel-boil detection. */
function partMetrics(g: Grid, w: number, h: number): { area: number; perimeter: number; bw: number; bh: number } {
  let area = 0, perimeter = 0, x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!g[y * w + x]) continue;
      area++;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      const edge =
        x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
        !g[y * w + (x - 1)] || !g[y * w + (x + 1)] || !g[(y - 1) * w + x] || !g[(y + 1) * w + x];
      if (edge) perimeter++;
    }
  }
  return { area, perimeter, bw: x1 >= 0 ? x1 - x0 + 1 : 0, bh: y1 >= 0 ? y1 - y0 + 1 : 0 };
}

export const rigBake = defineTool({
  name: "rig_bake",
  group: "animation",
  description:
    "Render rig poses into pixels: for each target frame, each part layer gets its rest-frame drawing moved/rotated (RotSprite quality). Optional `tag` filters to a tag's frames. Optional `groundLock:true` aligns each frame's lowest opaque pixel to the rest frame's baseline. antiBoil:\"subpixel\" keeps parts turned 6° or less crisp (silhouette unchanged, shading shifts instead): use it for idles, shields and emblems. Warns on pixel boil for both large parts and thin/detailed props (<300px).",
  input: z.object({
    restFrame: FrameRef.default(0),
    frames: z.union([z.literal("all"), z.array(FrameRef)]).default("all"),
    tag: z.string().optional().describe("Bake only frames inside this tag"),
    groundLock: z.boolean().optional().describe("Shift baked parts vertically so each frame's lowest pixel aligns with the rest frame's baseline"),
    antiBoil: z.enum(["none", "subpixel"]).default("none"),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const rig = clone(rigOf(host));
    const subpixel = i.antiBoil === "subpixel" ? s.palette.ramps : undefined;
    if (subpixel && s.colorMode !== "indexed") throw new ToolError('antiBoil "subpixel" works on indexed sprites (ramps are palette indices).');
    const rest = frame(s, i.restFrame);
    let targets = frameList(s, i.frames);
    if (i.tag) {
      const t = s.tags.find((x) => x.name === i.tag || x.id === i.tag);
      if (!t) throw new ToolError(`Tag "${i.tag}" not found.`);
      targets = Array.from({ length: t.to - t.from + 1 }, (_, k) => s.frames[t.from + k]!).filter(Boolean);
    }
    targets = targets.filter((f) => f.id !== rest.id);

    const restLow = i.groundLock
      ? lowestY(bakeRigFrame(s, { parts: rig.parts, poses: {} }, rest.id, rest.id).map((b) => b.grid), s.width)
      : -1;

    let regrounded = false;
    const baked = targets.map((f) => {
      let parts = bakeRigFrame(s, rig, rest.id, f.id, subpixel);
      if (i.groundLock && restLow >= 0) {
        const low = lowestY(parts.map((p) => p.grid), s.width);
        if (low >= 0) {
          const dy = restLow - low;
          if (dy !== 0) {
            // Keep the poses in step with the pixels so anything pinned to a part (follow_chain) lands on it.
            const poses = (rig.poses[f.id] ??= {});
            for (const root of rig.parts.filter((p) => !p.parentId)) {
              const cur = poses[root.id] ?? { dx: 0, dy: 0, rot: 0 };
              poses[root.id] = { ...cur, dy: cur.dy + dy };
            }
            regrounded = true;
            parts = parts.map((p) => ({ ...p, grid: shiftGrid(p.grid, s.width, s.height, 0, dy) }));
          }
        }
      }
      return { f, parts };
    });

    const edits = baked.flatMap(({ f, parts }) =>
      parts.map((p) => ({ layer: layer(s, p.layerId), frameId: f.id, before: readGrid(s, p.layerId, f.id), after: p.grid as Grid })),
    );
    const out = commitGrids(host, "bake rig", edits, false, regrounded ? { preCmds: [{ t: "rig.set", rig }] } : undefined);

    // Pixel boil detection: big parts AND thin/high-edge-ratio props (<300px) with small changing angles.
    const boil = new Map<string, { angles: number[]; thin: boolean }>();
    const tagOf = (f: (typeof targets)[number]) => {
      const ix = frameIndex(s, f);
      return s.tags.find((t) => ix >= t.from && ix <= t.to)?.id ?? `f${ix}`;
    };
    const tags = targets.map(tagOf);

    for (const p of rig.parts) {
      const m = partMetrics(readGrid(s, p.layerId, rest.id), s.width, s.height);
      if (m.area === 0) continue;
      const isBig = m.area >= 300;
      const isThinProp =
        !isBig &&
        m.area >= 8 &&
        ((m.perimeter / m.area >= 0.65 && Math.max(m.bw, m.bh) >= 6) ||
          (Math.min(m.bw, m.bh) <= 5 && Math.max(m.bw, m.bh) >= 8));
      if (!isBig && !isThinProp) continue;

      const rot = targets.map((f) => Math.round(worldPose(rig, f.id, p.id).rot));
      const small = (a: number) => a !== 0 && !(subpixel && Math.abs(a) <= SUBPIXEL_MAX_ROT) && Math.abs(a) < (isThinProp ? 18 : 12);
      const bad = rot.filter((a, k) => k > 0 && tags[k] === tags[k - 1] && small(a) && small(rot[k - 1]!) && a !== rot[k - 1]);
      // One small step on the way to a bigger pose is motion; a thin part boils when it keeps changing.
      if (bad.length > (isThinProp ? 1 : 0)) boil.set(p.name, { angles: [...new Set(bad)], thin: isThinProp });
    }
    const warn = [...boil].map(([n, info]) =>
      info.thin
        ? `"${n}" is a thin/detailed prop rotated by small changing angles (${info.angles.join(",")}°) → RotSprite can notch/boil thin edges. Prefer whole-pixel dx/dy, armed:true damping, constant angle, or hand-touched pixels.`
        : `"${n}" rotates by small changing angles (${info.angles.join(",")}°) → its pixels will shimmer between frames (pixel boil). Move big parts by whole pixels (dx/dy) and rotate only small parts, or keep one constant angle.`,
    );
    return ok(text(`Baked ${rig.parts.length} parts into ${targets.length} frame(s)${i.groundLock ? " (groundLocked)" : ""}.${warn.length ? `\nWARNING: ${warn.join(" ")}` : ""}`), ...out);
  },
});

// ---------- motion templates ----------

type Role = "body" | "head" | "armF" | "armB" | "legF" | "legB" | "shinF" | "shinB" | "weapon" | "cape" | "tail" | "earF" | "earB" | "item";
const ROLES: Role[] = ["body", "head", "armF", "armB", "legF", "legB", "shinF", "shinB", "weapon", "cape", "tail", "earF", "earB", "item"];
const CANON_TEMPLATES = [
  "run8",
  "walk8",
  "idle4",
  "hop6",
  "waddle8",
  "dash8",
  "pickup8",
  "carry8",
  "cast8",
  "gallop8",
  "attack6",
  "hurt4",
  "death6",
  "jump6",
] as const;
const TEMPLATE_ALIASES = ["attack", "hurt", "death", "jump"] as const;
const ALL_TEMPLATE_NAMES = [...CANON_TEMPLATES, ...TEMPLATE_ALIASES] as const;
type Template = (typeof CANON_TEMPLATES)[number];
type TemplateInput = (typeof ALL_TEMPLATE_NAMES)[number];

function normalizeTemplate(t: TemplateInput): Template {
  switch (t) {
    case "attack": return "attack6";
    case "hurt": return "hurt4";
    case "death": return "death6";
    case "jump": return "jump6";
    default: return t;
  }
}

const FRAMES: Record<Template, number> = {
  run8: 8, walk8: 8, idle4: 4, hop6: 6, waddle8: 8, dash8: 8, pickup8: 8, carry8: 8, cast8: 8, gallop8: 8,
  attack6: 6, hurt4: 4, death6: 6, jump6: 6,
};
const DEFAULT_MS: Record<Template, number> = {
  run8: 80, walk8: 110, idle4: 180, hop6: 90, waddle8: 110, dash8: 60, pickup8: 110, carry8: 120, cast8: 100, gallop8: 60,
  attack6: 90, hurt4: 90, death6: 110, jump6: 90,
};
/** Per-frame durations where timing carries the action (holds on key poses, fast on impacts). */
const TIMING: Partial<Record<Template, number[]>> = {
  hop6: [120, 70, 90, 90, 70, 120],
  pickup8: [120, 90, 90, 160, 90, 90, 110, 200],
  cast8: [160, 80, 80, 80, 60, 140, 140, 200],
  attack6: [120, 100, 55, 70, 110, 120],
  hurt4: [60, 90, 110, 100],
  death6: [80, 90, 80, 95, 130, 240],
  jump6: [110, 70, 90, 100, 75, 120],
};

const HOP_DY = [1, -2, -4, -3, 0, 1];
const HOLD = { armF: -70, armB: -60 };
const PICKUP = [
  [0, 0, -5, 0], [1, 12, -25, -5], [2, 22, -50, -10], [2, 22, -55, -10],
  [1, 12, -75, -40], [0, 0, -100, -80], [-1, 0, HOLD.armF - 10, HOLD.armB - 10], [0, 0, HOLD.armF, HOLD.armB],
] as const;
const CAST = [
  [-1, 1, 0, 25], [-2, 1, 0, 30], [0, 1, 0, 30], [-2, 1, 0, 30],
  [1, 0, 6, -80], [1, 0, 6, -85], [1, 0, 6, -80], [0, 0, 0, -15],
] as const;
/** attack6 keys: body dx, dy, rot, armF rot, armB rot, weapon rot, legF rot, legB rot */
const ATTACK = [
  [-1, 1, -8, -45, 20, -25, 10, -12],   // anticipation wind-up
  [-2, 1, -12, -70, 28, -35, 14, -16],  // full cocked back
  [2, 0, 10, 48, -28, 35, -24, 22],     // fast strike slash
  [3, 1, 14, 72, -35, 42, -28, 26],     // impact follow-through
  [1, 0, 6, 36, -16, 18, -12, 10],      // hold & ease back
  [0, 0, 0, 6, -4, 0, 0, 0],            // recover to ready stance
] as const;
/** hurt4 keys: body dx, dy, rot, head rot, armF rot, armB rot */
const HURT = [
  [-2, 0, -12, -16, -28, -22],          // sharp impact recoil
  [-3, 1, -16, -20, -34, -26],          // peak stagger
  [-1, 1, -8, -10, -16, -12],           // regain balance
  [0, 0, -2, -2, -4, -2],               // return to stance
] as const;
/** death6 keys: body dx, dy, rot, head rot, armF rot, armB rot, legF rot, legB rot */
const DEATH = [
  [-1, 0, -14, -18, -22, -18, 8, -8],   // initial hit stagger
  [-2, 1, -28, -26, -30, -24, 16, -10], // knees buckle
  [-3, 3, -50, -32, -20, -12, 24, 6],   // toppling
  [-4, 5, -72, -24, 10, 18, 28, 18],    // hitting ground
  [-4, 6, -84, -12, 22, 26, 22, 16],    // bounce settle
  [-4, 6, -86, -8, 26, 30, 20, 15],     // motionless on ground
] as const;
/** jump6 keys: body dx, dy, rot, armF rot, armB rot, legF rot, legB rot, shinF rot, shinB rot */
const JUMP = [
  [0, 2, 6, 24, 18, -28, 22, 34, 28],   // anticipation crouch
  [0, -2, -4, -36, -28, 12, -18, 10, 24], // takeoff push
  [0, -5, -2, -50, -38, -22, 18, 42, 36], // rising
  [0, -6, 0, -42, -32, -16, 16, 36, 32],  // apex hang
  [0, -2, 4, -24, -18, -10, 12, 16, 14],  // falling
  [0, 1, 5, 14, 10, -20, 16, 24, 20],     // landing squash
] as const;

export interface TemplatePoseOptions {
  amp?: number;
  armed?: boolean;
}

/** Pose for a role at phase p (0..1) of a cycle. Facing right; positive rot = clockwise (y down). */
export function templatePose(template: Template, role: Role, p: number, ampOrOpts: number | TemplatePoseOptions = 1): PartPose {
  const amp = typeof ampOrOpts === "number" ? ampOrOpts : (ampOrOpts.amp ?? 1);
  const armed = typeof ampOrOpts === "number" ? false : Boolean(ampOrOpts.armed);
  const a = p * Math.PI * 2;
  const r = (v: number) => Math.round(v * amp);
  const still: PartPose = { dx: 0, dy: 0, rot: 0 };

  if (template === "idle4") {
    const breathe = Math.round((1 - Math.cos(a)) / 2);
    switch (role) {
      case "body": return { dx: 0, dy: breathe, rot: 0 };
      case "armF": case "armB": return { dx: 0, dy: 0, rot: r((armed ? 1.5 : 3) * Math.sin(a)) };
      case "weapon": return { dx: 0, dy: 0, rot: armed ? r(-1.5 * Math.sin(a)) : 0 };
      case "cape": return { dx: 0, dy: 0, rot: r(4 * Math.sin(a)) };
      case "tail": return { dx: 0, dy: 0, rot: r(6 * Math.sin(a)) };
      case "earF": return { dx: 0, dy: 0, rot: r(-3 * Math.sin(a - 0.8)) };
      case "earB": return { dx: 0, dy: 0, rot: r(-3 * Math.sin(a - 1.2)) };
      default: return still;
    }
  }
  if (template === "hop6") {
    const k = Math.round(p * 6) % 6;
    const vy = HOP_DY[(k + 1) % 6]! - HOP_DY[(k + 5) % 6]!;
    const air = k === 2 || k === 3;
    switch (role) {
      case "body": return { dx: 0, dy: Math.round(HOP_DY[k]! * amp), rot: 0 };
      case "earF": case "earB": return { dx: 0, dy: 0, rot: r(Math.max(-14, Math.min(14, 3 * vy))) };
      case "tail": case "cape": return { dx: 0, dy: 0, rot: r(Math.max(-16, Math.min(16, -4 * vy))) };
      case "armF": return { dx: 0, dy: 0, rot: air ? r(armed ? -12 : -35) : k === 1 ? r(armed ? -6 : -15) : 0 };
      case "armB": return { dx: 0, dy: 0, rot: air ? r(-25) : k === 1 ? r(-10) : 0 };
      case "legF": return { dx: 0, dy: 0, rot: air ? r(-18) : 0 };
      case "legB": return { dx: 0, dy: 0, rot: air ? r(18) : 0 };
      default: return still;
    }
  }
  if (template === "jump6") {
    const k = Math.round(p * 6) % 6;
    const [dx, dy, brot, aF, aB, lF, lB, sF, sB] = JUMP[k]!;
    switch (role) {
      case "body": return { dx: Math.round(dx * amp), dy: Math.round(dy * amp), rot: r(brot) };
      case "head": return { dx: 0, dy: 0, rot: r(-brot * 0.5) };
      case "armF": return { dx: 0, dy: 0, rot: r(armed ? aF * 0.35 : aF) };
      case "armB": return { dx: 0, dy: 0, rot: r(aB) };
      case "weapon": return { dx: 0, dy: 0, rot: armed ? r(-aF * 0.2) : 0 };
      case "legF": return { dx: 0, dy: 0, rot: r(lF) };
      case "legB": return { dx: 0, dy: 0, rot: r(lB) };
      case "shinF": return { dx: 0, dy: 0, rot: r(sF) };
      case "shinB": return { dx: 0, dy: 0, rot: r(sB) };
      case "cape": case "tail": return { dx: 0, dy: 0, rot: r(k >= 2 && k <= 4 ? 18 : -6) };
      case "earF": case "earB": return { dx: 0, dy: 0, rot: r(k === 1 || k === 2 ? -12 : k === 4 ? 10 : 0) };
      default: return still;
    }
  }
  if (template === "attack6") {
    const k = Math.round(p * 6) % 6;
    const [dx, dy, brot, aF, aB, wrot, lF, lB] = ATTACK[k]!;
    switch (role) {
      case "body": return { dx: Math.round(dx * amp), dy: Math.round(dy * amp), rot: r(brot) };
      case "head": return { dx: 0, dy: 0, rot: r(-brot * 0.4) };
      case "armF": return { dx: 0, dy: 0, rot: r(aF) };
      case "armB": return { dx: 0, dy: 0, rot: r(aB) };
      case "weapon": return { dx: 0, dy: 0, rot: r(wrot) };
      case "legF": return { dx: 0, dy: 0, rot: r(lF) };
      case "legB": return { dx: 0, dy: 0, rot: r(lB) };
      case "cape": case "tail": return { dx: 0, dy: 0, rot: r(k === 2 || k === 3 ? 22 : k <= 1 ? -10 : 6) };
      case "earF": case "earB": return { dx: 0, dy: 0, rot: r(k === 2 || k === 3 ? -12 : 4) };
      default: return still;
    }
  }
  if (template === "hurt4") {
    const k = Math.round(p * 4) % 4;
    const [dx, dy, brot, hrot, aF, aB] = HURT[k]!;
    switch (role) {
      case "body": return { dx: Math.round(dx * amp), dy: Math.round(dy * amp), rot: r(brot) };
      case "head": return { dx: 0, dy: 0, rot: r(hrot) };
      case "armF": return { dx: 0, dy: 0, rot: r(armed ? aF * 0.45 : aF) };
      case "armB": return { dx: 0, dy: 0, rot: r(aB) };
      case "weapon": return { dx: 0, dy: 0, rot: r(-8) };
      case "cape": case "tail": return { dx: 0, dy: 0, rot: r(k <= 1 ? -14 : 6) };
      case "earF": case "earB": return { dx: 0, dy: 0, rot: r(k <= 1 ? -16 : -4) };
      default: return still;
    }
  }
  if (template === "death6") {
    const k = Math.round(p * 6) % 6;
    const [dx, dy, brot, hrot, aF, aB, lF, lB] = DEATH[k]!;
    switch (role) {
      case "body": return { dx: Math.round(dx * amp), dy: Math.round(dy * amp), rot: r(brot) };
      case "head": return { dx: 0, dy: 0, rot: r(hrot) };
      case "armF": return { dx: 0, dy: 0, rot: r(aF) };
      case "armB": return { dx: 0, dy: 0, rot: r(aB) };
      case "weapon": return { dx: 0, dy: 0, rot: r(k >= 3 ? 18 : 0) };
      case "legF": return { dx: 0, dy: 0, rot: r(lF) };
      case "legB": return { dx: 0, dy: 0, rot: r(lB) };
      case "cape": case "tail": return { dx: 0, dy: 0, rot: r(k >= 3 ? 14 : -10) };
      default: return still;
    }
  }
  if (template === "waddle8" || template === "carry8" || template === "dash8") {
    const k = Math.round(p * 8) % 8;
    const dash = template === "dash8", carry = template === "carry8";
    const bob = dash ? [0, -1, -2, -1, 0, -1, -2, -1] : [1, 0, -1, 0, 1, 0, -1, 0];
    const lift = (ph: number) => Math.max(0, Math.sin(ph));
    switch (role) {
      case "body": return { dx: dash ? 0 : Math.round(Math.sin(a) * amp), dy: Math.round(bob[k]! * amp), rot: dash ? r(8) : 0 };
      case "legF": return { dx: Math.round((dash ? 2 : 1) * Math.cos(a) * amp), dy: -Math.round((dash ? 3 : 2) * lift(a) * amp), rot: 0 };
      case "legB": return { dx: -Math.round((dash ? 2 : 1) * Math.cos(a) * amp), dy: -Math.round((dash ? 3 : 2) * lift(a + Math.PI) * amp), rot: 0 };
      case "armF": return { dx: 0, dy: 0, rot: carry ? HOLD.armF + r(3 * Math.sin(a)) : dash ? r(35 + 15 * Math.sin(a)) : r((armed ? 6 : 14) * Math.sin(a)) };
      case "armB": return { dx: 0, dy: 0, rot: carry ? HOLD.armB + r(3 * Math.sin(a)) : dash ? r(35 - 15 * Math.sin(a)) : r(-14 * Math.sin(a)) };
      case "earF": case "earB": return { dx: 0, dy: 0, rot: dash ? r(-16 - 4 * Math.sin(a * 2)) : r(-4 * Math.sin(a * 2 - 0.8)) };
      case "tail": case "cape": return { dx: 0, dy: 0, rot: dash ? r(-12 + 6 * Math.sin(a * 2)) : r(6 * Math.sin(a)) };
      case "item": return carry ? { ...still, rot: -(HOLD.armF + r(3 * Math.sin(a))) } : { ...still, hidden: true };
      default: return still;
    }
  }
  if (template === "pickup8") {
    const k = Math.round(p * 8) % 8;
    const [dy, rot, aF, aB] = PICKUP[k]!;
    switch (role) {
      case "body": return { dx: 0, dy: Math.round(dy * amp), rot: r(rot) };
      case "armF": return { dx: 0, dy: 0, rot: r(aF) };
      case "armB": return { dx: 0, dy: 0, rot: r(aB) };
      case "earF": case "earB": return { dx: 0, dy: 0, rot: k === 6 ? r(-6) : k >= 1 && k <= 3 ? r(5) : 0 };
      case "tail": return { dx: 0, dy: 0, rot: r(-rot * 0.6) };
      case "item": return { ...still, rot: -r(aF) - r(rot), ...(k < 3 ? { hidden: true } : {}) };
      default: return still;
    }
  }
  if (template === "cast8") {
    const k = Math.round(p * 8) % 8;
    const [dx, dy, rot, arm] = CAST[k]!;
    switch (role) {
      case "body": return { dx, dy, rot: r(rot) };
      case "armF": return { dx: 0, dy: 0, rot: r(arm) };
      case "armB": return { dx: 0, dy: 0, rot: r(arm * 0.8) };
      case "earF": case "earB": return { dx: 0, dy: 0, rot: k >= 1 && k <= 3 ? r(k % 2 ? 6 : -4) : k >= 4 && k <= 6 ? r(-12) : 0 };
      case "tail": return { dx: 0, dy: 0, rot: k >= 1 && k <= 3 ? r(10) : k >= 4 && k <= 6 ? r(-14) : 0 };
      case "item": return { ...still, hidden: true };
      default: return still;
    }
  }
  if (template === "gallop8") {
    const A = 42;
    switch (role) {
      case "armF": return { dx: 0, dy: 0, rot: r(-A * Math.cos(a)) };
      case "armB": return { dx: 0, dy: 0, rot: r(-A * Math.cos(a - 0.6)) };
      case "legF": return { dx: 0, dy: 0, rot: r(A * Math.cos(a)) };
      case "legB": return { dx: 0, dy: 0, rot: r(A * Math.cos(a - 0.6)) };
      case "earF": case "earB": return { dx: 0, dy: 0, rot: r(-22 - 5 * Math.sin(a * 2)) };
      case "tail": case "cape": return { dx: 0, dy: 0, rot: r(10 * Math.sin(a - 1)) };
      case "item": return { ...still, hidden: true };
      default: return still;
    }
  }
  // run8 / walk8
  const run = template === "run8";
  const thigh = run ? 40 : 24;
  // When armed (holding sword/staff/shield), damp armF swing so weapons never flail/clip the top of the canvas.
  const armFSwing = armed ? (run ? 14 : 7) : (run ? 50 : 22);
  const armBSwing = armed ? (run ? 24 : 12) : (run ? 50 : 22);
  const knee = run ? 85 : 35;
  const bob = run ? [0, 1, 0, -1, 0, 1, 0, -1] : [0, 1, 0, 0, 0, 1, 0, 0];
  const k = Math.round(p * 8) % 8;
  switch (role) {
    case "body": return { dx: 0, dy: Math.round(bob[k]! * amp), rot: run ? 6 : 2 };
    case "head": return { dx: 0, dy: 0, rot: run ? -4 : -1 };
    case "legF": return { dx: 0, dy: 0, rot: r(-thigh * Math.cos(a)) };
    case "legB": return { dx: 0, dy: 0, rot: r(thigh * Math.cos(a)) };
    case "shinF": return { dx: 0, dy: 0, rot: r(knee * Math.max(0, -Math.sin(a)) + (run ? 10 : 4)) };
    case "shinB": return { dx: 0, dy: 0, rot: r(knee * Math.max(0, Math.sin(a)) + (run ? 10 : 4)) };
    case "armF": return { dx: 0, dy: 0, rot: r(armFSwing * Math.cos(a)) };
    case "armB": return { dx: 0, dy: 0, rot: r(-armBSwing * Math.cos(a)) };
    case "weapon": return { dx: 0, dy: 0, rot: armed ? r(-armFSwing * 0.45 * Math.cos(a)) : 0 };
    case "cape": return { dx: 0, dy: 0, rot: r((run ? 18 : 8) + 6 * Math.sin(a * 2)) };
    case "tail": return { dx: 0, dy: 0, rot: r((run ? 12 : 5) + 8 * Math.sin(a * 2)) };
    case "earF": case "earB": return { dx: 0, dy: 0, rot: r((run ? -8 : -3) - 4 * Math.sin(a * 2)) };
    case "item": return still;
  }
}

export const motionTemplate = defineTool({
  name: "motion_template",
  group: "animation",
  description:
    "Apply a ready-made motion to rig parts in ONE atomic undo group. Side-view bipeds (must face right): run8, walk8, attack6 (or attack), hurt4 (or hurt), death6 (or death), jump6 (or jump). Four-legged: gallop8. Any view: idle4, hop6, waddle8, dash8, pickup8, carry8, cast8. Pass armed:true (auto-enabled when weapon is mapped) to damp arm swing on walk8/run8 so held weapons never clip the canvas top. groundLock defaults true for run8/walk8/gallop8 and is honored whenever explicitly set on any template. Keep startFrame ≥ 1 so frame 0 stays the rest model. Then call rig_bake.",
  input: z.object({
    template: z.enum(ALL_TEMPLATE_NAMES),
    parts: z.partialRecord(z.enum(ROLES as [Role, ...Role[]]), z.string()),
    startFrame: z.number().int().min(0).default(1).describe("First frame of the cycle. Keep frame 0 as rest drawing (startFrame >= 1)."),
    amplitude: z.number().min(0.2).max(2).default(1),
    durationMs: z.number().int().min(10).max(1000).optional(),
    tag: z.string().optional(),
    groundLock: z.boolean().optional(),
    armed: z.boolean().optional().describe("Damp arm swing and stabilize weapon on walk8/run8/idle4 (defaults true when parts.weapon is mapped)"),
    hold: z.boolean().optional().describe("true: arms hold item upright in front on top of this template; false: item hidden"),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const rig0 = rigOf(host);
    const tpl = normalizeTemplate(i.template);
    const n = FRAMES[tpl];
    const dur = i.durationMs ?? DEFAULT_MS[tpl];

    // Validate ALL part references BEFORE creating frames or mutating anything!
    const rig = clone(rig0);
    const mapped = Object.entries(i.parts)
      .filter(([, name]) => Boolean(name))
      .map(([role, name]) => ({ role: role as Role, part: partByName(rig, name as string) }));

    const armed = i.armed ?? mapped.some((m) => m.role === "weapon");

    // Pre-allocate any needed frame IDs so everything commits in ONE atomic host.apply() batch!
    const need = Math.max(0, i.startFrame + n - s.frames.length);
    const newFrameIds = Array.from({ length: need }, () => newId("frm"));
    const cmds: Command[] = newFrameIds.map((id, k) => ({
      t: "frame.add",
      frame: { id, durationMs: dur },
      index: s.frames.length + k,
      copyFrom: s.frames[0]!.id,
    }));

    const fids: string[] = [];
    for (let k = 0; k < n; k++) {
      const idx = i.startFrame + k;
      const fid = idx < s.frames.length ? s.frames[idx]!.id : newFrameIds[idx - s.frames.length]!;
      fids.push(fid);
      const poses: Record<string, PartPose> = { ...(rig.poses[fid] ?? {}) };
      for (const { role, part } of mapped) {
        const pose = templatePose(tpl, role, k / n, { amp: i.amplitude, armed });
        if (part.parentId) pose.dy = role === "body" ? pose.dy : 0;
        poses[part.id] = pose;
      }
      rig.poses[fid] = poses;
      if (i.hold !== undefined) {
        const get = (role: Role) => mapped.find((m) => m.role === role)?.part;
        const [aF, aB, item] = [get("armF"), get("armB"), get("item")];
        const wob = Math.round(2 * Math.sin((k / n) * Math.PI * 4));
        if (i.hold) {
          if (aF) poses[aF.id] = { ...(poses[aF.id] ?? { dx: 0, dy: 0, rot: 0 }), rot: HOLD.armF + wob };
          if (aB) poses[aB.id] = { ...(poses[aB.id] ?? { dx: 0, dy: 0, rot: 0 }), rot: HOLD.armB + wob };
        }
        if (item) {
          const parentRot = item.parentId ? worldPose(rig, fid, item.parentId).rot : 0;
          poses[item.id] = { dx: 0, dy: 0, rot: -parentRot, ...(i.hold ? {} : { hidden: true }) };
        }
      }
    }

    const defaultGround = tpl === "run8" || tpl === "walk8" || tpl === "gallop8";
    const doGround = i.groundLock ?? defaultGround;
    if (doGround) {
      groundLock(s, rig, fids, (k) => (tpl === "run8" ? (k % 4 === 3 ? 1 : 0) : tpl === "gallop8" ? (k === 0 ? 2 : k === 4 ? 1 : 0) : 0));
    }

    cmds.push({ t: "rig.set", rig });
    const durs: number[] = [];
    fids.forEach((id, k) => {
      const ms = !i.durationMs && TIMING[tpl] ? TIMING[tpl]![k]! : dur;
      durs.push(ms);
      cmds.push({ t: "frame.update", id, patch: { durationMs: ms } });
    });
    const tagName = i.tag ?? tpl.replace(/\d+$/, "");
    const existing = s.tags.find((t) => t.name === tagName);
    cmds.push({ t: "tag.set", tag: { id: existing?.id ?? newId("tag"), name: tagName, from: i.startFrame, to: i.startFrame + n - 1, direction: "forward" } });

    host.apply(cmds, `template ${tpl}`);

    const unmapped = rig.parts.filter((p) => !mapped.some((m) => m.part.id === p.id)).map((p) => p.name);
    const durDesc = durs.every((d) => d === durs[0]) ? `${durs[0]}ms` : `[${durs.join(",")}]ms`;
    const warnRest = i.startFrame === 0 ? " WARNING: startFrame=0 overlaps rest frame; pass restFrame or startFrame>=1." : "";
    return ok(
      text(
        `Applied ${tpl} to frames ${i.startFrame}..${i.startFrame + n - 1} (${durDesc}, tag "${tagName}"${armed ? ", armed" : ""}).${unmapped.length ? ` Unmapped parts keep rest pose: ${unmapped.join(", ")}.` : ""}${warnRest} Next: rig_bake, then contact_sheet + motion_report.`,
      ),
    );
  },
});

export const inbetween = defineTool({
  name: "inbetween",
  group: "animation",
  description: "Insert `count` frames between two rig-posed frames with linearly interpolated poses (rig required), split durations evenly, and bake them in ONE atomic undo group.",
  input: z.object({
    from: FrameRef,
    to: FrameRef,
    count: z.number().int().min(1).max(8).default(1),
    restFrame: FrameRef.default(0),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const rig0 = rigOf(host);
    const a = frame(s, i.from), b = frame(s, i.to);
    const rest = frame(s, i.restFrame);
    const ia = frameIndex(s, a);
    const ids = Array.from({ length: i.count }, () => newId("frm"));
    const splitMs = Math.max(10, Math.round(a.durationMs / (i.count + 1)));

    const rig = clone(rig0);
    ids.forEach((id, k) => {
      const t = (k + 1) / (i.count + 1);
      const poses: Record<string, PartPose> = {};
      for (const p of rig.parts) {
        const pa = rig.poses[a.id]?.[p.id] ?? { dx: 0, dy: 0, rot: 0 };
        const pb = rig.poses[b.id]?.[p.id] ?? { dx: 0, dy: 0, rot: 0 };
        poses[p.id] = {
          dx: Math.round(pa.dx + (pb.dx - pa.dx) * t),
          dy: Math.round(pa.dy + (pb.dy - pa.dy) * t),
          rot: pa.rot + (pb.rot - pa.rot) * t,
          ...(pa.flipX ? { flipX: true } : {}),
          ...(pa.hidden && pb.hidden ? { hidden: true } : {}),
        };
      }
      rig.poses[id] = poses;
    });

    // Bake against `s` (rest frame already exists in `s`) before applying anything!
    const preCmds: Command[] = [
      { t: "frame.update", id: a.id, patch: { durationMs: splitMs } },
      ...ids.map((id, k) => ({ t: "frame.add" as const, frame: { id, durationMs: splitMs }, index: ia + 1 + k, copyFrom: a.id })),
      { t: "rig.set", rig },
    ];
    const edits = ids.flatMap((id) =>
      bakeRigFrame(s, rig, rest.id, id).map((p) => ({
        layer: layer(s, p.layerId),
        frameId: id,
        before: readGrid(s, p.layerId, a.id), // new frame was copied from `a`
        after: p.grid,
      })),
    );
    commitGrids(host, "inbetween", edits, false, { preCmds });
    return ok(text(`Inserted ${i.count} inbetween(s) after frame ${ia} (${splitMs}ms each): ${ids.join(", ")}.`));
  },
});

export const splitLayer = defineTool({
  name: "split_layer",
  group: "animation",
  description:
    "Cut a body part out of an existing drawing into its own new layer (atomic 1-undo step; supports both indexed and rgba sprites). Select pixels by region, char-grid mask, colors, and/or 4-connected seed. mode move (default) removes them from `from`; copy keeps them.",
  input: z.object({
    from: LayerRef,
    name: z.string().min(1).describe("Name of the new part layer"),
    frame: FrameRef.optional(),
    frames: FramesRef,
    region: RegionSchema.optional(),
    mask: z.array(z.string()).max(256).optional(),
    colors: z.array(ColorValue).optional(),
    seed: PointSchema.optional(),
    mode: z.enum(["move", "copy"]).default("move"),
    above: z.boolean().default(true).describe("Place the new layer above `from` (false = below, e.g. a far arm or tail)"),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const src = drawableLayer(s, i.from);
    if (s.layers.some((l) => l.name === i.name)) throw new ToolError(`A layer named "${i.name}" already exists.`);
    const f = resolveSingleFrame(s, i);
    const W = s.width, H = s.height;
    const g = readGrid(s, src.id, f.id);
    const sel = new Uint8Array(W * H);
    const [mx, my] = i.region ? [i.region.x, i.region.y] : [0, 0];
    const colors = i.colors ? new Set(i.colors.map((c) => color(s, c))) : null;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const p = y * W + x;
        if (!g[p]) continue;
        if (i.region && (x < i.region.x || y < i.region.y || x >= i.region.x + i.region.w || y >= i.region.y + i.region.h)) continue;
        if (i.mask) {
          const ch = i.mask[y - my]?.[x - mx];
          if (ch === undefined || ch === ".") continue;
        }
        if (colors && !colors.has(g[p]!)) continue;
        sel[p] = 1;
      }
    if (i.seed) {
      const [sx, sy] = [Math.round(i.seed[0]), Math.round(i.seed[1])];
      const keep = new Uint8Array(W * H);
      if (sx >= 0 && sy >= 0 && sx < W && sy < H && sel[sy * W + sx]) {
        const stack = [sy * W + sx];
        keep[stack[0]!] = 1;
        while (stack.length) {
          const p = stack.pop()!;
          const x = p % W, y = (p - x) / W;
          for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as const) {
            if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            const q = ny * W + nx;
            if (sel[q] && !keep[q]) { keep[q] = 1; stack.push(q); }
          }
        }
      }
      sel.set(keep);
    }
    let n = 0;
    const part = emptyGrid(s, W * H);
    const rest = g.slice() as Grid;
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let p = 0; p < W * H; p++) {
      if (!sel[p]) continue;
      part[p] = g[p]!;
      if (i.mode === "move") rest[p] = 0;
      n++;
      const x = p % W, y = (p - x) / W;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    if (!n) throw new ToolError(`Selection on "${src.name}" is empty. Check region/mask/colors/seed against view + read_pixels.`);
    const nl = makeLayer(i.name, src.role, src.parentId ? { parentId: src.parentId } : {});
    const at = s.layers.indexOf(src) + (i.above ? 1 : 0);
    const preCmds: Command[] = [{ t: "layer.add", layer: nl, index: at }];
    const edits = [{ layer: nl, frameId: f.id, before: emptyGrid(s, W * H), after: part }];
    if (i.mode === "move") edits.push({ layer: src, frameId: f.id, before: g, after: rest });
    commitGrids(host, `split ${i.name} from ${src.name}`, edits, false, { preCmds });
    return ok(text(`"${i.name}" (${nl.id}): ${n} px from "${src.name}" (${i.mode}), bbox ${x0},${y0} ${x1 - x0 + 1}x${y1 - y0 + 1}. Next: pick its pivot at the joint, then rig_define.`));
  },
});

export const animationTools = [rigDefine, rigPose, rigBake, motionTemplate, inbetween, splitLayer];

const lowestY = (grids: Grid[], w: number) => {
  let low = -1;
  for (const g of grids) for (let p = g.length - 1; p >= 0; p--) if (g[p]) { low = Math.max(low, Math.floor(p / w)); break; }
  return low;
};

/** Shift root parts so each frame's lowest pixel sits on the rest frame's ground line. */
function groundLock(s: Parameters<typeof bakeRigFrame>[0], rig: Rig, fids: string[], airborne: (k: number) => number) {
  const rest = s.frames[0]!.id;
  const restLow = lowestY(bakeRigFrame(s, { parts: rig.parts, poses: {} }, rest, rest).map((b) => b.grid), s.width);
  if (restLow < 0) return;
  const roots = rig.parts.filter((p) => !p.parentId);
  fids.forEach((fid, k) => {
    const low = lowestY(bakeRigFrame(s, rig, rest, fid).map((b) => b.grid), s.width);
    if (low < 0) return;
    const shift = restLow - low - airborne(k);
    if (!shift) return;
    const poses = (rig.poses[fid] ??= {});
    for (const r of roots) {
      const cur = poses[r.id] ?? { dx: 0, dy: 0, rot: 0 };
      poses[r.id] = { ...cur, dy: cur.dy + shift };
    }
  });
}
