import { readRegion, resolveCel, spriteRegion } from "../model/pixels";
import { celKey, type PartPose, type Rig, type Sprite } from "../model/types";
import { flipGrid, rotateGrid, shiftGrid, type Grid } from "./grid-ops";

/**
 * Cutout rig baking (docs/AI-TOOLS.md §3.6). Each part is a layer drawn once on a "rest" frame;
 * poses move/rotate it per frame around its pivot. Parent transforms are applied to children
 * (rotation of a parent moves the child's pivot).
 */
export interface BakedPart {
  partId: string;
  layerId: string;
  grid: Grid;
}

export function worldPose(rig: Rig, frameId: string, partId: string): { dx: number; dy: number; rot: number; flipX: boolean; pivot: [number, number] } {
  const part = rig.parts.find((p) => p.id === partId);
  if (!part) throw new Error(`rig part ${partId} not found`);
  const pose: PartPose = rig.poses[frameId]?.[partId] ?? { dx: 0, dy: 0, rot: 0 };
  if (!part.parentId) return { dx: pose.dx, dy: pose.dy, rot: pose.rot, flipX: !!pose.flipX, pivot: part.pivot };
  const parent = worldPose(rig, frameId, part.parentId);
  // Move this part's pivot by the parent's rotation around the parent's pivot, then the parent's offset.
  const r = (parent.rot * Math.PI) / 180;
  const vx = part.pivot[0] - parent.pivot[0], vy = part.pivot[1] - parent.pivot[1];
  const px = parent.pivot[0] + vx * Math.cos(r) - vy * Math.sin(r) + parent.dx;
  const py = parent.pivot[1] + vx * Math.sin(r) + vy * Math.cos(r) + parent.dy;
  return {
    dx: Math.round(px - part.pivot[0] + pose.dx),
    dy: Math.round(py - part.pivot[1] + pose.dy),
    rot: parent.rot + pose.rot,
    flipX: !!pose.flipX !== parent.flipX,
    pivot: part.pivot,
  };
}

/** Render every rig part for `frameId`, reading part pixels from `restFrameId`. */
export function bakeRigFrame(sprite: Sprite, rig: Rig, restFrameId: string, frameId: string): BakedPart[] {
  const { width: w, height: h } = sprite;
  return rig.parts.map((part) => {
    const src = readRegion(sprite, resolveCel(sprite, celKey(part.layerId, restFrameId)), spriteRegion(sprite));
    const wp = worldPose(rig, frameId, part.id);
    if (isHidden(rig, frameId, part.id)) return { partId: part.id, layerId: part.layerId, grid: src.map(() => 0) as Grid };
    let g: Grid = src;
    if (wp.flipX) g = shiftGrid(flipGrid(g, w, h, "x"), w, h, Math.round(2 * wp.pivot[0] - w), 0);
    if (wp.rot) g = rotateGrid(g, w, h, wp.rot, wp.pivot[0], wp.pivot[1]);
    if (wp.dx || wp.dy) g = shiftGrid(g, w, h, wp.dx, wp.dy);
    return { partId: part.id, layerId: part.layerId, grid: g };
  });
}

/** A part is hidden on a frame when its own pose or any ancestor's pose says so. */
export function isHidden(rig: Rig, frameId: string, partId: string): boolean {
  for (let id: string | undefined = partId; id; id = rig.parts.find((p) => p.id === id)?.parentId) if (rig.poses[frameId]?.[id]?.hidden) return true;
  return false;
}
