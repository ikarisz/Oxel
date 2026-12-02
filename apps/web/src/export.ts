import { asepriteJson, composite, encodeGif, encodePng, encodePxl, godotSpriteFrames, packSheet, phaserFiles, range, scaleNearest, unitySlices, type Document, type Sprite } from "@oxel/core";

export function download(name: string, data: Uint8Array | string, type = "application/octet-stream") {
  const blob = new Blob([typeof data === "string" ? data : new Uint8Array(data)], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function framesOf(s: Sprite, tag: string | null) {
  const t = s.tags.find((x) => x.name === tag);
  return t ? range(t.from, t.to, "forward") : s.frames.map((_, i) => i);
}

export type ExportKind = "sheet" | "sheet4x" | "gif" | "aseprite" | "godot" | "phaser" | "unity" | "frame" | "pxl";

/** All exports run in the browser with the same core code the Worker uses (docs/PLAN.md §13). */
export function exportAs(kind: ExportKind, doc: Document, tag: string | null, frame: number, base = "sprite") {
  const s = doc.sprite;
  if (!s) return;
  const frames = framesOf(s, tag);
  const name = tag ? `${base}-${tag}` : base;
  const sheet = () => packSheet(s, { frames, columns: Math.min(frames.length, 8) });
  switch (kind) {
    case "pxl":
      return download(`${base}.pxl`, encodePxl(doc));
    case "frame":
      return download(`${name}-f${frame}.png`, encodePng(composite(s, s.frames[frame]!.id, { includeNonExportable: false })), "image/png");
    case "sheet":
      return download(`${name}-sheet.png`, encodePng(sheet().image), "image/png");
    case "sheet4x":
      return download(`${name}-sheet@4x.png`, encodePng(scaleNearest(sheet().image, 4)), "image/png");
    case "gif":
      return download(`${name}.gif`, encodeGif(frames.map((i) => ({ image: composite(s, s.frames[i]!.id, { includeNonExportable: false }), delayMs: s.frames[i]!.durationMs })), { scale: 4, loop: true }), "image/gif");
    case "aseprite": {
      const sh = sheet();
      download(`${name}-sheet.png`, encodePng(sh.image), "image/png");
      return download(`${name}-sheet.json`, JSON.stringify(asepriteJson(s, sh, `${name}-sheet.png`), null, 2), "application/json");
    }
    case "godot": {
      const sh = sheet();
      download(`${name}-sheet.png`, encodePng(sh.image), "image/png");
      return download(`${name}.tres`, godotSpriteFrames(s, sh, `res://${name}-sheet.png`), "text/plain");
    }
    case "phaser": {
      const sh = sheet();
      download(`${name}-sheet.png`, encodePng(sh.image), "image/png");
      return download(`${name}-phaser.json`, JSON.stringify(phaserFiles(s, sh, `${name}-sheet.png`, name), null, 2), "application/json");
    }
    case "unity": {
      const sh = sheet();
      download(`${name}-sheet.png`, encodePng(sh.image), "image/png");
      return download(`${name}-unity.json`, JSON.stringify(unitySlices(s, sh, `${name}-sheet.png`), null, 2), "application/json");
    }
  }
}
