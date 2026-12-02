import { asepriteJson, composite, decodePxl, encodeGif, encodePng, encodePxl, godotSpriteFrames, packSheet, phaserFiles, range, scaleNearest, unitySlices, type Sprite } from "@oxel/core";
import { agent } from "./agent";
import { basename, dirname, download, joinPath, native, pickOpen, pickSave, readFile, writeFile } from "./native";
import { useStore } from "./store";

const PXL = [{ name: "Oxel document", extensions: ["pxl"] }];
const RECENT_KEY = "oxel.recent";

export function recentFiles(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
}
function remember(path: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([path, ...recentFiles().filter((p) => p !== path)].slice(0, 8)));
  } catch {
    /* storage unavailable */
  }
}

export function newDocument() {
  const s = useStore.getState().open();
  agent.reset(s);
  return s;
}

export async function openPath(path: string) {
  const doc = decodePxl(await readFile(path));
  const s = useStore.getState().open(doc, path);
  agent.reset(s);
  remember(path);
  return s;
}

export async function openDialog() {
  const p = await pickOpen(PXL);
  if (p) await openPath(p);
}

export async function openDemo() {
  const bytes = new Uint8Array(await (await fetch("/lyra.pxl")).arrayBuffer());
  const s = useStore.getState().open(decodePxl(bytes));
  s.title = "Lyra";
  agent.reset(s);
  useStore.getState().set({ previewTag: "run", playing: true, frame: 1 });
}

/** Save to the current path, or ask for one. Returns the path, or null when cancelled. */
export async function save(saveAs = false, path?: string): Promise<string | null> {
  const s = useStore.getState().session;
  if (!s) return null;
  const bytes = encodePxl(s.doc);
  if (!native) {
    download(`${s.name}.pxl`, bytes);
    return null;
  }
  const target = path ?? (!saveAs && s.path ? s.path : await pickSave(`${s.name}.pxl`, PXL));
  if (!target) return null;
  const final = /\.pxl$/i.test(target) ? target : `${target}.pxl`;
  await writeFile(final, bytes);
  s.markSaved(final);
  remember(final);
  useStore.getState().set({ status: `Saved ${basename(final)}` });
  return final;
}

export type ExportKind = "sheet" | "sheet4x" | "gif" | "aseprite" | "godot" | "phaser" | "unity" | "frame";
export const EXPORTS: { kind: ExportKind; label: string; ext: string }[] = [
  { kind: "sheet", label: "Sprite sheet PNG", ext: "png" },
  { kind: "sheet4x", label: "Sprite sheet PNG at 4x", ext: "png" },
  { kind: "gif", label: "Animated GIF", ext: "gif" },
  { kind: "frame", label: "Current frame PNG", ext: "png" },
  { kind: "aseprite", label: "Aseprite sheet + JSON", ext: "png" },
  { kind: "godot", label: "Godot SpriteFrames", ext: "png" },
  { kind: "phaser", label: "Phaser atlas", ext: "png" },
  { kind: "unity", label: "Unity slices", ext: "png" },
];

function framesOf(s: Sprite, tag: string | null) {
  const t = s.tags.find((x) => x.name === tag);
  return t ? range(t.from, t.to, "forward") : s.frames.map((_, i) => i);
}

/** Files for an export, named relative to the chosen file's stem. */
export function exportFiles(s: Sprite, kind: ExportKind, stem: string, tag: string | null, frame: number): { name: string; data: Uint8Array | string }[] {
  const frames = framesOf(s, tag);
  const sheet = () => packSheet(s, { frames, columns: Math.min(frames.length, 8) });
  const flat = (i: number) => composite(s, s.frames[i]!.id, { includeNonExportable: false });
  switch (kind) {
    case "frame":
      return [{ name: `${stem}.png`, data: encodePng(flat(frame)) }];
    case "sheet":
      return [{ name: `${stem}.png`, data: encodePng(sheet().image) }];
    case "sheet4x":
      return [{ name: `${stem}.png`, data: encodePng(scaleNearest(sheet().image, 4)) }];
    case "gif":
      return [{ name: `${stem}.gif`, data: encodeGif(frames.map((i) => ({ image: flat(i), delayMs: s.frames[i]!.durationMs })), { scale: 4, loop: true }) }];
    case "aseprite": {
      const sh = sheet();
      return [{ name: `${stem}.png`, data: encodePng(sh.image) }, { name: `${stem}.json`, data: JSON.stringify(asepriteJson(s, sh, `${stem}.png`), null, 2) }];
    }
    case "godot": {
      const sh = sheet();
      return [{ name: `${stem}.png`, data: encodePng(sh.image) }, { name: `${stem}.tres`, data: godotSpriteFrames(s, sh, `res://${stem}.png`) }];
    }
    case "phaser": {
      const sh = sheet();
      return [{ name: `${stem}.png`, data: encodePng(sh.image) }, { name: `${stem}.json`, data: JSON.stringify(phaserFiles(s, sh, `${stem}.png`, stem), null, 2) }];
    }
    case "unity": {
      const sh = sheet();
      return [{ name: `${stem}.png`, data: encodePng(sh.image) }, { name: `${stem}.json`, data: JSON.stringify(unitySlices(s, sh, `${stem}.png`), null, 2) }];
    }
  }
}

/** Export to `path` (no dialog) or ask where. Returns written paths. */
export async function exportAs(kind: ExportKind, path?: string): Promise<string[]> {
  const { session, previewTag, frame } = useStore.getState();
  const s = session?.doc.sprite;
  if (!session || !s) return [];
  const ext = EXPORTS.find((e) => e.kind === kind)!.ext;
  const base = previewTag ? `${session.name}-${previewTag}` : session.name;
  if (!native) {
    for (const f of exportFiles(s, kind, base, previewTag, frame)) download(f.name, f.data);
    return [];
  }
  const target = path ?? (await pickSave(`${base}.${kind === "gif" ? "gif" : ext}`, [{ name: kind.toUpperCase(), extensions: [kind === "gif" ? "gif" : ext] }]));
  if (!target) return [];
  const dir = dirname(target);
  const stem = basename(target).replace(/\.[^.]+$/, "");
  const written: string[] = [];
  for (const f of exportFiles(s, kind, stem, previewTag, frame)) {
    const p = joinPath(dir, f.name);
    await writeFile(p, f.data);
    written.push(p);
  }
  useStore.getState().set({ status: `Exported ${written.map(basename).join(", ")}` });
  return written;
}
