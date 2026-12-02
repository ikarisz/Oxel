import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { Document } from "../model/types";
import { deserializeSprite, serializeSprite, type SerializedSprite } from "./serialize";

export const PXL_FORMAT = 1;

interface PxlManifest {
  format: number;
  id: string;
  version: number;
  sprite: SerializedSprite | null;
}

/** `.pxl` project file: a zip holding document.json (docs/PLAN.md §8.3). */
export function encodePxl(doc: Document): Uint8Array {
  const manifest: PxlManifest = {
    format: PXL_FORMAT,
    id: doc.id,
    version: doc.version,
    sprite: doc.sprite ? serializeSprite(doc.sprite) : null,
  };
  return zipSync({ "document.json": strToU8(JSON.stringify(manifest)) }, { level: 6 });
}

export function decodePxl(bytes: Uint8Array): Document {
  const files = unzipSync(bytes);
  const json = files["document.json"];
  if (!json) throw new Error("invalid .pxl: missing document.json");
  const m = JSON.parse(strFromU8(json)) as PxlManifest;
  if (m.format !== PXL_FORMAT) throw new Error(`unsupported .pxl format ${m.format}`);
  return { id: m.id, version: m.version, sprite: m.sprite ? deserializeSprite(m.sprite) : null };
}
