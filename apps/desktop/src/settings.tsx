import { Check, Copy, X } from "lucide-react";
import { useEffect, useState } from "react";
import { keyClear, keySet, mcpInfo, native, type McpInfo } from "./native";
import { useStore } from "./store";

type ClientTab = "claude" | "antigravity" | "chatgpt" | "other";

function Code({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="code">
      {text}
      <button className="icon-btn" title="Copy" onClick={() => void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); })}>
        {done ? <Check size={14} /> : <Copy size={14} />}
      </button>
    </div>
  );
}

/** What the user pastes into their agent so it installs the Oxel MCP server by itself. */
export function installPrompt(info: McpInfo) {
  const stdioJson = JSON.stringify({ mcpServers: { oxel: { command: info.exe, args: ["mcp"] } } }, null, 2);
  const httpJson = JSON.stringify({ mcpServers: { oxel: { serverUrl: info.url, headers: { Authorization: `Bearer ${info.token}` } } } }, null, 2);
  return `Connect yourself to Oxel, the local pixel-art & sprite workstation running on this computer, as an MCP server named "oxel".

Requirements: use a model with vision (image inspection), 1M+ context, code, and tool calling (recommended: Claude Opus 5.5, Astra 6, or Hydrogen).

Setup by client:
- Claude Code:
  claude mcp add --transport http oxel ${info.url} --header "Authorization: Bearer ${info.token}"

- Antigravity (~/.gemini/antigravity/mcp_config.json):
  Add under mcpServers (stdio preferred, or HTTP):
  ${stdioJson}
  (Or HTTP: ${httpJson})

- OpenAI Codex CLI / ChatGPT:
  Codex CLI: codex mcp add oxel -- "${info.exe}" mcp
  ChatGPT Connector: expose ${info.url} over HTTPS (e.g. cloudflared tunnel --url http://127.0.0.1:${new URL(info.url).port}) with Bearer ${info.token}.

- Claude Desktop / Cursor / other stdio clients:
  ${stdioJson}

After connecting, call document_status to confirm the connection and tell me what is open in Oxel. Keep the token private.`;
}

export function Settings() {
  const { hasKey, model, set, refreshKeyAndModels } = useStore();
  const [key, setKey] = useState("");
  const [err, setErr] = useState("");
  const [info, setInfo] = useState<McpInfo | null>(null);
  const [tab, setTab] = useState<ClientTab>("claude");
  useEffect(() => void mcpInfo().then(setInfo), []);
  const close = () => set({ settingsOpen: false });

  const saveKey = async () => {
    setErr("");
    try {
      await keySet(key);
      setKey("");
      await refreshKeyAndModels();
    } catch (e) {
      setErr(String(e));
    }
  };

  const port = info ? new URL(info.url).port : "7428";
  const stdioJson = info ? JSON.stringify({ mcpServers: { oxel: { command: info.exe, args: ["mcp"] } } }, null, 2) : "";
  const antigravityHttpJson = info ? JSON.stringify({ mcpServers: { oxel: { serverUrl: info.url, headers: { Authorization: `Bearer ${info.token}` } } } }, null, 2) : "";

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal" role="dialog" aria-label="Settings">
        <header>
          <h2>Settings</h2>
          <span className="grow" />
          <button className="icon-btn" title="Close  Esc" onClick={close}><X size={16} /></button>
        </header>

        <section>
          <div className="row" style={{ marginBottom: 4 }}>
            <h4 style={{ margin: 0 }}>Connect any AI agent (MCP)</h4>
            <span className="grow" />
            {info && <span className={`pill${info.running ? " on" : ""}`}><i />{info.running ? info.url.replace("http://", "") : "MCP offline"}</span>}
          </div>
          <p>Use any vision + tool-capable model (recommended: Claude Opus 5.5, Astra 6, Hydrogen · 1M+ context) through Claude Code, Antigravity, or ChatGPT. Copy this prompt into your agent so it connects itself:</p>
          {info ? (
            <>
              <Code text={installPrompt(info)} />
              <div className="tabs" role="tablist" aria-label="MCP client setup">
                <button role="tab" aria-selected={tab === "claude"} className={tab === "claude" ? "on" : ""} onClick={() => setTab("claude")}>Claude Code</button>
                <button role="tab" aria-selected={tab === "antigravity"} className={tab === "antigravity" ? "on" : ""} onClick={() => setTab("antigravity")}>Antigravity</button>
                <button role="tab" aria-selected={tab === "chatgpt"} className={tab === "chatgpt" ? "on" : ""} onClick={() => setTab("chatgpt")}>ChatGPT / Codex</button>
                <button role="tab" aria-selected={tab === "other"} className={tab === "other" ? "on" : ""} onClick={() => setTab("other")}>Other</button>
              </div>
              {tab === "claude" && (
                <Code text={`claude mcp add --transport http oxel ${info.url} --header "Authorization: Bearer ${info.token}"`} />
              )}
              {tab === "antigravity" && (
                <>
                  <p className="muted" style={{ margin: "10px 0 4px", fontSize: 12 }}>Add to <span className="mono">~/.gemini/antigravity/mcp_config.json</span> (stdio, auto-launches Oxel):</p>
                  <Code text={stdioJson} />
                  <p className="muted" style={{ margin: "10px 0 4px", fontSize: 12 }}>Or connect directly to the running HTTP server:</p>
                  <Code text={antigravityHttpJson} />
                </>
              )}
              {tab === "chatgpt" && (
                <>
                  <p className="muted" style={{ margin: "10px 0 4px", fontSize: 12 }}>OpenAI Codex CLI (local stdio):</p>
                  <Code text={`codex mcp add oxel -- "${info.exe}" mcp`} />
                  <p className="muted" style={{ margin: "10px 0 4px", fontSize: 12 }}>ChatGPT Web / Desktop Connector (requires HTTPS tunnel + Bearer token):</p>
                  <Code text={`cloudflared tunnel --url http://127.0.0.1:${port}\n# Connector URL: https://<your-tunnel>.trycloudflare.com/mcp\n# Authorization: Bearer ${info.token}`} />
                </>
              )}
              {tab === "other" && (
                <>
                  <p className="muted" style={{ margin: "10px 0 4px", fontSize: 12 }}>Claude Desktop, Cursor, or any stdio MCP client:</p>
                  <Code text={stdioJson} />
                </>
              )}
            </>
          ) : (
            <p className="muted">The MCP server runs in the desktop app.</p>
          )}
        </section>

        <section>
          <h4>In-app BYOK API key (optional)</h4>
          <p>For the built-in AI sidebar. Supports Anthropic, OpenAI, Google Gemini, and OpenRouter keys in your system keychain.</p>
          {!native ? (
            <p className="muted">Available in the desktop app.</p>
          ) : hasKey ? (
            <div className="row">
              <span className="pill on"><i />Key saved · <span className="mono">{model}</span></span>
              <span className="grow" />
              <button className="btn sm" onClick={() => set({ settingsOpen: false, byokOpen: true })}>Switch model</button>
              <button className="btn sm" onClick={() => void keyClear().then(() => refreshKeyAndModels())}>Remove</button>
            </div>
          ) : (
            <div className="row">
              <input className="field mono" type="password" placeholder="sk-ant-… / sk-… / AIza… / sk-or-…" value={key} onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void saveKey()} />
              <button className="btn primary" disabled={!key.trim()} onClick={() => void saveKey()}>Save</button>
            </div>
          )}
          {err && <p style={{ color: "var(--neg)", margin: "8px 0 0" }}>{err}</p>}
        </section>
      </div>
    </div>
  );
}
