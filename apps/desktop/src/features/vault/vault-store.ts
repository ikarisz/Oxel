import { composite, decodePng, decodePxl, decodeWav, encodePng, newId } from "@oxel/core";
import { create } from "zustand";
import {
  basename,
  readFile,
  vaultDeleteBlob,
  vaultGetBlob,
  vaultPutBlob,
  vaultReadIndex,
  vaultWriteIndex,
} from "../../native";
import { decodeOxcel } from "../brushes/oxcel-format";
import { countSceneTriangles, loadModelFromBytes } from "../convert3d/loader";

export type VaultCategory =
  | "sprite-pxl"
  | "image"
  | "audio"
  | "model-3d"
  | "brush-plugin"
  | "tilemap-data"
  | "font"
  | "shader-script"
  | "other";

export interface VaultItemMeta {
  id: string;
  name: string;
  ext: string;
  category: VaultCategory;
  mime: string;
  sizeBytes: number;
  addedAt: number;
  tags: string[];
  /** Human & AI readable summary of detected format/dimensions/duration/clips. */
  summary: string;
  width?: number;
  height?: number;
  frameCount?: number;
  durationSec?: number;
  sampleRate?: number;
  channels?: number;
  triangleCount?: number;
  animations?: string[];
  /** Optional small base64 data URL thumbnail for visual assets. */
  thumbDataUrl?: string;
}

function bytesToBase64DataUrl(pngBytes: Uint8Array, mime = "image/png"): string {
  let bin = "";
  for (let i = 0; i < pngBytes.length; i++) bin += String.fromCharCode(pngBytes[i]!);
  if (typeof btoa === "function") return `data:${mime};base64,${btoa(bin)}`;
  return "";
}

function asciiAt(bytes: Uint8Array, off: number, len: number): string {
  if (off + len > bytes.length) return "";
  let s = "";
  for (let i = 0; i < len; i++) s += String.fromCharCode(bytes[off + i]!);
  return s;
}

/** Pure magic-byte + deep structure classifier for any dropped raw game asset. */
export function classifyRawAsset(name: string, bytes: Uint8Array): Omit<VaultItemMeta, "id" | "addedAt"> {
  const cleanName = basename(name) || "unnamed";
  const dot = cleanName.lastIndexOf(".");
  const ext = dot >= 0 ? cleanName.slice(dot + 1).toLowerCase() : "";
  const sizeBytes = bytes.byteLength;

  // 1. Oxel .pxl document (ZIP magic PK\x03\x04 + decodePxl)
  if (ext === "pxl" || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    try {
      const doc = decodePxl(bytes);
      const sp = doc.sprite;
      if (sp) {
        let thumbDataUrl: string | undefined;
        if (sp.frames[0] && sp.width <= 512 && sp.height <= 512) {
          const flat = composite(sp, sp.frames[0].id);
          thumbDataUrl = bytesToBase64DataUrl(encodePng(flat));
        }
        return {
          name: cleanName,
          ext: ext || "pxl",
          category: "sprite-pxl",
          mime: "application/x-oxel-pxl",
          sizeBytes,
          tags: ["pxl", sp.colorMode, ...(sp.frames.length > 1 ? ["animated"] : ["static"])],
          summary: `Oxel Sprite ${sp.width}×${sp.height} (${sp.colorMode}, ${sp.frames.length} frame${sp.frames.length === 1 ? "" : "s"}, ${sp.layers.length} layer${sp.layers.length === 1 ? "" : "s"})`,
          width: sp.width,
          height: sp.height,
          frameCount: sp.frames.length,
          animations: sp.tags.map((t) => t.name),
          thumbDataUrl,
        };
      }
    } catch {
      // Not a valid .pxl zip, continue checks
    }
  }

  // 2. .oxcel Brush / Plugin package
  const headText = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, Math.min(bytes.length, 256)));
  if (ext === "oxcel" || headText.startsWith("OXCEL1")) {
    try {
      const fullText = new TextDecoder("utf-8").decode(bytes);
      const pkg = decodeOxcel(fullText);
      const nb = pkg.brushes?.length ?? 0;
      const np = pkg.plugins?.length ?? 0;
      return {
        name: cleanName,
        ext: ext || "oxcel",
        category: "brush-plugin",
        mime: "application/x-oxcel",
        sizeBytes,
        tags: ["oxcel", pkg.kind],
        summary: `Oxcel ${pkg.kind} "${pkg.name}" (${nb} brush${nb === 1 ? "" : "es"}, ${np} plugin${np === 1 ? "" : "s"})`,
      };
    } catch {
      // fall through
    }
  }

  // 3. PNG / JPEG / WebP / GIF / BMP / SVG Images
  const isPng = bytes.length >= 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71;
  const isJpg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isGif = asciiAt(bytes, 0, 4) === "GIF8";
  const isWebp = asciiAt(bytes, 0, 4) === "RIFF" && asciiAt(bytes, 8, 4) === "WEBP";
  const isBmp = asciiAt(bytes, 0, 2) === "BM";
  const isSvg = ext === "svg" || headText.trimStart().startsWith("<svg");

  if (isPng) {
    try {
      const img = decodePng(bytes);
      const thumbDataUrl = sizeBytes <= 350_000 ? bytesToBase64DataUrl(bytes, "image/png") : undefined;
      const kindTag = img.width <= 128 && img.height <= 128 ? "pixel-size" : "high-res";
      return {
        name: cleanName,
        ext: ext || "png",
        category: "image",
        mime: "image/png",
        sizeBytes,
        tags: ["png", "image", kindTag],
        summary: `PNG Image ${img.width}×${img.height}`,
        width: img.width,
        height: img.height,
        thumbDataUrl,
      };
    } catch {
      // fallback
    }
  }
  if (isJpg || isGif || isWebp || isBmp || isSvg || ["png", "jpg", "jpeg", "webp", "gif", "bmp"].includes(ext)) {
    const mime = isJpg
      ? "image/jpeg"
      : isGif
        ? "image/gif"
        : isWebp
          ? "image/webp"
          : isSvg
            ? "image/svg+xml"
            : isBmp
              ? "image/bmp"
              : "image/png";
    const thumbDataUrl = sizeBytes <= 350_000 ? bytesToBase64DataUrl(bytes, mime) : undefined;
    return {
      name: cleanName,
      ext: ext || "img",
      category: "image",
      mime,
      sizeBytes,
      tags: ["image", ext || mime.split("/")[1]!],
      summary: `${(ext || "IMAGE").toUpperCase()} Image (${(sizeBytes / 1024).toFixed(1)} KB)`,
      thumbDataUrl,
    };
  }

  // 4. Audio: WAV (RIFF....WAVE), OGG (OggS), MP3 (ID3 / FFFB), FLAC (fLaC)
  const isWav = asciiAt(bytes, 0, 4) === "RIFF" && asciiAt(bytes, 8, 4) === "WAVE";
  const isOgg = asciiAt(bytes, 0, 4) === "OggS";
  const isFlac = asciiAt(bytes, 0, 4) === "fLaC";
  const isMp3 = asciiAt(bytes, 0, 3) === "ID3" || (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0);
  if (isWav || isOgg || isFlac || isMp3 || ["wav", "ogg", "mp3", "flac"].includes(ext)) {
    if (isWav) {
      try {
        const wav = decodeWav(bytes, cleanName);
        return {
          name: cleanName,
          ext: "wav",
          category: "audio",
          mime: "audio/wav",
          sizeBytes,
          tags: ["audio", "wav", wav.channels === 1 ? "mono" : "stereo"],
          summary: `WAV Audio ${wav.durationSec.toFixed(2)}s · ${wav.sampleRate} Hz · ${wav.channels}ch`,
          durationSec: Number(wav.durationSec.toFixed(3)),
          sampleRate: wav.sampleRate,
          channels: wav.channels,
        };
      } catch {
        // fallback generic audio
      }
    }
    const fmt = isOgg ? "ogg" : isFlac ? "flac" : isMp3 ? "mp3" : ext || "audio";
    return {
      name: cleanName,
      ext: fmt,
      category: "audio",
      mime: `audio/${fmt}`,
      sizeBytes,
      tags: ["audio", fmt],
      summary: `${fmt.toUpperCase()} Audio (${(sizeBytes / 1024).toFixed(1)} KB)`,
    };
  }

  // 5. 3D Models: GLB (magic "glTF" = 0x46546C67), glTF, OBJ, FBX, DAE, MTL
  const isGlb = asciiAt(bytes, 0, 4) === "glTF";
  if (isGlb || ["glb", "gltf", "obj", "fbx", "dae", "mtl"].includes(ext)) {
    if (isGlb || ext === "glb" || ext === "gltf" || ext === "obj") {
      try {
        const scene = loadModelFromBytes(bytes, cleanName);
        const tris = countSceneTriangles(scene);
        const clips = scene.animations.map((a) => a.name);
        return {
          name: cleanName,
          ext: isGlb ? "glb" : ext,
          category: "model-3d",
          mime: isGlb ? "model/gltf-binary" : ext === "gltf" ? "model/gltf+json" : "model/obj",
          sizeBytes,
          tags: ["3d", isGlb ? "glb" : ext, ...(clips.length ? ["animated"] : [])],
          summary: `3D Model (${scene.meshes.length} mesh${scene.meshes.length === 1 ? "" : "es"}, ${tris} tris${clips.length ? `, clips: ${clips.join(", ")}` : ""})`,
          triangleCount: tris,
          animations: clips,
        };
      } catch {
        // e.g. binary FBX or unparsed 3D file
      }
    }
    return {
      name: cleanName,
      ext: ext || "3d",
      category: "model-3d",
      mime: "application/octet-stream",
      sizeBytes,
      tags: ["3d", ext || "model"],
      summary: `3D Asset (${(ext || "3D").toUpperCase()}, ${(sizeBytes / 1024).toFixed(1)} KB)`,
    };
  }

  // 6. Fonts (TTF / OTF / WOFF / WOFF2)
  const magic4 = asciiAt(bytes, 0, 4);
  if (
    magic4 === "wOFF" ||
    magic4 === "wOF2" ||
    magic4 === "OTTO" ||
    (bytes.length >= 4 && bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0) ||
    ["ttf", "otf", "woff", "woff2"].includes(ext)
  ) {
    return {
      name: cleanName,
      ext: ext || "font",
      category: "font",
      mime: `font/${ext || "ttf"}`,
      sizeBytes,
      tags: ["font", ext || "font"],
      summary: `Font Asset (${(ext || "TTF").toUpperCase()}, ${(sizeBytes / 1024).toFixed(1)} KB)`,
    };
  }

  // 7. Tilemaps & Engine Metadata (.tmj, .ldtk, .tres, .tpsheet, .atlas, .json)
  if (["tmj", "ldtk", "tres", "tpsheet", "atlas", "json"].includes(ext)) {
    const textSample = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, Math.min(bytes.length, 4096)));
    let kindDesc = `${ext.toUpperCase()} Data`;
    if (ext === "tmj" || textSample.includes('"tiledversion"')) kindDesc = "Tiled Map (.tmj)";
    else if (ext === "ldtk" || textSample.includes('"__header__"')) kindDesc = "LDtk Level Project";
    else if (ext === "tres" || textSample.startsWith("[gd_resource")) kindDesc = "Godot 4 Resource (.tres)";
    else if (textSample.includes('"frameTags"') || textSample.includes('"frames"')) kindDesc = "Sprite Atlas / Aseprite JSON";
    return {
      name: cleanName,
      ext,
      category: "tilemap-data",
      mime: "application/json",
      sizeBytes,
      tags: ["data", ext],
      summary: `${kindDesc} (${(sizeBytes / 1024).toFixed(1)} KB)`,
    };
  }

  // 8. Shaders & Scripts
  if (["glsl", "wgsl", "gdshader", "lua", "ts", "js", "mjs"].includes(ext)) {
    return {
      name: cleanName,
      ext,
      category: "shader-script",
      mime: "text/plain",
      sizeBytes,
      tags: ["code", ext],
      summary: `Shader / Script (${ext.toUpperCase()}, ${(sizeBytes / 1024).toFixed(1)} KB)`,
    };
  }

  return {
    name: cleanName,
    ext: ext || "raw",
    category: "other",
    mime: "application/octet-stream",
    sizeBytes,
    tags: ext ? ["raw", ext] : ["raw"],
    summary: `Raw File (${(sizeBytes / 1024).toFixed(1)} KB)`,
  };
}

export interface VaultStoreState {
  items: VaultItemMeta[];
  loaded: boolean;
  loadFromDisk(): Promise<void>;
  ingestBytes(name: string, bytes: Uint8Array, extraTags?: string[]): Promise<VaultItemMeta>;
  ingestFile(file: File): Promise<VaultItemMeta>;
  ingestPath(path: string): Promise<VaultItemMeta>;
  readBytes(id: string): Promise<Uint8Array>;
  updateTags(id: string, tags: string[]): Promise<void>;
  renameItem(id: string, name: string): Promise<void>;
  removeItem(id: string): Promise<boolean>;
}

async function persistIndex(items: VaultItemMeta[]) {
  await vaultWriteIndex(JSON.stringify(items));
}

export const useVaultStore = create<VaultStoreState>((set, get) => ({
  items: [],
  loaded: false,

  async loadFromDisk() {
    try {
      const raw = await vaultReadIndex();
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        set({ items: parsed as VaultItemMeta[], loaded: true });
        return;
      }
    } catch {
      /* ignore corrupt index */
    }
    set({ loaded: true });
  },

  async ingestBytes(name, bytes, extraTags = []) {
    if (!get().loaded) await get().loadFromDisk();
    const id = newId("vlt");
    const classified = classifyRawAsset(name, bytes);
    const mergedTags = [...new Set([...classified.tags, ...extraTags.map((t) => t.trim()).filter(Boolean)])];
    const meta: VaultItemMeta = {
      ...classified,
      id,
      tags: mergedTags,
      addedAt: Date.now(),
    };
    await vaultPutBlob(id, bytes);
    const next = [meta, ...get().items];
    set({ items: next });
    await persistIndex(next);
    return meta;
  },

  async ingestFile(file) {
    const buf = await file.arrayBuffer();
    return get().ingestBytes(file.name, new Uint8Array(buf));
  },

  async ingestPath(path) {
    const bytes = await readFile(path);
    return get().ingestBytes(basename(path), bytes);
  },

  async readBytes(id) {
    return vaultGetBlob(id);
  },

  async updateTags(id, tags) {
    const clean = [...new Set(tags.map((t) => t.trim()).filter(Boolean))];
    const next = get().items.map((it) => (it.id === id ? { ...it, tags: clean } : it));
    set({ items: next });
    await persistIndex(next);
  },

  async renameItem(id, name) {
    const trimmed = name.trim();
    if (!trimmed) return;
    const next = get().items.map((it) => (it.id === id ? { ...it, name: trimmed } : it));
    set({ items: next });
    await persistIndex(next);
  },

  async removeItem(id) {
    const existed = get().items.some((it) => it.id === id);
    if (!existed) return false;
    await vaultDeleteBlob(id).catch(() => false);
    const next = get().items.filter((it) => it.id !== id);
    set({ items: next });
    await persistIndex(next);
    return true;
  },
}));
