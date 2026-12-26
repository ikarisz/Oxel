import type { Image } from "./composite";

/** Nearest-neighbor integer upscale. */
export function scaleNearest(img: Image, k: number): Image {
  if (!Number.isInteger(k) || k < 1) throw new Error("scale must be a positive integer");
  const w = img.width * k, h = img.height * k;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = Math.floor(y / k);
    for (let x = 0; x < w; x++) {
      const s = (sy * img.width + Math.floor(x / k)) * 4, o = (y * w + x) * 4;
      data[o] = img.data[s]!; data[o + 1] = img.data[s + 1]!; data[o + 2] = img.data[s + 2]!; data[o + 3] = img.data[s + 3]!;
    }
  }
  return { width: w, height: h, data };
}

/** Crop a region (clamped). */
export function crop(img: Image, x: number, y: number, w: number, h: number): Image {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let yy = 0; yy < h; yy++)
    for (let xx = 0; xx < w; xx++) {
      const sx = x + xx, sy = y + yy;
      if (sx < 0 || sy < 0 || sx >= img.width || sy >= img.height) continue;
      const s = (sy * img.width + sx) * 4, o = (yy * w + xx) * 4;
      data.set(img.data.subarray(s, s + 4), o);
    }
  return { width: w, height: h, data };
}

/** Largest integer scale so the long side stays ≤ maxSide (min 1). */
export const autoScale = (w: number, h: number, maxSide = 768) =>
  Math.max(1, Math.floor(maxSide / Math.max(w, h)));

export interface OverlayOptions {
  /** Integer scale applied before drawing guides. */
  scale: number;
  /** Thin line between every pixel (only drawn when scale ≥ 6). */
  grid?: boolean;
  /** Coordinate labels in a margin on the top and left. */
  coords?: boolean;
  /** Major grid line spacing in sprite pixels. Default 8. */
  major?: number;
  /** Checkerboard behind transparent pixels. Default true. */
  checker?: boolean;
  /** Sprite-space origin of the image (when viewing a cropped region), used for labels. */
  origin?: [number, number];
}

/**
 * Render an image for the AI's eyes: scaled, on a checkerboard, with grid lines
 * and coordinate labels so positions can be read precisely (docs/AI-TOOLS.md §3.1).
 */
export function renderForAI(img: Image, o: OverlayOptions): Image {
  const k = o.scale;
  if (!Number.isInteger(k) || k < 1) throw new Error("scale must be a positive integer");
  const major = o.major ?? 8;
  const [ox, oy] = o.origin ?? [0, 0];
  const margin = o.coords ? 4 * GLYPH_W + 6 : 0;
  const sw = img.width * k, sh = img.height * k;
  const W = sw + margin, H = sh + margin;
  const data = new Uint8ClampedArray(W * H * 4);
  const put = (x: number, y: number, r: number, g: number, b: number) => {
    const i = (y * W + x) * 4;
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
  };
  // Margin background.
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (x < margin || y < margin) put(x, y, 32, 32, 36);

  const checkSize = Math.max(4, Math.min(16, k * 2));
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < sw; x++) {
      const s = (Math.floor(y / k) * img.width + Math.floor(x / k)) * 4;
      const a = img.data[s + 3]! / 255;
      const bg = o.checker === false ? 255 : (Math.floor(x / checkSize) + Math.floor(y / checkSize)) % 2 ? 204 : 240;
      put(
        x + margin, y + margin,
        Math.round(img.data[s]! * a + bg * (1 - a)),
        Math.round(img.data[s + 1]! * a + bg * (1 - a)),
        Math.round(img.data[s + 2]! * a + bg * (1 - a)),
      );
    }

  if (o.grid && k >= 6) {
    const line = (x: number, y: number, strong: boolean) => {
      const i = ((y + margin) * W + x + margin) * 4;
      const t = strong ? 0.55 : 0.2;
      // Invert-ish blend so lines show on light and dark pixels.
      for (let c = 0; c < 3; c++) {
        const v = data[i + c]!;
        data[i + c] = Math.round(v * (1 - t) + (v > 128 ? 0 : 255) * t);
      }
    };
    for (let px = 0; px <= img.width; px++) {
      const x = Math.min(px * k, sw - 1);
      const strong = (px + ox) % major === 0;
      for (let y = 0; y < sh; y++) line(x, y, strong);
    }
    for (let py = 0; py <= img.height; py++) {
      const y = Math.min(py * k, sh - 1);
      const strong = (py + oy) % major === 0;
      for (let x = 0; x < sw; x++) if (x % k !== 0) line(x, y, strong);
    }
  }

  if (o.coords) {
    const step = labelStep(k);
    for (let px = 0; px < img.width; px++) {
      const n = px + ox;
      if (n % step !== 0) continue;
      const text = String(n);
      const cx = margin + px * k + Math.floor(k / 2) - Math.floor((text.length * GLYPH_W) / 2);
      drawOverlayDigits(data, W, text, Math.max(margin, cx), Math.floor((margin - GLYPH_H) / 2), [230, 230, 230]);
    }
    for (let py = 0; py < img.height; py++) {
      const n = py + oy;
      if (n % step !== 0) continue;
      const text = String(n);
      const cy = margin + py * k + Math.floor(k / 2) - Math.floor(GLYPH_H / 2);
      drawOverlayDigits(data, W, text, margin - 2 - text.length * GLYPH_W, Math.max(margin, cy), [230, 230, 230]);
    }
  }
  return { width: W, height: H, data };
}

/** Label every n-th coordinate so labels never overlap (glyph text is ≤ 4 chars wide). */
function labelStep(k: number): number {
  const need = 4 * GLYPH_W + 2;
  for (const s of [1, 2, 4, 8, 16, 32, 64]) if (s * k >= need) return s;
  return 128;
}

// 3×5 digit font, scaled ×2 → 6×10 glyphs with 2px spacing.
export const DIGIT_FONT_3X5: Record<string, string[]> = {
  "0": ["111", "101", "101", "101", "111"],
  "1": ["010", "110", "010", "010", "111"],
  "2": ["111", "001", "111", "100", "111"],
  "3": ["111", "001", "111", "001", "111"],
  "4": ["101", "101", "111", "001", "001"],
  "5": ["111", "100", "111", "001", "111"],
  "6": ["111", "100", "111", "101", "111"],
  "7": ["111", "001", "010", "010", "010"],
  "8": ["111", "101", "111", "101", "111"],
  "9": ["111", "101", "111", "001", "111"],
  "-": ["000", "000", "111", "000", "000"],
};
const FS = 2;
export const GLYPH_W = 3 * FS + 2;
export const GLYPH_H = 5 * FS;

export function drawOverlayDigits(
  data: Uint8ClampedArray,
  W: number,
  text: string,
  x0: number,
  y0: number,
  rgb: [number, number, number],
  maxX = W,
) {
  const H = data.length / 4 / W;
  [...text].forEach((ch, ci) => {
    const g = DIGIT_FONT_3X5[ch];
    if (!g) return;
    for (let gy = 0; gy < 5; gy++)
      for (let gx = 0; gx < 3; gx++) {
        if (g[gy]![gx] !== "1") continue;
        for (let sy = 0; sy < FS; sy++)
          for (let sx = 0; sx < FS; sx++) {
            const x = x0 + ci * GLYPH_W + gx * FS + sx, y = y0 + gy * FS + sy;
            if (x < 0 || y < 0 || x >= W || x >= maxX || y >= H) continue;
            const i = (y * W + x) * 4;
            data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2]; data[i + 3] = 255;
          }
      }
  });
}
