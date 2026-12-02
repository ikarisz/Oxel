import { Check, Copy, X } from "lucide-react";
import { useEffect, useState } from "react";
import { keyClear, keySet, keyStatus, mcpInfo, native, type McpInfo } from "./native";
import { useStore } from "./store";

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
  const desktopJson = JSON.stringify({ mcpServers: { oxel: { command: info.exe, args: ["mcp"] } } }, null, 2);
  return `Connect yourself to Oxel, the pixel-art app running on this computer, as an MCP server named "oxel".

If you are Claude Code, run:
claude mcp add --transport http oxel ${info.url} --header "Authorization: Bearer ${info.token}"

If you are another MCP client that launches local commands (Claude Desktop, Cursor, …), add this to your MCP config and reload:
${desktopJson}

Then call the oxel tool document_status to confirm the connection and tell me what is open in Oxel. Keep the token private.`;
}

export function Settings() {
  const { hasKey, set } = useStore();
  const [key, setKey] = useState("");
  const [err, setErr] = useState("");
  const [info, setInfo] = useState<McpInfo | null>(null);
  useEffect(() => void mcpInfo().then(setInfo), []);
  const close = () => set({ settingsOpen: false });

  const saveKey = async () => {
    setErr("");
    try {
      await keySet(key);
      setKey("");
      set({ hasKey: await keyStatus() });
    } catch (e) {
      setErr(String(e));
    }
  };

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal" role="dialog" aria-label="Settings">
        <header>
          <h2>Settings</h2>
          <span className="grow" />
          <button className="icon-btn" title="Close  Esc" onClick={close}><X size={16} /></button>
        </header>
        <section>
          <h4>Anthropic API key</h4>
          <p>Claude in Oxel uses your own key. It is stored in the system keychain and only sent to api.anthropic.com. Each run is capped at $5.</p>
          {!native ? (
            <p className="muted">Available in the desktop app.</p>
          ) : hasKey ? (
            <div className="row">
              <span className="pill on"><i />Key saved in keychain</span>
              <span className="grow" />
              <button className="btn sm" onClick={() => void keyClear().then(async () => set({ hasKey: await keyStatus() }))}>Remove</button>
            </div>
          ) : (
            <div className="row">
              <input className="field mono" type="password" placeholder="sk-ant-…" value={key} onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void saveKey()} autoFocus />
              <button className="btn primary" disabled={!key.trim()} onClick={() => void saveKey()}>Save</button>
            </div>
          )}
          {err && <p style={{ color: "var(--neg)", margin: "8px 0 0" }}>{err}</p>}
        </section>
        <section>
          <div className="row" style={{ marginBottom: 4 }}>
            <h4 style={{ margin: 0 }}>Connect an agent</h4>
            <span className="grow" />
            {info && <span className={`pill${info.running ? " on" : ""}`}><i />{info.running ? info.url.replace("http://", "") : "MCP offline"}</span>}
          </div>
          <p>Let Claude Code, Claude Desktop or any MCP client draw in the open document while you watch. Easiest: copy this prompt into your agent and it sets itself up.</p>
          {info ? (
            <>
              <Code text={installPrompt(info)} />
              <h4 style={{ marginTop: 20 }}>Claude Code</h4>
              <Code text={`claude mcp add --transport http oxel ${info.url} --header "Authorization: Bearer ${info.token}"`} />
              <h4 style={{ marginTop: 20 }}>Claude Desktop and other clients</h4>
              <Code text={JSON.stringify({ mcpServers: { oxel: { command: info.exe, args: ["mcp"] } } }, null, 2)} />
            </>
          ) : (
            <p className="muted">The MCP server runs in the desktop app.</p>
          )}
        </section>
      </div>
    </div>
  );
}
