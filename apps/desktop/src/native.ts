/**
 * Bridge to the Rust side. Everything degrades gracefully in a plain browser (`pnpm dev`)
 * so the UI can be developed and tested without the native shell.
 */
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";

export const native = isTauri();
export const isMac = /Mac/i.test(navigator.userAgent);
export const mod = isMac ? "⌘" : "Ctrl+";

export async function pickOpen(filters: { name: string; extensions: string[] }[]): Promise<string | null> {
  if (!native) return null;
  const r = await openDialog({ multiple: false, directory: false, filters });
  return typeof r === "string" ? r : null;
}

export async function pickSave(defaultPath: string, filters: { name: string; extensions: string[] }[]): Promise<string | null> {
  if (!native) return null;
  return (await saveDialog({ defaultPath, filters })) ?? null;
}

export async function readFile(path: string): Promise<Uint8Array> {
  const buf = await invoke<ArrayBuffer>("read_file", { path });
  return new Uint8Array(buf);
}

export async function writeFile(path: string, data: Uint8Array | string): Promise<void> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  await invoke("write_file", bytes, { headers: { "x-path": encodeURIComponent(path) } });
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
}
export interface DetectedModel {
  id: string;
  name: string;
  provider: Provider;
}

export const keyStatus = () => (native ? invoke<boolean>("key_status") : Promise.resolve(false));
export const keyInfo = () => (native ? invoke<KeyInfo>("key_info") : Promise.resolve({ hasKey: false, provider: null }));
export const keySet = (key: string) => invoke<KeyInfo>("key_set", { key });
export const keyClear = () => invoke<void>("key_clear");
export const detectModels = () => (native ? invoke<DetectedModel[]>("detect_models") : Promise.resolve([]));

export interface McpInfo {
  running: boolean;
  url: string;
  token: string;
  exe: string;
}
export const mcpInfo = () => (native ? invoke<McpInfo>("mcp_info") : Promise.resolve(null));

export function onMcpRequest(handler: (body: string) => Promise<string>) {
  if (!native) return () => {};
  const un = listen<{ id: number; body: string }>("mcp-request", async (e) => {
    let out = "";
    try {
      out = await handler(e.payload.body);
    } catch (err) {
      out = JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32603, message: String(err) } });
    }
    await invoke("mcp_respond", { id: e.payload.id, body: out });
  });
  return () => void un.then((f) => f());
}

type Ev = { k: "head"; status: number; headers: [string, string][] } | { k: "chunk"; b64: string } | { k: "end" } | { k: "error"; message: string };

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/**
 * `fetch` for the Anthropic SDK: the request goes to Rust, which adds the API key from the
 * OS keychain and streams the response back. The key never enters the webview.
 */
export const claudeFetch: typeof fetch = async (input, init) => {
  const req = new Request(input, init);
  const headers: [string, string][] = [];
  req.headers.forEach((v, k) => headers.push([k, v]));
  const body = req.body ? await req.text() : null;
  return new Promise<Response>((resolve, reject) => {
    let ctrl: ReadableStreamDefaultController<Uint8Array> | null = null;
    let settled = false;
    const stream = new ReadableStream<Uint8Array>({ start: (c) => void (ctrl = c) });
    const ch = new Channel<Ev>();
    ch.onmessage = (ev) => {
      switch (ev.k) {
        case "head":
          settled = true;
          resolve(new Response(stream, { status: ev.status, headers: ev.headers }));
          break;
        case "chunk":
          ctrl?.enqueue(b64(ev.b64));
          break;
        case "end":
          ctrl?.close();
          break;
        case "error":
          if (!settled) {
            settled = true;
            reject(new TypeError(ev.message));
          } else ctrl?.error(new TypeError(ev.message));
      }
    };
    invoke("claude_fetch", { req: { url: req.url, method: req.method, headers, body }, on: ch }).catch((e: unknown) => {
      if (!settled) {
        settled = true;
        reject(new TypeError(String(e)));
      } else ctrl?.error(new TypeError(String(e)));
    });
  });
};
