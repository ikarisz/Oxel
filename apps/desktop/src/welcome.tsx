import { composite, decodePxl, newId, parseHex, range, type Image, type Sprite } from "@oxel/core";
import { ArrowUp, Check, ChevronDown, Copy, FileClock, FolderOpen, ImagePlus, KeyRound, Plus, X } from "lucide-react";
import { useEffect, useRef, useState, type ClipboardEvent } from "react";
import { agent } from "./agent";
import { imageToCanvas } from "./canvas-view";
import { loadReference } from "./claude-panel";
import { newDocument, openDemo, openDialog, openPath, recentFiles } from "./files";
import { basename, mcpInfo, mod, native, type McpInfo } from "./native";
import { useStore } from "./store";

export const DEFAULT_PALETTE = ["#14101e", "#3b2f4a", "#6b5a7a", "#a49ab0", "#f2eee6", "#7a2f3a", "#c8503c", "#f0a050", "#f5d76e", "#3c7a3c", "#7ec850", "#2c4a7a", "#4c8ac8", "#8cd0e8", "#8a5a3c", "#d8a07a"];

export async function createSprite(w: number, h: number, mode: "indexed" | "rgba" = "indexed") {
  const s = newDocument();
  s.dispatch({ t: "sprite.create", width: w, height: h, colorMode: mode, palette: [0, ...DEFAULT_PALETTE.map(parseHex)], frameId: newId("frm") });
  await s.tool("layer_add", { name: "Base", role: "base" });
  s.dirty = false;
  useStore.getState().set({ zoom: Math.max(1, Math.min(32, Math.floor(560 / Math.max(w, h)))), color: mode === "indexed" ? 1 : DEFAULT_PALETTE[0] });
}

const PRESETS: [number, number, string][] = [
  [16, 16, "Icon, tile"],
  [32, 32, "Item, enemy"],
  [48, 48, "Character"],
  [64, 64, "Boss, portrait"],
  [128, 128, "Scene"],
];

const QUICK_PROMPTS = [
  "32×32 fire slime, 4-frame idle",
  "16×16 health potion, glass shine",
  "48×48 knight idle, 4 frames",
];

type AgentApp = "antigravity" | "chatgpt" | "claude";

const AGENT_META: Record<AgentApp, { name: string; hint: string }> = {
  antigravity: { name: "Antigravity", hint: "Connects via mcp_config.json (stdio or HTTP)" },
  chatgpt: { name: "ChatGPT / Codex", hint: "Connects via Codex CLI (stdio) or Connector (HTTPS)" },
  claude: { name: "Claude Code", hint: "Connects via claude mcp add --transport http" },
};

function AntigravityIcon() {
  return <img src="https://cdn.jsdelivr.net/gh/selfhst/icons/webp/google-antigravity.webp" width={14} height={14} alt="" style={{ borderRadius: 3, display: "block" }} />;
}

function ChatGptIcon() {
  return <img src="https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/webp/chatgpt.webp" width={14} height={14} alt="" style={{ borderRadius: 3, display: "block" }} />;
}

function ClaudeIcon() {
  return <img src="https://cdn.jsdelivr.net/gh/selfhst/icons/webp/claude.webp" width={14} height={14} alt="" style={{ borderRadius: 3, display: "block" }} />;
}

function buildAgentPrompt(app: AgentApp, info: McpInfo | null, task: string, refNames: string[]) {
  const url = info?.url ?? "http://127.0.0.1:7428/mcp";
  const token = info?.token ?? "<your-oxel-token>";
  const exe = info?.exe || "oxel";
  const port = info ? new URL(info.url).port : "7428";
  const stdioJson = JSON.stringify({ mcpServers: { oxel: { command: exe, args: ["mcp"] } } }, null, 2);

  let setup = "";
  if (app === "claude") {
    setup = `Run this command to connect Oxel MCP:\nclaude mcp add --transport http oxel ${url} --header "Authorization: Bearer ${token}"`;
  } else if (app === "antigravity") {
    setup = `Add Oxel to ~/.gemini/antigravity/mcp_config.json and reload MCP:\n${stdioJson}`;
  } else {
    setup = `Connect Oxel MCP:\n- Codex CLI: codex mcp add oxel -- "${exe}" mcp\n- ChatGPT Connector: expose ${url} via HTTPS (cloudflared tunnel --url http://127.0.0.1:${port}) with Bearer ${token}`;
  }

  const reqs = "Use a model with vision, 1M+ context, code, and tool calling (recommended: Claude Opus 5.5, Astra 6, or Hydrogen).";
  const refLine = refNames.length ? `\nAttached references in Oxel: ${refNames.join(", ")} (inspect with list_references / pixelize_reference).` : "";
  const taskLine = task.trim()
    ? `\n\nThen complete this sprite task in Oxel:\n"${task.trim()}"${refLine}\nCall document_status first, create/draw the sprite, and verify visually with render_preview.`
    : `\n\nThen call document_status to confirm the connection and tell me what is open in Oxel.${refLine}`;

  return `Connect yourself to Oxel (local pixel-art & sprite workstation) as MCP server "oxel".\n${reqs}\n\n${setup}${taskLine}\nKeep the token private.`;
}

function McpPromptModal({
  app,
  info,
  task,
  hasRefs,
  refNames,
  onClose,
  onOpenWithRefs,
}: {
  app: AgentApp;
  info: McpInfo | null;
  task: string;
  hasRefs: boolean;
  refNames: string[];
  onClose(): void;
  onOpenWithRefs(): void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [onClose]);
  const prompt = buildAgentPrompt(app, info, task, refNames);
  const meta = AGENT_META[app];

  const copy = () => {
    void navigator.clipboard.writeText(prompt).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label={`Connect ${meta.name}`}>
        <header>
          <span className="row" style={{ gap: 8 }}>
            {app === "antigravity" ? <AntigravityIcon /> : app === "chatgpt" ? <ChatGptIcon /> : <ClaudeIcon />}
            <h2>{meta.name} — MCP Prompt</h2>
          </span>
          <span className="grow" />
          {info && <span className={`pill${info.running ? " on" : ""}`} style={{ marginRight: 8 }}><i />{info.running ? "MCP ready" : "MCP offline"}</span>}
          <button className="icon-btn" title="Close  Esc" onClick={onClose}><X size={16} /></button>
        </header>
        <section>
          <p>{meta.hint}. Paste this prompt into <b>{meta.name}</b> so it connects Oxel and runs your task automatically:</p>
          <div className="code">
            {prompt}
            <button className="icon-btn" title="Copy prompt" onClick={copy}>
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </button>
          </div>
          <div className="row" style={{ marginTop: 12, justifyContent: "flex-end" }}>
            <button className="btn ghost sm" onClick={() => { onClose(); useStore.getState().set({ settingsOpen: true }); }}>Full MCP Settings</button>
            {hasRefs && (
              <button className="btn sm" onClick={() => { copy(); onOpenWithRefs(); onClose(); }}>
                Copy &amp; open canvas with refs
              </button>
            )}
            <button className="btn primary sm" onClick={copy}>
              {copied ? <><Check size={14} /> Copied</> : <><Copy size={14} /> Copy prompt</>}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

/** Lyra running, from the bundled demo — the screen's one moment of color. */
function Showcase() {
  const ref = useRef<HTMLCanvasElement>(null);
  const [sprite, setSprite] = useState<Sprite | null>(null);
  useEffect(() => {
    void fetch("/lyra.pxl").then((r) => r.arrayBuffer()).then((b) => setSprite(decodePxl(new Uint8Array(b)).sprite));
  }, []);
  useEffect(() => {
    const c = ref.current;
    if (!c || !sprite) return;
    const t = sprite.tags.find((x) => x.name === "run");
    const idx = t ? range(t.from, t.to, "forward") : [0];
    const imgs = idx.map((i) => imageToCanvas(composite(sprite, sprite.frames[i]!.id, { includeNonExportable: false })));
    const scale = 4;
    c.width = sprite.width * scale;
    c.height = sprite.height * scale;
    const g = c.getContext("2d")!;
    g.imageSmoothingEnabled = false;
    let k = 0, acc = 0, last = performance.now(), raf = 0;
    const tick = (now: number) => {
      acc += now - last;
      last = now;
      const d = sprite.frames[idx[k]!]!.durationMs;
      if (acc >= d) { acc -= d; k = (k + 1) % imgs.length; }
      g.clearRect(0, 0, c.width, c.height);
      g.drawImage(imgs[k]!, 0, 0, c.width, c.height);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [sprite]);
  return (
    <figure className="showcase" style={{ margin: 0 }}>
      <div className="stagebox">
        <div className="ground" />
        <canvas ref={ref} style={{ position: "relative" }} />
      </div>
      <figcaption className="cap">
        <div>
          <div style={{ fontWeight: 500 }}>Lyra, elf ranger</div>
          <div className="mono">48×48 · run · 8 frames</div>
        </div>
        <button className="btn sm" onClick={() => void openDemo()}>Open demo</button>
      </figcaption>
    </figure>
  );
}

export function Welcome() {
  const { hasKey, model, models, set } = useStore();
  const [text, setText] = useState("");
  const [refs, setRefs] = useState<{ id: string; name: string; image: Image; png: string; url: string }[]>([]);
  const [mode, setMode] = useState<"indexed" | "rgba">("indexed");
  const [customOpen, setCustomOpen] = useState(false);
  const [cw, setCw] = useState(32);
  const [ch, setCh] = useState(32);
  const [mcpPopup, setMcpPopup] = useState<AgentApp | null>(null);
  const [info, setInfo] = useState<McpInfo | null>(null);
  const recent = recentFiles();
  const askRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    void mcpInfo().then(setInfo);
  }, []);

  const attach = async (files: FileList | File[] | null) => {
    if (!files) return;
    for (const f of [...files]) {
      if (!f.type.startsWith("image/")) continue;
      try {
        const r = await loadReference(f);
        setRefs((x) => [...x, { id: newId("ref"), name: f.name || "pasted.png", image: r.image, png: r.png, url: r.url }]);
      } catch {
        set({ status: `Could not read ${f.name || "image"}` });
      }
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const imgs = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
    if (imgs.length) {
      e.preventDefault();
      void attach(imgs);
    }
  };

  const openCanvasWithRefs = () => {
    const s = newDocument();
    if (refs.length) s.refs.push(...refs.map(({ id, name, image, png }) => ({ id, name, image, png })));
    return s;
  };

  const ask = () => {
    const t = text.trim();
    if (!t) return;
    if (!hasKey && native) return set({ byokOpen: true, status: "Add a BYOK key to run AI in-app, or click an MCP agent icon" });
    openCanvasWithRefs();
    void agent.prompt(t, {});
  };

  const createCustom = () => {
    const w = Math.max(1, Math.min(512, Math.round(cw) || 32));
    const h = Math.max(1, Math.min(512, Math.round(ch) || 32));
    void createSprite(w, h, mode);
  };

  return (
    <main className="welcome">
      <div className="welcome-inner">
        <div className="welcome-main">
          <div>
            <h1>Sprites &amp; animation, drawn with AI</h1>
            <p className="sub">Draw pixel by pixel with layers, palettes and a timeline — or connect Claude Code, Antigravity, or ChatGPT via MCP (recommended: Opus 5.5, Astra 6, Hydrogen).</p>
          </div>

          <div className="ask">
            {refs.length > 0 && (
              <div className="refchips">
                {refs.map((r) => (
                  <span key={r.id} className="refchip">
                    <img src={r.url} alt="" />
                    {r.name.slice(0, 18)}
                    <button className="icon-btn" style={{ width: 20, height: 20 }} title="Remove" onClick={() => setRefs((x) => x.filter((it) => it.id !== r.id))}>
                      <X size={12} />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <textarea
              ref={askRef}
              value={text}
              placeholder="Describe a sprite or paste a reference image — e.g. A 32×32 fire slime with a 4-frame idle"
              onChange={(e) => setText(e.target.value)}
              onPaste={onPaste}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(); } }}
            />
            <div className="prompt-chips">
              {QUICK_PROMPTS.map((q) => (
                <button key={q} className="chip" onClick={() => { setText(q); askRef.current?.focus(); }}>{q}</button>
              ))}
            </div>
            <div className="row" style={{ marginTop: 10 }}>
              <div className="ask-tools">
                <label className="icon-btn" title="Attach reference image (or paste)">
                  <ImagePlus size={15} strokeWidth={1.5} />
                  <input type="file" accept="image/*" multiple hidden onChange={(e) => { void attach(e.target.files); e.target.value = ""; }} />
                </label>
                <span className="vsep" />
                <div className="mcp-agents" title="Connect external AI agent via MCP">
                  <span className="muted" style={{ fontSize: 11 }}>Connectable</span>
                  <button className="agent-chip" onClick={() => setMcpPopup("antigravity")} title="Connect Antigravity via MCP">
                    <AntigravityIcon /><span>Antigravity</span>
                  </button>
                  <button className="agent-chip" onClick={() => setMcpPopup("chatgpt")} title="Connect ChatGPT / Codex via MCP">
                    <ChatGptIcon /><span>ChatGPT</span>
                  </button>
                  <button className="agent-chip" onClick={() => setMcpPopup("claude")} title="Connect Claude Code via MCP">
                    <ClaudeIcon /><span>Claude</span>
                  </button>
                </div>
                <button
                  className={`byok-btn${hasKey ? " on" : ""}`}
                  onClick={() => set({ byokOpen: true })}
                  title={hasKey ? `BYOK model: ${model} (${models.length} detected) — click to switch` : "BYOK: enter API key to detect & choose models"}
                >
                  <KeyRound size={13} strokeWidth={1.5} />
                  <span className="mono">{hasKey ? model : "BYOK"}</span>
                  <ChevronDown size={12} strokeWidth={1.5} />
                </button>
              </div>
              <button className="btn accent" disabled={!text.trim()} onClick={ask}><ArrowUp size={16} strokeWidth={1.5} /> Draw</button>
            </div>
          </div>

          <div>
            <div className="section-head">
              <span className="section-label">New canvas</span>
              <div className="seg" role="group" aria-label="Color mode">
                <button className={mode === "indexed" ? "on" : ""} onClick={() => setMode("indexed")}>Indexed</button>
                <button className={mode === "rgba" ? "on" : ""} onClick={() => setMode("rgba")}>RGBA</button>
              </div>
            </div>
            <div className="presets">
              {PRESETS.map(([w, h, hint]) => (
                <button key={w} className="preset" onClick={() => void createSprite(w, h, mode)}>
                  <span className="mono">{w}×{h}</span>
                  <small>{hint}</small>
                </button>
              ))}
              <button className={`preset${customOpen ? " on" : ""}`} onClick={() => setCustomOpen((v) => !v)}>
                <span className="mono" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}><Plus size={14} strokeWidth={1.5} />Custom</span>
                <small>Any size</small>
              </button>
            </div>
            {customOpen && (
              <div className="custom-bar">
                <span className="muted" style={{ fontSize: 12 }}>Size</span>
                <input className="field num" type="number" min={1} max={512} value={cw} onChange={(e) => setCw(Number(e.target.value))} aria-label="Width" />
                <span className="muted">×</span>
                <input className="field num" type="number" min={1} max={512} value={ch} onChange={(e) => setCh(Number(e.target.value))} aria-label="Height" />
                <span className="muted mono" style={{ fontSize: 11 }}>px</span>
                <span className="grow" />
                <button className="btn sm primary" onClick={createCustom}>Create</button>
              </div>
            )}
          </div>
        </div>

        <aside className="welcome-side">
          <Showcase />
          <div className="open-card">
            <div className="section-head" style={{ marginBottom: 8 }}>
              <span className="section-label">Open</span>
              <span className="muted" style={{ fontSize: 11 }}>or drop .pxl anywhere</span>
            </div>
            <div className="list">
              <button onClick={() => void openDialog()} disabled={!native}>
                <FolderOpen size={15} strokeWidth={1.5} />
                <span>Open file…</span>
                <span className="kbd">{mod}O</span>
              </button>
              {recent.length === 0 ? (
                <div className="empty-recent">No recent files yet</div>
              ) : (
                recent.map((p) => (
                  <button key={p} onClick={() => void openPath(p).catch(() => set({ status: `Could not open ${basename(p)}` }))}>
                    <FileClock size={15} strokeWidth={1.5} />
                    <span className="rtitle">{basename(p).replace(/\.pxl$/i, "")}</span>
                    <span className="path">{p}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        </aside>
      </div>
      {mcpPopup && (
        <McpPromptModal
          app={mcpPopup}
          info={info}
          task={text}
          hasRefs={refs.length > 0}
          refNames={refs.map((r) => r.name)}
          onClose={() => setMcpPopup(null)}
          onOpenWithRefs={() => { openCanvasWithRefs(); }}
        />
      )}
    </main>
  );
}
