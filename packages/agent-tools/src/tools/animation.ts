import { bakeRigFrame, clone, makeLayer, newId, worldPose, type Command, type Grid, type PartPose, type Rig, type RigPart } from "@oxel/core";
import { z } from "zod";
import { commitGrids, drawableLayer, frame, frameIndex, frameList, FrameRef, layer, LayerRef, PointSchema, RegionSchema, sprite } from "../helpers";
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
    "Define a cutout rig: each part is a layer drawn ONCE on the rest frame, with a pivot (joint, in sprite pixels) and optional parent part (e.g. head→torso, forearm→upper arm). Replaces any existing rig. Then pose parts per frame (rig_pose / motion_template) and rig_bake.",
  input: z.object({
    parts: z.array(z.object({ name: z.string(), layer: LayerRef, pivot: PointSchema, parent: z.string().optional() })).min(1).max(32),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const parts: RigPart[] = [];
    for (const p of i.parts) {
      const l = layer(s, p.layer);
      if (l.kind === "group") throw new ToolError(`Rig part "${p.name}" must be a raster layer.`);
      parts.push({ id: newId("prt"), name: p.name, layerId: l.id, pivot: [Math.round(p.pivot[0]), Math.round(p.pivot[1])] });
    }
    i.parts.forEach((p, n) => {
      if (!p.parent) return;
      const parent = parts.find((x) => x.name === p.parent);
      if (!parent) throw new ToolError(`Parent "${p.parent}" of "${p.name}" is not a part.`);
      parts[n]!.parentId = parent.id;
    });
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

export const rigBake = defineTool({
  name: "rig_bake",
  group: "animation",
  description: "Render rig poses into pixels: for each target frame, each part layer gets its rest-frame drawing moved/rotated (RotSprite quality). Run cleanup afterwards if rotations leave jaggies.",
  input: z.object({ restFrame: FrameRef.default(0), frames: z.union([z.literal("all"), z.array(FrameRef)]).default("all") }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const rig = rigOf(host);
    const rest = frame(s, i.restFrame);
    const targets = frameList(s, i.frames).filter((f) => f.id !== rest.id);
    // Compute everything first (bake reads the rest frame, which might also be a target).
    const baked = targets.map((f) => ({ f, parts: bakeRigFrame(s, rig, rest.id, f.id) }));
    const edits = baked.flatMap(({ f, parts }) =>
      parts.map((p) => ({ layer: layer(s, p.layerId), frameId: f.id, before: readFull(s, p.layerId, f.id), after: p.grid as Grid })),
    );
    const out = commitGrids(host, "bake rig", edits, false);
    // Pixel boil: a big part rotated by a small, changing angle is re-sampled differently on every frame.
    const boil = new Map<string, number[]>();
    for (const p of rig.parts) {
      let area = 0;
      for (const v of readGrid(s, p.layerId, rest.id)) if (v) area++;
      if (area < 300) continue;
      // consecutive frames of the same animation (tag) that both hold a small angle, but a different one
      const rot = targets.map((f) => Math.round(worldPose(rig, f.id, p.id).rot));
      const tagOf = (f: (typeof targets)[number]) => { const ix = frameIndex(s, f); return s.tags.find((t) => ix >= t.from && ix <= t.to)?.id ?? `f${ix}`; };
      const tags = targets.map(tagOf);
      const small = (a: number) => a !== 0 && Math.abs(a) < 12;
      const bad = rot.filter((a, k) => k > 0 && tags[k] === tags[k - 1] && small(a) && small(rot[k - 1]!) && a !== rot[k - 1]);
      if (bad.length) boil.set(p.name, [...new Set(bad)]);
    }
    const warn = [...boil].map(([n, a]) => `"${n}" rotates by small changing angles (${a.join(",")}°) → its pixels will shimmer between frames (pixel boil). Move big parts by whole pixels (dx/dy) and rotate only small parts (ears, tail, arms), or keep one constant angle.`);
    return ok(text(`Baked ${rig.parts.length} parts into ${targets.length} frame(s).${warn.length ? `\nWARNING: ${warn.join(" ")}` : ""}`), ...out);
  },
});

import { readGrid } from "../helpers";
const readFull = (s: Parameters<typeof readGrid>[0], l: string, f: string) => readGrid(s, l, f);

// ---------- motion templates ----------

type Role = "body" | "head" | "armF" | "armB" | "legF" | "legB" | "shinF" | "shinB" | "weapon" | "cape" | "tail" | "earF" | "earB" | "item";
const ROLES: Role[] = ["body", "head", "armF", "armB", "legF", "legB", "shinF", "shinB", "weapon", "cape", "tail", "earF", "earB", "item"];
const TEMPLATES = ["run8", "walk8", "idle4", "hop6", "waddle8", "dash8", "pickup8", "carry8", "cast8", "gallop8"] as const;
type Template = (typeof TEMPLATES)[number];
const FRAMES: Record<Template, number> = { run8: 8, walk8: 8, idle4: 4, hop6: 6, waddle8: 8, dash8: 8, pickup8: 8, carry8: 8, cast8: 8, gallop8: 8 };
const DEFAULT_MS: Record<Template, number> = { run8: 80, walk8: 110, idle4: 180, hop6: 90, waddle8: 110, dash8: 60, pickup8: 110, carry8: 120, cast8: 100, gallop8: 60 };
/** Per-frame durations where timing carries the action (holds on key poses, fast on impacts). */
const TIMING: Partial<Record<Template, number[]>> = {
  hop6: [120, 70, 90, 90, 70, 120],
  pickup8: [120, 90, 90, 160, 90, 90, 110, 200],
  cast8: [160, 80, 80, 80, 60, 140, 140, 200],
};
const HOP_DY = [1, -2, -4, -3, 0, 1]; // crouch, push off, peak, fall, land, squash (body offset, + = down)
/** Arms-forward holding pose shared by the end of pickup8 and carry8. The item (prop parented to armF) counter-rotates so it stays upright. */
const HOLD = { armF: -70, armB: -60 };
/** pickup8 keys: body dy, body rot, armF rot, armB rot. */
const PICKUP = [
  [0, 0, -5, 0], [1, 12, -25, -5], [2, 22, -50, -10], [2, 22, -55, -10],
  [1, 12, -75, -40], [0, 0, -100, -80], [-1, 0, HOLD.armF - 10, HOLD.armB - 10], [0, 0, HOLD.armF, HOLD.armB],
] as const;
/** cast8 keys: body dx, dy, rot, arm rot (anticipation, charge shake ×3, thrust, hold ×2, recover). */
const CAST = [
  [-1, 1, 0, 25], [-2, 1, 0, 30], [0, 1, 0, 30], [-2, 1, 0, 30],
  [1, 0, 6, -80], [1, 0, 6, -85], [1, 0, 6, -80], [0, 0, 0, -15],
] as const;

/** Pose for a role at phase p (0..1) of a cycle. Facing right; positive rot = clockwise (y down). */
export function templatePose(template: Template, role: Role, p: number, amp = 1): PartPose {
  const a = p * Math.PI * 2;
  const r = (v: number) => Math.round(v * amp);
  const still: PartPose = { dx: 0, dy: 0, rot: 0 };
  if (template === "idle4") {
    const breathe = Math.round((1 - Math.cos(a)) / 2); // 0,1 pattern
    switch (role) {
      case "body": return { dx: 0, dy: breathe, rot: 0 };
      case "armF": case "armB": return { dx: 0, dy: 0, rot: r(3 * Math.sin(a)) };
      case "cape": return { dx: 0, dy: 0, rot: r(4 * Math.sin(a)) };
      case "tail": return { dx: 0, dy: 0, rot: r(6 * Math.sin(a)) };
      case "earF": return { dx: 0, dy: 0, rot: r(-3 * Math.sin(a - 0.8)) };
      case "earB": return { dx: 0, dy: 0, rot: r(-3 * Math.sin(a - 1.2)) };
      default: return still;
    }
  }
  if (template === "hop6") {
    const k = Math.round(p * 6) % 6;
    const vy = HOP_DY[(k + 1) % 6]! - HOP_DY[(k + 5) % 6]!; // < 0 while rising
    const air = k === 2 || k === 3;
    switch (role) {
      case "body": return { dx: 0, dy: Math.round(HOP_DY[k]! * amp), rot: 0 };
      case "earF": case "earB": return { dx: 0, dy: 0, rot: r(Math.max(-14, Math.min(14, 3 * vy))) }; // lag: fold back going up, flop forward landing
      case "tail": case "cape": return { dx: 0, dy: 0, rot: r(Math.max(-16, Math.min(16, -4 * vy))) };
      case "armF": return { dx: 0, dy: 0, rot: air ? r(-35) : k === 1 ? r(-15) : 0 };
      case "armB": return { dx: 0, dy: 0, rot: air ? r(-25) : k === 1 ? r(-10) : 0 };
      case "legF": return { dx: 0, dy: 0, rot: air ? r(-18) : 0 };
      case "legB": return { dx: 0, dy: 0, rot: air ? r(18) : 0 };
      default: return still;
    }
  }
  if (template === "waddle8" || template === "carry8" || template === "dash8") {
    // View-agnostic locomotion (front / 3/4 chibi, creatures): body rocks and bobs, feet lift in turn.
    // Feet must be ROOT parts (no parent) so they stay planted while the body bobs.
    const k = Math.round(p * 8) % 8;
    const dash = template === "dash8", carry = template === "carry8";
    const bob = dash ? [0, -1, -2, -1, 0, -1, -2, -1] : [1, 0, -1, 0, 1, 0, -1, 0];
    const lift = (ph: number) => Math.max(0, Math.sin(ph));
    switch (role) {
      // Sway by whole pixels, not by rotating: small rotations of a big part re-sample it differently every frame (pixel boil).
      // dash keeps one constant lean angle, so every frame shares the same resample.
      case "body": return { dx: dash ? 0 : Math.round(Math.sin(a) * amp), dy: Math.round(bob[k]! * amp), rot: dash ? r(8) : 0 };
      case "legF": return { dx: Math.round((dash ? 2 : 1) * Math.cos(a) * amp), dy: -Math.round((dash ? 3 : 2) * lift(a) * amp), rot: 0 };
      case "legB": return { dx: -Math.round((dash ? 2 : 1) * Math.cos(a) * amp), dy: -Math.round((dash ? 3 : 2) * lift(a + Math.PI) * amp), rot: 0 };
      case "armF": return { dx: 0, dy: 0, rot: carry ? HOLD.armF + r(3 * Math.sin(a)) : dash ? r(35 + 15 * Math.sin(a)) : r(14 * Math.sin(a)) };
      case "armB": return { dx: 0, dy: 0, rot: carry ? HOLD.armB + r(3 * Math.sin(a)) : dash ? r(35 - 15 * Math.sin(a)) : r(-14 * Math.sin(a)) };
      case "earF": case "earB": return { dx: 0, dy: 0, rot: dash ? r(-16 - 4 * Math.sin(a * 2)) : r(-4 * Math.sin(a * 2 - 0.8)) };
      case "tail": case "cape": return { dx: 0, dy: 0, rot: dash ? r(-12 + 6 * Math.sin(a * 2)) : r(6 * Math.sin(a)) };
      case "item": return carry ? { ...still, rot: -(HOLD.armF + r(3 * Math.sin(a))) } : { ...still, hidden: true };
      default: return still;
    }
  }
  if (template === "pickup8") {
    // Bend forward from the feet, reach, grab (item appears on frame 3), lift overhead. Feet = root parts.
    const k = Math.round(p * 8) % 8;
    const [dy, rot, aF, aB] = PICKUP[k]!;
    switch (role) {
      case "body": return { dx: 0, dy: Math.round(dy * amp), rot: r(rot) };
      case "armF": return { dx: 0, dy: 0, rot: r(aF) };
      case "armB": return { dx: 0, dy: 0, rot: r(aB) };
      case "earF": case "earB": return { dx: 0, dy: 0, rot: k === 6 ? r(-6) : k >= 1 && k <= 3 ? r(5) : 0 };
      case "tail": return { dx: 0, dy: 0, rot: r(-rot * 0.6) };
      case "item": return { ...still, rot: -r(aF) - r(rot), ...(k < 3 ? { hidden: true } : {}) }; // cancels arm + body rotation: stays upright in the hand
      default: return still;
    }
  }
  if (template === "cast8") {
    // Spell / special move. Put fx (fx_generate spark/glow/bolt on an fx layer) on charge frames 1-3 and release frames 4-6.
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
    // Bound/gallop on all fours, facing right. k0 = extended flight (front legs reach forward, hind legs pushed back),
    // k2 = front legs land, k4 = gathered (legs under the body), k6 = hind legs land and push. Far legs trail a little (gallop).
    // Legs swing forward = counter-clockwise = negative rot. groundLock lifts frames 0 and 4 off the ground.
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
  const run = template === "run8";
  const thigh = run ? 40 : 24, arm = run ? 50 : 22, knee = run ? 85 : 35;
  // body bob: low at contact+1 (down), high at passing+1 (up); twice per cycle
  const bob = run ? [0, 1, 0, -1, 0, 1, 0, -1] : [0, 1, 0, 0, 0, 1, 0, 0];
  const k = Math.round(p * 8) % 8;
  switch (role) {
    case "body": return { dx: 0, dy: Math.round(bob[k]! * amp), rot: run ? 6 : 2 };
    case "head": return { dx: 0, dy: 0, rot: run ? -4 : -1 };
    case "legF": return { dx: 0, dy: 0, rot: r(-thigh * Math.cos(a)) };
    case "legB": return { dx: 0, dy: 0, rot: r(thigh * Math.cos(a)) };
    case "shinF": return { dx: 0, dy: 0, rot: r(knee * Math.max(0, -Math.sin(a)) + (run ? 10 : 4)) };
    case "shinB": return { dx: 0, dy: 0, rot: r(knee * Math.max(0, Math.sin(a)) + (run ? 10 : 4)) };
    case "armF": return { dx: 0, dy: 0, rot: r(arm * Math.cos(a)) };
    case "armB": return { dx: 0, dy: 0, rot: r(-arm * Math.cos(a)) };
    case "weapon": return { dx: 0, dy: 0, rot: 0 };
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
    "Apply a ready-made motion to rig parts. Side-view bipeds: run8, walk8. Side-view four-legged runners (mice, cats, dogs, Pikachu-like creatures running on all fours): gallop8 (bound: front legs = armF/armB, hind legs = legF/legB, all parented to the body; reach, gather, two airborne phases, ears folded back, tail streaming; needs a model drawn on all fours with a horizontal body). Any view (front, 3/4, chibi, creatures): idle4 (breathing + ear/tail sway), hop6 (crouch, push, peak, fall, land, squash), waddle8 (walk: body rocks and bobs, feet lift in turn), dash8 (run: lean, fast feet, ears/tail stream back), pickup8 (bend from the feet, reach, grab: item shown from frame 3, lift overhead), carry8 (waddle holding the item overhead), cast8 (spell/special move: anticipation, charging shake, thrust release, hold, recover; put fx on charge frames 1-3 and release frames 4-6). For waddle/dash/pickup/carry the feet (legF/legB) must be ROOT parts (no parent) so they stay planted; item = prop layer parented to armF (pivot at the hand), hidden automatically where the template says. Map roles → your part names: body (torso, root), head, armF/armB (near/far arm, pivot at shoulder), legF/legB (thighs, pivot at hip), shinF/shinB (optional, pivot at knee, parent = thigh), weapon, cape, tail (pivot at its base), earF/earB (pivot at the ear base, parent = head). Unmapped parts follow their parent. Creates frames if needed, sets durations, creates a tag, and poses root parts' bob. groundLock (default true for run/walk) shifts the whole rig per frame so the lowest foot touches the rest-pose ground line (run: airborne 1px on up-frames). Character must face right (flip at export/runtime for left). Then rig_bake.",
  input: z.object({
    template: z.enum(TEMPLATES),
    parts: z.partialRecord(z.enum(ROLES as [Role, ...Role[]]), z.string()),
    startFrame: z.number().int().min(0).default(1).describe("First frame of the cycle. Keep the rest drawing (frame 0) out of the cycle so re-baking stays non-destructive."),
    amplitude: z.number().min(0.2).max(2).default(1),
    durationMs: z.number().int().min(10).max(1000).optional(),
    tag: z.string().optional(),
    groundLock: z.boolean().optional(),
    hold: z.boolean().optional().describe("true: arms hold the item in front (item shown, upright) on top of this template, e.g. walk8/run8/hop6 while carrying; false: item hidden"),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const rig0 = rigOf(host);
    const n = FRAMES[i.template];
    const dur = i.durationMs ?? DEFAULT_MS[i.template];
    const cmds: Command[] = [];
    const need = i.startFrame + n - s.frames.length;
    for (let k = 0; k < need; k++) cmds.push({ t: "frame.add", frame: { id: newId("frm"), durationMs: dur }, index: s.frames.length + k, copyFrom: s.frames[0]!.id });
    if (cmds.length) host.apply(cmds, "add frames for template");
    const rig = clone(rig0);
    const mapped = Object.entries(i.parts).filter(([, n]) => n).map(([role, name]) => ({ role: role as Role, part: partByName(rig, name as string) }));
    const fids: string[] = [];
    for (let k = 0; k < n; k++) {
      const f = s.frames[i.startFrame + k]!;
      fids.push(f.id);
      const poses: Record<string, PartPose> = { ...(rig.poses[f.id] ?? {}) };
      for (const { role, part } of mapped) {
        const pose = templatePose(i.template, role, k / n, i.amplitude);
        if (part.parentId) pose.dy = role === "body" ? pose.dy : 0;
        poses[part.id] = pose;
      }
      if (i.hold !== undefined) {
        // Hold the item in front with both arms (or put it away), on top of any template.
        const get = (role: Role) => mapped.find((m) => m.role === role)?.part;
        const [aF, aB, item, body] = [get("armF"), get("armB"), get("item"), get("body")];
        const wob = Math.round(2 * Math.sin((k / n) * Math.PI * 4));
        if (i.hold) {
          if (aF) poses[aF.id] = { ...poses[aF.id]!, rot: HOLD.armF + wob };
          if (aB) poses[aB.id] = { ...poses[aB.id]!, rot: HOLD.armB + wob };
        }
        if (item) {
          const parentRot = (aF ? poses[aF.id]!.rot : 0) + (body ? poses[body.id]!.rot : 0);
          poses[item.id] = { dx: 0, dy: 0, rot: -parentRot, ...(i.hold ? {} : { hidden: true }) };
        }
      }
      rig.poses[f.id] = poses;
    }
    const ground = i.template === "run8" || i.template === "walk8" || i.template === "gallop8";
    if (ground && i.groundLock !== false) groundLock(s, rig, fids, (k) => (i.template === "run8" ? (k % 4 === 3 ? 1 : 0) : i.template === "gallop8" ? (k === 0 ? 2 : k === 4 ? 1 : 0) : 0));
    const after: Command[] = [{ t: "rig.set", rig }];
    fids.forEach((id, k) => after.push({ t: "frame.update", id, patch: { durationMs: !i.durationMs && TIMING[i.template] ? TIMING[i.template]![k]! : dur } }));
    const tagName = i.tag ?? i.template.replace(/\d+$/, "");
    const existing = s.tags.find((t) => t.name === tagName);
    after.push({ t: "tag.set", tag: { id: existing?.id ?? newId("tag"), name: tagName, from: i.startFrame, to: i.startFrame + n - 1, direction: "forward" } });
    host.apply(after, `template ${i.template}`);
    const unmapped = rig.parts.filter((p) => !mapped.some((m) => m.part.id === p.id)).map((p) => p.name);
    return ok(text(`Applied ${i.template} to frames ${i.startFrame}..${i.startFrame + n - 1} (${dur}ms, tag "${tagName}").${unmapped.length ? ` Unmapped parts keep rest pose: ${unmapped.join(", ")}.` : ""} Next: rig_bake, then contact_sheet + motion_report.`));
  },
});

export const inbetween = defineTool({
  name: "inbetween",
  group: "animation",
  description: "Insert `count` frames between two rig-posed frames with linearly interpolated poses (rig required), then bake them. Durations are split evenly.",
  input: z.object({ from: FrameRef, to: FrameRef, count: z.number().int().min(1).max(8).default(1) }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const rig0 = rigOf(host);
    const a = frame(s, i.from), b = frame(s, i.to);
    const ia = frameIndex(s, a);
    const ids = Array.from({ length: i.count }, () => newId("frm"));
    host.apply(ids.map((id, k) => ({ t: "frame.add", frame: { id, durationMs: a.durationMs }, index: ia + 1 + k, copyFrom: a.id })), "add inbetweens");
    const rig = clone(rig0);
    ids.forEach((id, k) => {
      const t = (k + 1) / (i.count + 1);
      const poses: Record<string, PartPose> = {};
      for (const p of rig.parts) {
        const pa = rig.poses[a.id]?.[p.id] ?? { dx: 0, dy: 0, rot: 0 };
        const pb = rig.poses[b.id]?.[p.id] ?? { dx: 0, dy: 0, rot: 0 };
        poses[p.id] = { dx: Math.round(pa.dx + (pb.dx - pa.dx) * t), dy: Math.round(pa.dy + (pb.dy - pa.dy) * t), rot: pa.rot + (pb.rot - pa.rot) * t, ...(pa.flipX ? { flipX: true } : {}), ...(pa.hidden && pb.hidden ? { hidden: true } : {}) };
      }
      rig.poses[id] = poses;
    });
    host.apply([{ t: "rig.set", rig }], "pose inbetweens");
    const rest = s.frames[0]!;
    const edits = ids.flatMap((id) => bakeRigFrame(s, rig, rest.id, id).map((p) => ({ layer: layer(s, p.layerId), frameId: id, before: readGrid(s, p.layerId, id), after: p.grid })));
    commitGrids(host, "bake inbetweens", edits, false);
    return ok(text(`Inserted ${i.count} inbetween(s) after frame ${ia}: ${ids.join(", ")}.`));
  },
});

export const splitLayer = defineTool({
  name: "split_layer",
  group: "animation",
  description:
    "Cut a body part out of an existing drawing into its own new layer (for rigging art you already have: a pixelized reference, a user sprite). The drawing is NOT redrawn, pixels are moved exactly. Select pixels of `from` on one frame by any combination of: region (box), mask (char-grid rows anchored at region origin or [0,0]; any char except '.' selects), colors (palette indices), seed (keep only pixels 4-connected to this point inside the selection). mode move (default) removes them from `from`; copy keeps them. Split in order: extremities first (ears, tail, arms, legs), body last. Check the result with view_layers.",
  input: z.object({
    from: LayerRef,
    name: z.string().min(1).describe("Name of the new part layer"),
    frame: FrameRef.optional(),
    region: RegionSchema.optional(),
    mask: z.array(z.string()).max(256).optional(),
    colors: z.array(z.number().int().min(1).max(255)).optional(),
    seed: PointSchema.optional(),
    mode: z.enum(["move", "copy"]).default("move"),
    above: z.boolean().default(true).describe("Place the new layer above `from` (false = below, e.g. a far arm or tail)"),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const src = drawableLayer(s, i.from);
    if (s.layers.some((l) => l.name === i.name)) throw new ToolError(`A layer named "${i.name}" already exists.`);
    const f = frame(s, i.frame);
    const W = s.width, H = s.height;
    const g = readGrid(s, src.id, f.id);
    const sel = new Uint8Array(W * H);
    const [mx, my] = i.region ? [i.region.x, i.region.y] : [0, 0];
    const colors = i.colors ? new Set(i.colors) : null;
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
    const part = new Uint8Array(W * H) as unknown as Grid;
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
    host.apply([{ t: "layer.add", layer: nl, index: at }], `add part ${i.name}`);
    const edits = [{ layer: nl, frameId: f.id, before: readGrid(s, nl.id, f.id), after: part }];
    if (i.mode === "move") edits.push({ layer: src, frameId: f.id, before: g, after: rest });
    commitGrids(host, `split ${i.name} from ${src.name}`, edits, false);
    return ok(text(`"${i.name}" (${nl.id}): ${n} px from "${src.name}" (${i.mode}), bbox ${x0},${y0} ${x1 - x0 + 1}x${y1 - y0 + 1}. Next: pick its pivot at the joint (where it attaches), then rig_define.`));
  },
});

export const animationTools = [rigDefine, rigPose, rigBake, motionTemplate, inbetween, splitLayer];

const lowestY = (grids: Grid[], w: number) => {
  let low = -1;
  for (const g of grids) for (let p = g.length - 1; p >= 0; p--) if (g[p]) { low = Math.max(low, Math.floor(p / w)); break; }
  return low;
};

/** Shift root parts so each frame's lowest pixel sits on the rest frame's ground line (run: 1px airborne on up-frames 3 and 7). */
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
