import { readRegion, resolveCel, spriteRegion } from "../model/pixels";
import { celKey, type PartPose, type Rig, type Sprite } from "../model/types";
import type { Ramp } from "../model/types";
import { flipGrid, rotateGrid, shiftGrid, type Grid } from "./grid-ops";
import { subpixelShift } from "./human-art";

/**
 * Cutout rig baking (docs/AI-TOOLS.md §3.6). Each part is a layer drawn once on a "rest" frame;
 * poses move/rotate it per frame around its pivot. Parent transforms are applied to children
 * (rotation and horizontal flip of a parent move and mirror the child's pivot and local pose).
 */
export interface BakedPart {
  partId: string;
  layerId: string;
  grid: Grid;
}

export function worldPose(
  rig: Rig,
  frameId: string,
  partId: string,
  visited = new Set<string>(),
): { dx: number; dy: number; rot: number; flipX: boolean; pivot: [number, number] } {
  if (visited.has(partId)) throw new Error(`rig part cycle detected at ${partId}`);
  visited.add(partId);
  const part = rig.parts.find((p) => p.id === partId);
  if (!part) throw new Error(`rig part ${partId} not found`);
  const pose: PartPose = rig.poses[frameId]?.[partId] ?? { dx: 0, dy: 0, rot: 0 };
  if (!part.parentId) return { dx: pose.dx, dy: pose.dy, rot: pose.rot, flipX: !!pose.flipX, pivot: part.pivot };
  const parent = worldPose(rig, frameId, part.parentId, visited);
  // Move this part's pivot by the parent's flipX & rotation around the parent's pivot, then the parent's offset.
  const r = (parent.rot * Math.PI) / 180;
  const vx = (part.pivot[0] - parent.pivot[0]) * (parent.flipX ? -1 : 1);
  const vy = part.pivot[1] - parent.pivot[1];
  const px = parent.pivot[0] + vx * Math.cos(r) - vy * Math.sin(r) + parent.dx;
  const py = parent.pivot[1] + vx * Math.sin(r) + vy * Math.cos(r) + parent.dy;
  const localDx = parent.flipX ? -pose.dx : pose.dx;
  const localRot = parent.flipX ? -pose.rot : pose.rot;
  return {
    dx: Math.round(px - part.pivot[0] + localDx),
    dy: Math.round(py - part.pivot[1] + pose.dy),
    rot: parent.rot + localRot,
    flipX: !!pose.flipX !== parent.flipX,
    pivot: part.pivot,
  };
}

/** Where a point drawn on the rest frame ends up on `frameId` when it is attached to `partId`. */
export function worldPoint(rig: Rig, frameId: string, partId: string, at: readonly [number, number]): [number, number] {
  const wp = worldPose(rig, frameId, partId);
  const r = (wp.rot * Math.PI) / 180;
  const vx = (at[0] - wp.pivot[0]) * (wp.flipX ? -1 : 1), vy = at[1] - wp.pivot[1];
  return [wp.pivot[0] + vx * Math.cos(r) - vy * Math.sin(r) + wp.dx, wp.pivot[1] + vx * Math.sin(r) + vy * Math.cos(r) + wp.dy];
}

/** Largest rotation (degrees) that sub-pixel baking replaces with a shading shift. */
export const SUBPIXEL_MAX_ROT = 6;

/**
 * Render every rig part for `frameId`, reading part pixels from `restFrameId`.
 * With `subpixelRamps`, rotations up to SUBPIXEL_MAX_ROT keep the drawn silhouette and move the shading
 * one ramp step instead: re-rotating a detailed part by a few degrees each frame makes its edge boil.
 */
export function bakeRigFrame(sprite: Sprite, rig: Rig, restFrameId: string, frameId: string, subpixelRamps?: Ramp[]): BakedPart[] {
  const { width: w, height: h } = sprite;
  return rig.parts.map((part) => {
    const src = readRegion(sprite, resolveCel(sprite, celKey(part.layerId, restFrameId)), spriteRegion(sprite));
    const wp = worldPose(rig, frameId, part.id);
    if (isHidden(rig, frameId, part.id)) return { partId: part.id, layerId: part.layerId, grid: src.map(() => 0) as Grid };
    let g: Grid = src;
    if (wp.flipX) g = shiftGrid(flipGrid(g, w, h, "x"), w, h, Math.round(2 * wp.pivot[0] - w), 0);
    if (subpixelRamps && Math.abs(wp.rot) <= SUBPIXEL_MAX_ROT) g = subpixelShift(g, w, h, subpixelRamps, wp.rot / SUBPIXEL_MAX_ROT, 0);
    else if (wp.rot) g = rotateGrid(g, w, h, wp.rot, wp.pivot[0], wp.pivot[1]);
    if (wp.dx || wp.dy) g = shiftGrid(g, w, h, wp.dx, wp.dy);
    return { partId: part.id, layerId: part.layerId, grid: g };
  });
}

/** A part is hidden on a frame when its own pose or any ancestor's pose says so. */
export function isHidden(rig: Rig, frameId: string, partId: string): boolean {
  const seen = new Set<string>();
  for (let id: string | undefined = partId; id; id = rig.parts.find((p) => p.id === id)?.parentId) {
    if (seen.has(id)) break;
    seen.add(id);
    if (rig.poses[frameId]?.[id]?.hidden) return true;
  }
  return false;
}
