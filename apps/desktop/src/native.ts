/**
 * Bridge to the Rust side. Everything degrades gracefully in a plain browser (`pnpm dev`)
 * so the UI can be developed and tested without the native shell.
 */
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";

export const native = isTauri();
export const isMac = /Mac/i.test(navigator.userAgent);
export const mod = isMac ? "⌘" : "Ctrl+";

export async function pickOpen(filters: { name: string; extensions: string[] }[]): Promise<string | null> {
  if (!native) return null;
  try {
    return (await invoke<string | null>("pick_open_file", { filters })) ?? null;
  } catch {
    const r = await openDialog({ multiple: false, directory: false, filters });
    return typeof r === "string" ? r : null;
  }
}

export async function pickSave(defaultPath: string, filters: { name: string; extensions: string[] }[]): Promise<string | null> {
  if (!native) return null;
  try {
    return (await invoke<string | null>("pick_save_file", { defaultPath, filters })) ?? null;
  } catch {
    return (await saveDialog({ defaultPath, filters })) ?? null;
  }
}

// Browser fallback IndexedDB/in-memory blob store for Raw Asset Vault when running via `pnpm dev`
const browserVaultBlobs = new Map<string, Uint8Array>();
const BROWSER_VAULT_INDEX_KEY = "oxel.raw-vault.index.v1";

function openVaultIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open("oxel_raw_vault_v1", 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains("blobs")) {
          req.result.createObjectStore("blobs");
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function vaultPutBlob(id: string, data: Uint8Array): Promise<void> {
  if (native) {
    await invoke("vault_put_blob", data, { headers: { "x-id": encodeURIComponent(id) } });
    return;
  }
  const copy = new Uint8Array(data);
  browserVaultBlobs.set(id, copy);
  const db = await openVaultIdb();
  if (db) {
    await new Promise<void>((resolve) => {
      const tx = db.transaction("blobs", "readwrite");
      tx.objectStore("blobs").put(copy, id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }
}

export async function vaultGetBlob(id: string): Promise<Uint8Array> {
  if (native) {
    const buf = await invoke<ArrayBuffer>("vault_get_blob", { id });
    return new Uint8Array(buf);
  }
  const mem = browserVaultBlobs.get(id);
  if (mem) return mem;
  const db = await openVaultIdb();
  if (db) {
    const hit = await new Promise<Uint8Array | null>((resolve) => {
      const tx = db.transaction("blobs", "readonly");
      const req = tx.objectStore("blobs").get(id);
      req.onsuccess = () => resolve(req.result instanceof Uint8Array ? req.result : req.result ? new Uint8Array(req.result) : null);
      req.onerror = () => resolve(null);
    });
    if (hit) {
      browserVaultBlobs.set(id, hit);
      return hit;
    }
  }
  throw new Error(`Vault asset blob "${id}" not found`);
}

export async function vaultDeleteBlob(id: string): Promise<boolean> {
  if (native) {
    return invoke<boolean>("vault_delete_blob", { id });
  }
  const existed = browserVaultBlobs.delete(id);
  const db = await openVaultIdb();
  if (db) {
    await new Promise<void>((resolve) => {
      const tx = db.transaction("blobs", "readwrite");
      tx.objectStore("blobs").delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }
  return existed;
}

export async function vaultReadIndex(): Promise<string> {
  if (native) {
    return invoke<string>("vault_read_index");
  }
  try {
    return typeof localStorage !== "undefined" ? (localStorage.getItem(BROWSER_VAULT_INDEX_KEY) ?? "[]") : "[]";
  } catch {
    return "[]";
  }
}

export async function vaultWriteIndex(json: string): Promise<void> {
  if (native) {
    await invoke("vault_write_index", { json });
    return;
  }
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(BROWSER_VAULT_INDEX_KEY, json);
  } catch {
    /* ignore */
  }
}

export async function getLaunchFile(): Promise<string | null> {
  if (!native) return null;
  try {
    return (await invoke<string | null>("get_launch_file")) ?? null;
  } catch {
    return null;
  }
}

export async function confirmDialog(message: string, title = "Unsaved changes"): Promise<boolean> {
  if (!native) return window.confirm(message);
  try {
    return await ask(message, { title, kind: "warning" });
  } catch {
    return window.confirm(message);
  }
}

export async function setWindowTitle(title: string): Promise<void> {
  document.title = title;
  if (!native) return;
  try {
    await getCurrentWindow().setTitle(title);
  } catch {
    /* ignore */
  }
}

export function onWindowClose(shouldClose: () => Promise<boolean> | boolean): () => void {
  if (!native) {
    const beforeUnload = (e: BeforeUnloadEvent) => {
      const ok = shouldClose();
      if (ok === false) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }
  let unlisten: (() => void) | null = null;
  let active = true;
  void getCurrentWindow()
    .onCloseRequested(async (event) => {
      const ok = await shouldClose();
      if (!ok) event.preventDefault();
    })
    .then((fn) => {
      if (active) unlisten = fn;
      else fn();
    })
    .catch(() => {});
  return () => {
    active = false;
    unlisten?.();
  };
}

export async function readFile(path: string): Promise<Uint8Array> {
  const buf = await invoke<ArrayBuffer>("read_file", { path });
  return new Uint8Array(buf);
}

export async function writeFile(path: string, data: Uint8Array | string): Promise<void> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  await invoke("write_file", bytes, { headers: { "x-path": encodeURIComponent(path) } });
}

export async function readOxcelFile(path: string): Promise<string> {
  if (native) return invoke<string>("read_oxcel", { path });
  throw new Error("read_oxcel requires desktop app");
}

export async function writeOxcelFile(path: string, content: string): Promise<string> {
  if (native) return invoke<string>("write_oxcel", { path, content });
  throw new Error("write_oxcel requires desktop app");
}

/** Browser fallback for saving: a download. */
export function download(name: string, data: Uint8Array | string, type = "application/octet-stream") {
  const blob = new Blob([typeof data === "string" ? data : new Uint8Array(data)], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export const basename = (p: string) => p.split(/[\\/]/).pop() ?? p;
export const dirname = (p: string) => p.slice(0, Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")));
export const joinPath = (dir: string, name: string) => (dir ? `${dir}${dir.includes("\\") ? "\\" : "/"}${name}` : name);

export type Provider = "anthropic" | "openai" | "google" | "openrouter";
export interface KeyInfo {
  hasKey: boolean;
  provider: Provider | null;
  savedProviders?: Provider[];
  envFallback?: boolean;
  source?: "keychain" | "env" | null;
}
export interface DetectedModel {
  id: string;
  name: string;
  provider: Provider;
}

export const keyStatus = () => (native ? invoke<boolean>("key_status") : Promise.resolve(false));
export const keyInfo = () => (native ? invoke<KeyInfo>("key_info") : Promise.resolve({ hasKey: false, provider: null }));
export const keySet = (key: string, provider?: Provider) =>
  invoke<KeyInfo>("key_set", provider ? { key, provider } : { key });
export const keySelectProvider = (provider: Provider) => invoke<KeyInfo>("key_select_provider", { provider });
export const keyClear = (provider?: Provider) =>
  invoke<void>("key_clear", provider ? { provider } : {});
export const detectModels = (provider?: Provider) =>
  native ? invoke<DetectedModel[]>("detect_models", provider ? { provider } : {}) : Promise.resolve([]);

export interface McpInfo {
  running: boolean;
  ready?: boolean;
  url: string;
  token: string;
  exe: string;
}
export const mcpInfo = (): Promise<McpInfo | null> =>
  native ? invoke<McpInfo>("mcp_info").catch(() => null) : Promise.resolve(null);

export const rotateMcpToken = (): Promise<McpInfo | null> =>
  native ? invoke<McpInfo>("rotate_mcp_token").catch(() => null) : Promise.resolve(null);

export function onMcpRequest(handler: (body: string) => Promise<string>) {
  if (!native) return () => {};
  const un = listen<{ id: number; body: string }>("mcp-request", async (e) => {
    let out = "";
    try {
      out = await handler(e.payload.body);
    } catch (err) {
      const code = err instanceof SyntaxError ? -32700 : -32603;
      out = JSON.stringify({ jsonrpc: "2.0", id: null, error: { code, message: String(err) } });
    }
    try {
      await invoke("mcp_respond", { id: e.payload.id, body: out });
    } catch {
      /* ignore closed bridge */
    }
  }).then((fn) => {
    void invoke("mcp_ready").catch(() => {});
    return fn;
  });
  return () => void un.then((f) => f());
}

/* ---------- Recent Works IPC + localStorage fallback ---------- */

export interface RecentWork {
  path: string;
  name: string;
  width?: number;
  height?: number;
  frameCount?: number;
  layerCount?: number;
  colorMode?: "indexed" | "rgba";
  updatedAt: number;
  thumbnail?: string;
  exists?: boolean;
}

const RECENT_WORKS_KEY = "oxel.recentWorks.v2";
const LEGACY_RECENT_KEY = "oxel.recent";

function loadLocalRecent(): RecentWork[] {
  try {
    const raw = localStorage.getItem(RECENT_WORKS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as RecentWork[];
      if (Array.isArray(parsed)) return parsed.filter((w) => w && typeof w.path === "string");
    }
    const legacy = localStorage.getItem(LEGACY_RECENT_KEY);
    if (legacy) {
      const paths = JSON.parse(legacy) as string[];
      if (Array.isArray(paths)) {
        return paths.map((p, i) => ({
          path: p,
          name: basename(p).replace(/\.pxl$/i, ""),
          updatedAt: Date.now() - i * 60_000,
          exists: true,
        }));
      }
    }
  } catch {
    /* storage unavailable */
  }
  return [];
}

function saveLocalRecent(items: RecentWork[]) {
  try {
    const trimmed = items.slice(0, 16);
    localStorage.setItem(RECENT_WORKS_KEY, JSON.stringify(trimmed));
    localStorage.setItem(LEGACY_RECENT_KEY, JSON.stringify(trimmed.map((x) => x.path)));
  } catch {
    /* storage unavailable */
  }
}

export async function listRecentWorks(): Promise<RecentWork[]> {
  if (native) {
    try {
      const res = await invoke<RecentWork[]>("list_recent_works");
      if (Array.isArray(res)) {
        saveLocalRecent(res);
        return res;
      }
    } catch {
      /* fallback to local cache */
    }
  }
  return loadLocalRecent();
}

export async function recordRecentWork(entry: Omit<RecentWork, "updatedAt" | "exists"> & { updatedAt?: number }): Promise<RecentWork[]> {
  const full: RecentWork = { ...entry, updatedAt: entry.updatedAt ?? Date.now(), exists: true };
  const local = [full, ...loadLocalRecent().filter((x) => x.path !== full.path)].slice(0, 16);
  saveLocalRecent(local);
  if (native) {
    try {
      const res = await invoke<RecentWork[]>("record_recent_work", {
        entry: {
          path: full.path,
          name: full.name,
          width: full.width,
          height: full.height,
          frameCount: full.frameCount,
          layerCount: full.layerCount,
          colorMode: full.colorMode,
          thumbnail: full.thumbnail,
        },
      });
      if (Array.isArray(res)) {
        saveLocalRecent(res);
        return res;
      }
    } catch {
      /* fallback kept in localStorage */
    }
  }
  return local;
}

export async function removeRecentWork(path: string): Promise<RecentWork[]> {
  const local = loadLocalRecent().filter((x) => x.path !== path);
  saveLocalRecent(local);
  if (native) {
    try {
      const res = await invoke<RecentWork[]>("remove_recent_work", { path });
      if (Array.isArray(res)) {
        saveLocalRecent(res);
        return res;
      }
    } catch {
      /* ignore */
    }
  }
  return local;
}

/* ---------- Workspace Roots ---------- */

export const grantWorkspaceRoot = () => (native ? invoke<string | null>("grant_workspace_root").catch(() => null) : Promise.resolve(null));
export const listAllowedRoots = () => (native ? invoke<string[]>("list_allowed_roots").catch(() => []) : Promise.resolve([]));
export const removeAllowedRoot = (path: string) =>
  native ? invoke<string[]>("remove_allowed_root", { path }).catch(() => []) : Promise.resolve([]);

/* ---------- Anthropic / BYOK streaming fetch via Rust ---------- */

type Ev =
  | { k: "head"; status: number; headers: [string, string][] }
  | { k: "chunk"; b64: string }
  | { k: "end" }
  | { k: "error"; message: string };

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

let fetchSeq = 0;

export interface LocalAssetEntry {
  name: string;
  path: string;
  ext: string;
  size_bytes: number;
  folder: string;
}

export async function scanLocalAssets(kind: "3d" | "audio" | "image" | "all" = "3d"): Promise<LocalAssetEntry[]> {
  if (!native) return [];
  try {
    return await invoke<LocalAssetEntry[]>("scan_local_assets", { kind });
  } catch {
    return [];
  }
}

export async function readLocalAsset(path: string): Promise<Uint8Array> {
  if (!native) throw new Error("Local PC scan requires desktop app");
  const buf = await invoke<ArrayBuffer>("read_local_asset", { path });
  return new Uint8Array(buf);
}

/**
 * `fetch` for the LLM SDK: requests go through Rust, which adds the API key from the
 * OS keychain and streams the response back. Supports AbortSignal cancellation.
 */
export const claudeFetch: typeof fetch = async (input, init) => {
  const req = new Request(input, init);
  const signal = init?.signal ?? req.signal;
  if (signal?.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError");
  }
  const headers: [string, string][] = [];
  req.headers.forEach((v, k) => headers.push([k, v]));
  const body = req.body ? await req.text() : null;
  const requestId = `req_${Date.now().toString(36)}_${++fetchSeq}`;

  return new Promise<Response>((resolve, reject) => {
    let ctrl: ReadableStreamDefaultController<Uint8Array> | null = null;
    let settled = false;
    let closed = false;

    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      const err = new DOMException("The operation was aborted.", "AbortError");
      void invoke("abort_claude_fetch", { requestId }).catch(() => {});
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      } else if (!closed) {
        closed = true;
        cleanup();
        try {
          ctrl?.error(err);
        } catch {
          /* already closed */
        }
      }
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    const stream = new ReadableStream<Uint8Array>({
      start: (c) => {
        ctrl = c;
      },
      cancel: () => {
        closed = true;
        cleanup();
        void invoke("abort_claude_fetch", { requestId }).catch(() => {});
      },
    });

    const ch = new Channel<Ev>();
    ch.onmessage = (ev) => {
      if (closed) return;
      switch (ev.k) {
        case "head":
          settled = true;
          resolve(new Response(stream, { status: ev.status, headers: ev.headers }));
          break;
        case "chunk":
          try {
            ctrl?.enqueue(b64(ev.b64));
          } catch {
            closed = true;
          }
          break;
        case "end":
          closed = true;
          cleanup();
          try {
            ctrl?.close();
          } catch {
            /* ignore */
          }
          break;
        case "error":
          closed = true;
          cleanup();
          if (!settled) {
            settled = true;
            reject(new TypeError(ev.message));
          } else {
            try {
              ctrl?.error(new TypeError(ev.message));
            } catch {
              /* ignore */
            }
          }
      }
    };

    invoke("claude_fetch", {
      req: { url: req.url, method: req.method, headers, body, requestId },
      on: ch,
    }).catch((e: unknown) => {
      if (closed) return;
      closed = true;
      cleanup();
      if (!settled) {
        settled = true;
        reject(new TypeError(String(e)));
      } else {
        try {
          ctrl?.error(new TypeError(String(e)));
        } catch {
          /* ignore */
        }
      }
    });
  });
};
