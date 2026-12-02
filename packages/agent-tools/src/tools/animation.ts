import { bakeRigFrame, clone, newId, type Command, type Grid, type PartPose, type Rig, type RigPart } from "@oxel/core";
import { z } from "zod";
import { commitGrids, frame, frameIndex, frameList, FrameRef, layer, LayerRef, PointSchema, sprite } from "../helpers";
import { defineTool, ok, text, ToolError } from "../registry";

const PoseSchema = z.object({ dx: z.number().int().default(0), dy: z.number().int().default(0), rot: z.number().default(0), flipX: z.boolean().optional() });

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
    return ok(text(`Baked ${rig.parts.length} parts into ${targets.length} frame(s).`), ...out);
  },
});

import { readGrid } from "../helpers";
const readFull = (s: Parameters<typeof readGrid>[0], l: string, f: string) => readGrid(s, l, f);

// ---------- motion templates ----------

type Role = "body" | "head" | "armF" | "armB" | "legF" | "legB" | "shinF" | "shinB" | "weapon" | "cape";
const ROLES: Role[] = ["body", "head", "armF", "armB", "legF", "legB", "shinF", "shinB", "weapon", "cape"];

/** Pose for a role at phase p (0..1) of a cycle. Facing right; positive rot = clockwise (y down). */
export function templatePose(template: "run8" | "walk8" | "idle4", role: Role, p: number, amp = 1): PartPose {
  const a = p * Math.PI * 2;
  const r = (v: number) => Math.round(v * amp);
  if (template === "idle4") {
    const breathe = Math.round((1 - Math.cos(a)) / 2); // 0,1 pattern
    switch (role) {
      case "body": return { dx: 0, dy: breathe, rot: 0 };
      case "head": return { dx: 0, dy: 0, rot: 0 };
      case "armF": case "armB": return { dx: 0, dy: 0, rot: r(3 * Math.sin(a)) };
      case "cape": return { dx: 0, dy: 0, rot: r(4 * Math.sin(a)) };
      default: return { dx: 0, dy: 0, rot: 0 };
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
  }
}

export const motionTemplate = defineTool({
  name: "motion_template",
  group: "animation",
  description:
    "Apply a ready-made cycle to rig parts: run8 (8-frame run), walk8, idle4. Map roles → your part names: body (torso, root at hips), head, armF/armB (near/far arm, pivot at shoulder), legF/legB (thighs, pivot at hip), shinF/shinB (optional, pivot at knee, parent = thigh), weapon, cape. Creates frames if needed, sets durations, creates a tag, and poses root parts' bob. groundLock (default true for run/walk) shifts the whole rig per frame so the lowest foot touches the rest-pose ground line (run: airborne 1px on up-frames). Character must face right (flip at export/runtime for left). Then rig_bake.",
  input: z.object({
    template: z.enum(["run8", "walk8", "idle4"]),
    parts: z.partialRecord(z.enum(ROLES as [Role, ...Role[]]), z.string()),
    startFrame: z.number().int().min(0).default(1).describe("First frame of the cycle. Keep the rest drawing (frame 0) out of the cycle so re-baking stays non-destructive."),
    amplitude: z.number().min(0.2).max(2).default(1),
    durationMs: z.number().int().min(10).max(1000).optional(),
    tag: z.string().optional(),
    groundLock: z.boolean().optional(),
  }),
  mutates: true,
  run(host, i) {
    const s = sprite(host);
    const rig0 = rigOf(host);
    const n = i.template === "idle4" ? 4 : 8;
    const dur = i.durationMs ?? (i.template === "run8" ? 80 : i.template === "walk8" ? 110 : 180);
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
      rig.poses[f.id] = poses;
    }
    if (i.template !== "idle4" && i.groundLock !== false) groundLock(s, rig, fids, i.template === "run8");
    const after: Command[] = [{ t: "rig.set", rig }];
    for (const id of fids) after.push({ t: "frame.update", id, patch: { durationMs: dur } });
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
        poses[p.id] = { dx: Math.round(pa.dx + (pb.dx - pa.dx) * t), dy: Math.round(pa.dy + (pb.dy - pa.dy) * t), rot: pa.rot + (pb.rot - pa.rot) * t, ...(pa.flipX ? { flipX: true } : {}) };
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

export const animationTools = [rigDefine, rigPose, rigBake, motionTemplate, inbetween];

const lowestY = (grids: Grid[], w: number) => {
  let low = -1;
  for (const g of grids) for (let p = g.length - 1; p >= 0; p--) if (g[p]) { low = Math.max(low, Math.floor(p / w)); break; }
  return low;
};

/** Shift root parts so each frame's lowest pixel sits on the rest frame's ground line (run: 1px airborne on up-frames 3 and 7). */
function groundLock(s: Parameters<typeof bakeRigFrame>[0], rig: Rig, fids: string[], airborne: boolean) {
  const rest = s.frames[0]!.id;
  const restLow = lowestY(bakeRigFrame(s, { parts: rig.parts, poses: {} }, rest, rest).map((b) => b.grid), s.width);
  if (restLow < 0) return;
  const roots = rig.parts.filter((p) => !p.parentId);
  fids.forEach((fid, k) => {
    const low = lowestY(bakeRigFrame(s, rig, rest, fid).map((b) => b.grid), s.width);
    if (low < 0) return;
    const shift = restLow - low - (airborne && k % 4 === 3 ? 1 : 0);
    if (!shift) return;
    const poses = (rig.poses[fid] ??= {});
    for (const r of roots) {
      const cur = poses[r.id] ?? { dx: 0, dy: 0, rot: 0 };
      poses[r.id] = { ...cur, dy: cur.dy + shift };
    }
  });
}
