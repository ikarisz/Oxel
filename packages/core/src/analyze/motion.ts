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
  /** Opaque pixels whose color never appears in the rest frame (only with restFrame). */
  foreignPx?: number;
  /** How far the color mix drifts from the rest frame, 0..1 (only with restFrame). */
  colorDrift?: number;
}

const colorCounts = (img: ReturnType<typeof composite>) => {
  const m = new Map<number, number>();
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3]) { const k = (d[i]! << 16) | (d[i + 1]! << 8) | d[i + 2]!; m.set(k, (m.get(k) ?? 0) + 1); }
  return m;
};

/**
 * Per-frame motion stats for an animation (docs/AI-TOOLS.md §3.6 motion_report).
 * Use it to catch jitter (unexpected centroid jumps), volume changes (area swings) and sliding feet.
 */
export function motionReport(sprite: Sprite, frames: number[], opts: CompositeOptions & { restFrame?: number } = {}): { frames: MotionFrame[]; warnings: string[] } {
  const out: MotionFrame[] = [];
  const restF = opts.restFrame !== undefined ? sprite.frames[opts.restFrame] : undefined;
  if (opts.restFrame !== undefined && !restF) throw new Error(`rest frame ${opts.restFrame} out of range`);
  const rest = restF ? colorCounts(composite(sprite, restF.id, { includeNonExportable: false, ...opts })) : null;
  const restTotal = rest ? [...rest.values()].reduce((a, b) => a + b, 0) : 0;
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
    if (rest && restTotal) {
      const cur = colorCounts(img);
      const total = [...cur.values()].reduce((a, b) => a + b, 0) || 1;
      let foreign = 0, drift = 0;
      for (const [k, v] of cur) { if (!rest.has(k)) foreign += v; drift += Math.abs(v / total - (rest.get(k) ?? 0) / restTotal); }
      for (const [k, v] of rest) if (!cur.has(k)) drift += v / restTotal;
      out[out.length - 1]!.foreignPx = foreign;
      out[out.length - 1]!.colorDrift = +(drift / 2).toFixed(3);
    }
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
  const W = sprite.width, H = sprite.height;
  const edges = (b: MotionFrame["bbox"]) => (b ? [b.x <= 0 && "left", b.y <= 0 && "top", b.x + b.w >= W && "right", b.y + b.h >= H && "bottom"].filter(Boolean) : []);
  const restEdges = new Set(restF ? edges(silhouette(composite(sprite, restF.id, { includeNonExportable: false, ...opts })).bbox) : []);
  out.forEach((f) => {
    const hit = edges(f.bbox).filter((e) => !restEdges.has(e));
    if (hit.length) warnings.push(`frame ${f.index}: drawing touches the canvas ${hit.join("/")} edge, so it is probably clipped (lower amplitude or rot, or use a bigger canvas)`);
  });
  const bases = out.map((f) => f.baseline).filter((b): b is number => b !== null);
  if (bases.length > 1 && Math.max(...bases) - Math.min(...bases) > 2) warnings.push(`baseline varies ${Math.min(...bases)}..${Math.max(...bases)} (feet leave the ground — intended for jumps/runs?)`);
  if (rest) {
    out.forEach((f) => {
      if (f.foreignPx && f.foreignPx > Math.max(3, restTotal * 0.02)) warnings.push(`frame ${f.index}: ${f.foreignPx} px use colors that are not in the rest frame (redrawn or invented details? derive the frame from the rest drawing instead)`);
      if ((f.colorDrift ?? 0) > 0.15) warnings.push(`frame ${f.index}: color mix drifts ${Math.round(f.colorDrift! * 100)}% from the rest frame (parts lost, grown or recolored?)`);
    });
  }
  return { frames: out, warnings };
}
