import { Check, Copy, RefreshCw, Shield, X } from "lucide-react";
import { useEffect, useState } from "react";
import { keyClear, keySet, mcpInfo, native, rotateMcpToken, type McpInfo } from "./native";
import { useStore } from "./store";

type ClientTab = "claude" | "antigravity" | "codex" | "stdio";

function Code({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  const copy = () => {
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      })
      .catch(() => {
        useStore.getState().set({ status: "Could not copy to clipboard" });
      });
  };
  return (
    <div className="code">
      {text}
      <button className="icon-btn" title="Copy" onClick={copy}>
        {done ? <Check size={14} strokeWidth={1.5} /> : <Copy size={14} strokeWidth={1.5} />}
      </button>
    </div>
  );
}

/** Local-only MCP setup instructions (never suggests exposing loopback over public tunnels). */
export function localSetupPrompt(info: McpInfo) {
  const stdioJson = JSON.stringify({ mcpServers: { oxel: { command: info.exe, args: ["mcp"] } } }, null, 2);
  return `Connect yourself to Oxel (local pixel-art workstation) as MCP server "oxel" using local stdio transport:

${stdioJson}

After connecting:
1. Call document_status to inspect what is open in Oxel.
2. Use run_pixel_script / drawing / 3D-to-2D / brush / plugin tools to edit, and verify visually with view.
Keep all MCP traffic strictly local (127.0.0.1 / stdio).`;
}

export function Settings() {
  const { hasKey, model, set, refreshKeyAndModels, refreshMcpInfo } = useStore();
  const [key, setKey] = useState("");
  const [err, setErr] = useState("");
  const [info, setInfo] = useState<McpInfo | null>(null);
  const [rotating, setRotating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState<ClientTab>("claude");

  useEffect(() => {
    void mcpInfo().then((m) => {
      setInfo(m);
      set({ mcp: m });
    });
  }, [set]);

  const close = () => set({ settingsOpen: false });

  const saveKey = async () => {
    if (saving || !key.trim()) return;
    setErr("");
    setSaving(true);
    try {
      await keySet(key);
      setKey("");
      await refreshKeyAndModels();
    } catch (e) {
      setErr(String(e));
    } finally {
      setSaving(false);
    }
  };

  const removeKey = async () => {
    setErr("");
    try {
      await keyClear();
      await refreshKeyAndModels();
    } catch (e) {
      setErr(String(e));
    }
  };

  const rotateToken = async () => {
    setRotating(true);
    setErr("");
    try {
      const next = await rotateMcpToken();
      if (next) {
        setInfo(next);
        set({ mcp: next, status: "MCP bearer token rotated" });
      } else {
        await refreshMcpInfo();
        setErr("Token rotation is unavailable in this session");
      }
    } catch (e) {
      setErr(String(e));
    } finally {
      setRotating(false);
    }
  };

  const stdioJson = info ? JSON.stringify({ mcpServers: { oxel: { command: info.exe, args: ["mcp"] } } }, null, 2) : "";
  const httpJson = info
    ? JSON.stringify(
        { mcpServers: { oxel: { serverUrl: info.url, headers: { Authorization: `Bearer ${info.token}` } } } },
        null,
        2,
      )
    : "";

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal" role="dialog" aria-label="Settings">
        <header>
          <h2>Settings</h2>
          <span className="grow" />
          <button className="icon-btn" title="Close  Esc" onClick={close}>
            <X size={16} strokeWidth={1.5} />
          </button>
        </header>

        <section>
          <div className="row" style={{ marginBottom: 6 }}>
            <h4 style={{ margin: 0 }}>Local MCP Server</h4>
            <span className="grow" />
            {info && (
              <span className={`status-dot${info.running ? " on" : ""}`}>
                <i />
                {info.running ? info.url.replace("http://", "") : "Offline"}
              </span>
            )}
            {native && info && (
              <button className="btn sm" disabled={rotating} onClick={() => void rotateToken()} title="Rotate local bearer token">
                <RefreshCw size={13} strokeWidth={1.5} />
                {rotating ? "Rotating…" : "Rotate token"}
              </button>
            )}
          </div>
          <p>
            Oxel exposes every drawing, animation, 3D-to-2D, custom brush, and plugin tool over local loopback MCP. Prefer local{" "}
            <span className="mono">stdio</span> (<span className="mono">oxel mcp</span>) so no token needs to be pasted into chat.
          </p>
          {info ? (
            <>
              <div className="tabs" role="tablist" aria-label="MCP client setup">
                <button role="tab" aria-selected={tab === "claude"} className={tab === "claude" ? "on" : ""} onClick={() => setTab("claude")}>
                  Claude Code
                </button>
                <button role="tab" aria-selected={tab === "antigravity"} className={tab === "antigravity" ? "on" : ""} onClick={() => setTab("antigravity")}>
                  Antigravity
                </button>
                <button role="tab" aria-selected={tab === "codex"} className={tab === "codex" ? "on" : ""} onClick={() => setTab("codex")}>
                  Codex CLI
                </button>
                <button role="tab" aria-selected={tab === "stdio"} className={tab === "stdio" ? "on" : ""} onClick={() => setTab("stdio")}>
                  Stdio JSON
                </button>
              </div>
              {tab === "claude" && (
                <>
                  <p className="muted" style={{ margin: "12px 0 4px", fontSize: 12 }}>
                    Recommended (local stdio, auto-launches Oxel):
                  </p>
                  <Code text={`claude mcp add oxel -- "${info.exe}" mcp`} />
                  <p className="muted" style={{ margin: "12px 0 4px", fontSize: 12 }}>
                    Or local loopback HTTP (127.0.0.1 only):
                  </p>
                  <Code text={`claude mcp add --transport http oxel ${info.url} --header "Authorization: Bearer ${info.token}"`} />
                </>
              )}
              {tab === "antigravity" && (
                <>
                  <p className="muted" style={{ margin: "12px 0 4px", fontSize: 12 }}>
                    Add to <span className="mono">~/.gemini/antigravity/mcp_config.json</span> (stdio):
                  </p>
                  <Code text={stdioJson} />
                  <p className="muted" style={{ margin: "12px 0 4px", fontSize: 12 }}>
                    Or local HTTP:
                  </p>
                  <Code text={httpJson} />
                </>
              )}
              {tab === "codex" && (
                <>
                  <p className="muted" style={{ margin: "12px 0 4px", fontSize: 12 }}>
                    OpenAI Codex CLI (local stdio):
                  </p>
                  <Code text={`codex mcp add oxel -- "${info.exe}" mcp`} />
                  <p className="muted" style={{ margin: "12px 0 4px", fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
                    <Shield size={13} strokeWidth={1.5} />
                    Never expose the local MCP port to public tunnels; Oxel MCP is strictly for 127.0.0.1.
                  </p>
                </>
              )}
              {tab === "stdio" && (
                <>
                  <p className="muted" style={{ margin: "12px 0 4px", fontSize: 12 }}>
                    Any stdio MCP client (Claude Desktop, Cursor, Windsurf):
                  </p>
                  <Code text={stdioJson} />
                  <p className="muted" style={{ margin: "12px 0 4px", fontSize: 12 }}>
                    Self-install prompt (no secret token included):
                  </p>
                  <Code text={localSetupPrompt(info)} />
                </>
              )}
            </>
          ) : (
            <p className="muted">The local MCP server runs inside the desktop app.</p>
          )}
        </section>

        <section>
          <h4>In-app AI Sidebar Key (optional)</h4>
          <p>Stored in your OS keychain and attached on the Rust side — keys never enter the webview.</p>
          {!native ? (
            <p className="muted">Keychain storage is available in the desktop app.</p>
          ) : hasKey ? (
            <div className="row">
              <span className="status-dot on">
                <i />
                Key saved · <span className="mono">{model}</span>
              </span>
              <span className="grow" />
              <button className="btn sm" onClick={() => set({ settingsOpen: false, byokOpen: true })}>
                Switch model
              </button>
              <button className="btn sm danger" onClick={() => void removeKey()}>
                Remove
              </button>
            </div>
          ) : (
            <div className="row">
              <input
                className="field mono"
                type="password"
                placeholder="sk-ant-… / sk-… / AIza… / sk-or-…"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void saveKey()}
              />
              <button className="btn primary" disabled={saving || !key.trim()} onClick={() => void saveKey()}>
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          )}
          {err && <p style={{ color: "var(--neg)", margin: "8px 0 0" }}>{err}</p>}
        </section>
      </div>
    </div>
  );
}
