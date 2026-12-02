import type { Sprite } from "../model/types";
import { composite, type CompositeOptions } from "../render/composite";
import { diffImages, silhouette } from "./analyze";

export interface MotionFrame {
  index: number;
  bbox: { x: number; y: number; w: number; h: number } | null;
  centroid: [number, number] | null;
  area: number;
  /** Lowest opaque row (feet / ground contact). */
  baseline: number | null;
  dx: number;
  dy: number;
  changedFromPrev: number;
}

/**
 * Per-frame motion stats for an animation (docs/AI-TOOLS.md §3.6 motion_report).
 * Use it to catch jitter (unexpected centroid jumps), volume changes (area swings) and sliding feet.
 */
export function motionReport(sprite: Sprite, frames: number[], opts: CompositeOptions = {}): { frames: MotionFrame[]; warnings: string[] } {
  const out: MotionFrame[] = [];
  let prevImg: ReturnType<typeof composite> | null = null;
  for (const fi of frames) {
    const f = sprite.frames[fi];
    if (!f) throw new Error(`frame index ${fi} out of range`);
    const img = composite(sprite, f.id, { includeNonExportable: false, ...opts });
    const sil = silhouette(img);
    let cx = 0, cy = 0, n = 0;
    for (let i = 0; i < img.width * img.height; i++)
      if (img.data[i * 4 + 3]) { cx += i % img.width; cy += Math.floor(i / img.width); n++; }
    const centroid: [number, number] | null = n ? [+(cx / n).toFixed(2), +(cy / n).toFixed(2)] : null;
    const prev = out.at(-1);
    out.push({
      index: fi,
      bbox: sil.bbox,
      centroid,
      area: sil.area,
      baseline: sil.bbox ? sil.bbox.y + sil.bbox.h - 1 : null,
      dx: prev?.centroid && centroid ? +(centroid[0] - prev.centroid[0]).toFixed(2) : 0,
      dy: prev?.centroid && centroid ? +(centroid[1] - prev.centroid[1]).toFixed(2) : 0,
      changedFromPrev: prevImg ? diffImages(prevImg, img).changed : 0,
    });
    prevImg = img;
  }
  const warnings: string[] = [];
  const areas = out.map((f) => f.area).filter((a) => a > 0);
  if (areas.length > 1) {
    const mean = areas.reduce((a, b) => a + b, 0) / areas.length;
    out.forEach((f) => {
      if (f.area && Math.abs(f.area - mean) / mean > 0.2) warnings.push(`frame ${f.index}: area ${f.area} differs >20% from mean ${mean.toFixed(0)} (volume not preserved?)`);
    });
  }
  out.forEach((f, i) => {
    if (i && Math.abs(f.dx) > 2) warnings.push(`frame ${f.index}: centroid jumps ${f.dx}px horizontally (jitter?)`);
    if (i && Math.abs(f.dy) > 3) warnings.push(`frame ${f.index}: centroid jumps ${f.dy}px vertically`);
  });
  const bases = out.map((f) => f.baseline).filter((b): b is number => b !== null);
  if (bases.length > 1 && Math.max(...bases) - Math.min(...bases) > 2) warnings.push(`baseline varies ${Math.min(...bases)}..${Math.max(...bases)} (feet leave the ground — intended for jumps/runs?)`);
  return { frames: out, warnings };
}
