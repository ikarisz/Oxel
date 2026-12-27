import {
  asepriteJson,
  composite,
  decodePxl,
  encodeGif,
  encodePng,
  encodePxl,
  godotSpriteFrames,
  heightFromSilhouette,
  newId,
  normalMap,
  packSheet,
  phaserFiles,
  range,
  readRegion,
  resolveCel,
  scaleNearest,
  spriteRegion,
  unitySlices,
  celKey,
  encodePixels,
  parseHex,
  type Sprite,
} from "@oxel/core";
import { agent } from "./agent";
import {
  basename,
  confirmDialog,
  dirname,
  download,
  joinPath,
  native,
  pickOpen,
  pickSave,
  readFile,
  recordRecentWork,
  writeFile,
} from "./native";
import { fitZoom, useStore } from "./store";

const PXL = [{ name: "Oxel document", extensions: ["pxl"] }];
const IMAGES = [{ name: "Images", extensions: ["png", "webp", "jpg", "jpeg"] }];

/** Render a crisp small nearest-neighbor PNG data URL for the Recent Works gallery. */
export function makeSpriteThumbnail(sprite: Sprite | null, maxDim = 96): string | undefined {
  if (!sprite || sprite.frames.length === 0) return undefined;
  try {
    const img = composite(sprite, sprite.frames[0]!.id, { includeNonExportable: false });
    const src = document.createElement("canvas");
    src.width = img.width;
    src.height = img.height;
    src.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);

    const scale = img.width <= maxDim && img.height <= maxDim
      ? Math.max(1, Math.floor(Math.min(maxDim / img.width, maxDim / img.height)))
      : Math.min(maxDim / img.width, maxDim / img.height);
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const out = document.createElement("canvas");
    out.width = w;
    out.height = h;
    const g = out.getContext("2d")!;
    g.imageSmoothingEnabled = false;
    g.drawImage(src, 0, 0, w, h);
    return out.toDataURL("image/png");
  } catch {
    return undefined;
  }
}

async function rememberDoc(path: string, sprite: Sprite | null) {
  await recordRecentWork({
    path,
    name: basename(path).replace(/\.pxl$/i, ""),
    width: sprite?.width,
    height: sprite?.height,
    frameCount: sprite?.frames.length,
    layerCount: sprite?.layers.length,
    colorMode: sprite?.colorMode,
    updatedAt: Date.now(),
    thumbnail: makeSpriteThumbnail(sprite),
  });
}

/** Prompt the user if the open document has unsaved edits. Returns true if safe to proceed. */
export async function confirmDiscardIfDirty(action = "continue"): Promise<boolean> {
  const s = useStore.getState().session;
  if (!s || !s.dirty) return true;
  return confirmDialog(`"${s.name}" has unsaved changes. Discard changes and ${action}?`, "Unsaved changes");
}

export async function closeDocument(): Promise<boolean> {
  if (!(await confirmDiscardIfDirty("close the document"))) return false;
  agent.reset(null);
  useStore.getState().close();
  return true;
}

export function newDocument() {
  const s = useStore.getState().open();
  agent.reset(s);
  return s;
}

export async function newDocumentConfirmed() {
  if (!(await confirmDiscardIfDirty("open a new document"))) return null;
  return newDocument();
}

export async function openPath(path: string, opts?: { skipConfirm?: boolean }) {
  if (!opts?.skipConfirm && !(await confirmDiscardIfDirty(`open "${basename(path)}"`))) return null;
  try {
    const bytes = await readFile(path);
    const doc = decodePxl(bytes);
    const s = useStore.getState().open(doc, path);
    agent.reset(s);
    await rememberDoc(path, doc.sprite);
    return s;
  } catch (err) {
    useStore.getState().set({ status: `Could not open ${basename(path)}: ${String(err)}` });
    throw err;
  }
}

export async function openDialog() {
  try {
    const p = await pickOpen(PXL);
    if (p) await openPath(p);
  } catch (err) {
    useStore.getState().set({ status: `Open failed: ${String(err)}` });
  }
}

export async function openDroppedPxl(name: string, bytes: Uint8Array) {
  if (!(await confirmDiscardIfDirty(`open "${name}"`))) return null;
  try {
    const doc = decodePxl(bytes);
    const s = useStore.getState().open(doc, null);
    s.title = name.replace(/\.pxl$/i, "");
    agent.reset(s);
    useStore.getState().set({ status: `Opened ${name}` });
    return s;
  } catch (err) {
    useStore.getState().set({ status: `Could not decode ${name}: ${String(err)}` });
    return null;
  }
}

export async function openDemo() {
  if (!(await confirmDiscardIfDirty("open the Lyra demo"))) return;
  try {
    const res = await fetch("/lyra.pxl");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const s = useStore.getState().open(decodePxl(bytes));
    s.title = "Lyra";
    agent.reset(s);
    useStore.getState().set({ previewTag: "run", playing: true, frame: 1 });
  } catch (err) {
    useStore.getState().set({ status: `Could not open demo: ${String(err)}` });
  }
}

/** Import an image file (PNG/WebP/JPEG) as a new RGBA sprite or a layer in the active document. */
export async function importImageFile(file: File, asNewDoc = false): Promise<void> {
  try {
    if (asNewDoc && !(await confirmDiscardIfDirty("import image"))) return;
    const bmp = await createImageBitmap(file);
    const w = Math.min(1024, bmp.width);
    const h = Math.min(1024, bmp.height);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d")!;
    g.imageSmoothingEnabled = false;
    g.drawImage(bmp, 0, 0, w, h);
    const rgba = g.getImageData(0, 0, w, h).data;
    const packed = new Uint32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const r = rgba[i * 4]!;
      const gr = rgba[i * 4 + 1]!;
      const b = rgba[i * 4 + 2]!;
      const a = rgba[i * 4 + 3]!;
      packed[i] = a === 0 ? 0 : (((r << 24) | (gr << 16) | (b << 8) | a) >>> 0);
    }

    const st = useStore.getState();
    let ses = st.session;
    if (asNewDoc || !ses || !ses.doc.sprite) {
      ses = newDocument();
      ses.title = file.name.replace(/\.[^.]+$/, "");
      const fid = newId("frm");
      const lid = newId("lyr");
      ses.dispatchBatch(
        [
          { t: "sprite.create", width: w, height: h, colorMode: "rgba", palette: [0, parseHex("#14101e"), parseHex("#f2eee6")], frameId: fid },
          {
            t: "layer.add",
            index: 0,
            layer: {
              id: lid,
              name: ses.title || "Imported",
              role: "base",
              kind: "raster",
              visible: true,
              locked: false,
              alphaLock: false,
              opacity: 1,
              blend: "normal",
              clipToBelow: false,
              exportable: true,
            },
          },
          { t: "cel.patch", layerId: lid, frameId: fid, region: { x: 0, y: 0, w, h }, data: encodePixels(packed) },
        ],
        "import image",
      );
      ses.markClean();
      useStore.getState().set({ zoom: fitZoom(w, h), color: "#14101e", secondaryColor: "#f2eee6", status: `Imported ${file.name} (${w}×${h})` });
      return;
    }

    const sp = ses.doc.sprite;
    if (sp.colorMode === "rgba") {
      const lid = newId("lyr");
      const fid = sp.frames[st.frame]?.id ?? sp.frames[0]!.id;
      const cw = Math.min(w, sp.width);
      const ch = Math.min(h, sp.height);
      const cropped = new Uint32Array(cw * ch);
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) cropped[y * cw + x] = packed[y * w + x]!;
      }
      ses.dispatchBatch(
        [
          {
            t: "layer.add",
            index: sp.layers.length,
            layer: {
              id: lid,
              name: file.name.replace(/\.[^.]+$/, ""),
              role: "base",
              kind: "raster",
              visible: true,
              locked: false,
              alphaLock: false,
              opacity: 1,
              blend: "normal",
              clipToBelow: false,
              exportable: true,
            },
          },
          { t: "cel.patch", layerId: lid, frameId: fid, region: { x: 0, y: 0, w: cw, h: ch }, data: encodePixels(cropped) },
        ],
        "import layer",
      );
      useStore.getState().set({ layerId: lid, status: `Imported ${file.name} as layer` });
    } else {
      // Indexed sprite: load into references and pixelize cleanly via existing core tool
      const c2 = document.createElement("canvas");
      c2.width = w;
      c2.height = h;
      c2.getContext("2d")!.drawImage(bmp, 0, 0, w, h);
      const url = c2.toDataURL("image/png");
      const id = newId("ref");
      ses.refs.push({ id, name: file.name, image: { width: w, height: h, data: rgba }, png: url.slice(url.indexOf(",") + 1) });
      await ses.tool("pixelize_reference", { ref: id, layer: st.layerId ?? undefined, fit: "contain" });
      useStore.getState().set({ status: `Imported & pixelized ${file.name}` });
    }
  } catch (err) {
    useStore.getState().set({ status: `Import failed: ${String(err)}` });
  }
}

export async function importImageDialog(asNewDoc = false): Promise<void> {
  if (native) {
    const p = await pickOpen(IMAGES);
    if (!p) return;
    try {
      const bytes = await readFile(p);
      const ext = p.split(".").pop()?.toLowerCase() ?? "png";
      const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "webp" ? "image/webp" : "image/png";
      const file = new File([new Uint8Array(bytes)], basename(p), { type: mime });
      await importImageFile(file, asNewDoc);
    } catch (err) {
      useStore.getState().set({ status: `Could not import ${basename(p)}: ${String(err)}` });
    }
    return;
  }
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/png,image/webp,image/jpeg";
  input.onchange = () => {
    const f = input.files?.[0];
    if (f) void importImageFile(f, asNewDoc);
  };
  input.click();
}

/** Save to the current path, or ask for one. Returns the path, or null when cancelled. */
export async function save(saveAs = false, path?: string, throwOnError = false): Promise<string | null> {
  const s = useStore.getState().session;
  if (!s) return null;
  try {
    const bytes = encodePxl(s.doc);
    if (!native) {
      download(`${s.name}.pxl`, bytes);
      s.markClean();
      useStore.getState().set({ status: `Downloaded ${s.name}.pxl` });
      return null;
    }
    const target = path ?? (!saveAs && s.path ? s.path : await pickSave(`${s.name}.pxl`, PXL));
    if (!target) return null;
    const final = /\.pxl$/i.test(target) ? target : `${target}.pxl`;
    await writeFile(final, bytes);
    s.markSaved(final);
    await rememberDoc(final, s.doc.sprite);
    useStore.getState().set({ status: `Saved ${basename(final)}` });
    // Trigger Game Engine Live Auto-Sync if configured
    void import("./features/pipeline/pipeline-store").then(({ usePipelineStore }) => {
      const ps = usePipelineStore.getState();
      if (ps.sync.enabled && ps.sync.targetDir.trim()) {
        void ps.runSyncNow();
      }
    });
    return final;
  } catch (err) {
    useStore.getState().set({ status: `Save failed: ${String(err)}` });
    if (throwOnError) throw err;
    return null;
  }
}

export type ExportKind = "sheet" | "sheet4x" | "gif" | "aseprite" | "godot" | "phaser" | "unity" | "frame";
export const EXPORTS: { kind: ExportKind; label: string; ext: string }[] = [
  { kind: "sheet", label: "Sprite sheet PNG", ext: "png" },
  { kind: "sheet4x", label: "Sprite sheet PNG (4×)", ext: "png" },
  { kind: "gif", label: "Animated GIF", ext: "gif" },
  { kind: "frame", label: "Current frame PNG", ext: "png" },
  { kind: "aseprite", label: "Aseprite sheet + JSON", ext: "png" },
  { kind: "godot", label: "Godot SpriteFrames", ext: "png" },
  { kind: "phaser", label: "Phaser atlas", ext: "png" },
  { kind: "unity", label: "Unity slices", ext: "png" },
];

export interface ExportOptions {
  tag?: string | null;
  scale?: number;
  padding?: number;
  columns?: number;
  includeNormalSheet?: boolean;
}

function framesOf(s: Sprite, tag: string | null) {
  const t = s.tags.find((x) => x.name === tag);
  return t ? range(t.from, t.to, "forward") : s.frames.map((_, i) => i);
}

function buildNormalSheet(s: Sprite, frames: number[], columns: number, padding: number) {
  const cols = Math.max(1, Math.min(columns, frames.length));
  const rows = Math.ceil(frames.length / cols);
  const w = cols * s.width + Math.max(0, cols - 1) * padding;
  const h = rows * s.height + Math.max(0, rows - 1) * padding;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 128;
    data[i + 1] = 128;
    data[i + 2] = 255;
    data[i + 3] = 0;
  }
  frames.forEach((fi, idx) => {
    const f = s.frames[fi]!;
    const flat = composite(s, f.id, { includeNonExportable: false });
    const solid = new Uint8Array(s.width * s.height);
    for (let p = 0; p < solid.length; p++) solid[p] = flat.data[p * 4 + 3]! > 0 ? 1 : 0;
    const nm = normalMap(heightFromSilhouette(solid, s.width, s.height), solid, s.width, s.height);
    // Also check if sprite has a dedicated "normal" role layer on this frame
    const normLayer = s.layers.find((l) => l.role === "normal" && l.visible);
    if (normLayer && s.colorMode === "rgba") {
      const g = readRegion(s, resolveCel(s, celKey(normLayer.id, f.id)), spriteRegion(s));
      for (let p = 0; p < g.length; p++) {
        const v = g[p]!;
        if ((v & 0xff) > 0) nm[p] = v;
      }
    }
    const cx = (idx % cols) * (s.width + padding);
    const cy = Math.floor(idx / cols) * (s.height + padding);
    for (let y = 0; y < s.height; y++) {
      for (let x = 0; x < s.width; x++) {
        const v = nm[y * s.width + x]!;
        const di = ((cy + y) * w + (cx + x)) * 4;
        data[di] = (v >>> 24) & 0xff;
        data[di + 1] = (v >>> 16) & 0xff;
        data[di + 2] = (v >>> 8) & 0xff;
        data[di + 3] = v & 0xff;
      }
    }
  });
  return { width: w, height: h, data };
}

/** Files for an export, named relative to the chosen file's stem. */
export function exportFiles(
  s: Sprite,
  kind: ExportKind,
  stem: string,
  tag: string | null,
  frame: number,
  opts: ExportOptions = {},
): { name: string; data: Uint8Array | string }[] {
  const frames = framesOf(s, tag);
  const scale = Math.max(1, Math.min(8, Math.round(opts.scale ?? (kind === "sheet4x" || kind === "gif" ? 4 : 1))));
  const padding = Math.max(0, Math.min(32, Math.round(opts.padding ?? 0)));
  const columns = Math.max(1, Math.min(frames.length || 1, Math.round(opts.columns ?? Math.min(frames.length || 1, 8))));
  const sheet = () => packSheet(s, { frames, columns, padding });
  const flat = (i: number) => composite(s, s.frames[i]!.id, { includeNonExportable: false });
  const maybeScale = (img: { width: number; height: number; data: Uint8ClampedArray }) => (scale > 1 ? scaleNearest(img, scale) : img);

  const out: { name: string; data: Uint8Array | string }[] = [];
  switch (kind) {
    case "frame":
      out.push({ name: `${stem}.png`, data: encodePng(maybeScale(flat(frame))) });
      break;
    case "sheet":
    case "sheet4x":
      out.push({ name: `${stem}.png`, data: encodePng(maybeScale(sheet().image)) });
      break;
    case "gif":
      out.push({
        name: `${stem}.gif`,
        data: encodeGif(
          frames.map((i) => ({ image: flat(i), delayMs: s.frames[i]!.durationMs })),
          { scale, loop: true },
        ),
      });
      break;
    case "aseprite": {
      const sh = sheet();
      out.push(
        { name: `${stem}.png`, data: encodePng(sh.image) },
        { name: `${stem}.json`, data: JSON.stringify(asepriteJson(s, sh, `${stem}.png`), null, 2) },
      );
      break;
    }
    case "godot": {
      const sh = sheet();
      out.push(
        { name: `${stem}.png`, data: encodePng(sh.image) },
        { name: `${stem}.tres`, data: godotSpriteFrames(s, sh, `res://${stem}.png`) },
      );
      break;
    }
    case "phaser": {
      const sh = sheet();
      out.push(
        { name: `${stem}.png`, data: encodePng(sh.image) },
        { name: `${stem}.json`, data: JSON.stringify(phaserFiles(s, sh, `${stem}.png`, stem), null, 2) },
      );
      break;
    }
    case "unity": {
      const sh = sheet();
      out.push(
        { name: `${stem}.png`, data: encodePng(sh.image) },
        { name: `${stem}.json`, data: JSON.stringify(unitySlices(s, sh, `${stem}.png`), null, 2) },
      );
      break;
    }
  }
  if (opts.includeNormalSheet && kind !== "gif" && kind !== "frame") {
    const nm = buildNormalSheet(s, frames, columns, padding);
    out.push({ name: `${stem}_n.png`, data: encodePng(kind === "sheet" || kind === "sheet4x" ? maybeScale(nm) : nm) });
  }
  return out;
}

/** Export to `path` (no dialog) or ask where. Returns written paths. Never mutates `store.previewTag`. */
export async function exportAs(
  kind: ExportKind,
  path?: string,
  opts: ExportOptions = {},
  throwOnError = false,
): Promise<string[]> {
  const { session, previewTag, frame } = useStore.getState();
  const s = session?.doc.sprite;
  if (!session || !s) return [];
  const tag = opts.tag !== undefined ? opts.tag : previewTag;
  const ext = EXPORTS.find((e) => e.kind === kind)!.ext;
  const base = tag ? `${session.name}-${tag}` : session.name;
  try {
    const files = exportFiles(s, kind, base, tag, frame, opts);
    if (!native) {
      for (const f of files) download(f.name, f.data);
      useStore.getState().set({ status: `Downloaded ${files.map((f) => f.name).join(", ")}` });
      return [];
    }
    const target = path ?? (await pickSave(`${base}.${kind === "gif" ? "gif" : ext}`, [{ name: kind.toUpperCase(), extensions: [kind === "gif" ? "gif" : ext] }]));
    if (!target) return [];
    const dir = dirname(target);
    const stem = basename(target).replace(/\.[^.]+$/, "");
    const finalFiles = exportFiles(s, kind, stem, tag, frame, opts);
    const written: string[] = [];
    for (const f of finalFiles) {
      const p = joinPath(dir, f.name);
      await writeFile(p, f.data);
      written.push(p);
    }
    useStore.getState().set({ status: `Exported ${written.map(basename).join(", ")}` });
    return written;
  } catch (err) {
    useStore.getState().set({ status: `Export failed: ${String(err)}` });
    if (throwOnError) throw err;
    return [];
  }
}
