import { Check, KeyRound, RefreshCw, Search, X } from "lucide-react";
import { useEffect, useState } from "react";
import { keyClear, keySet, native, type Provider } from "./native";
import { useStore } from "./store";

const PROVIDER_LABEL: Record<Provider, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google Gemini",
  openrouter: "OpenRouter",
};

export function ByokModal() {
  const { hasKey, provider, model, models, detectingModels, set, setModel, refreshKeyAndModels } = useStore();
  const [key, setKey] = useState("");
  const [filter, setFilter] = useState("");
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);

  const close = () => set({ byokOpen: false });
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && close();
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, []);

  const saveKey = async () => {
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

  const clearKey = async () => {
    setErr("");
    try {
      await keyClear();
      await refreshKeyAndModels();
    } catch (e) {
      setErr(String(e));
    }
  };

  const q = filter.trim().toLowerCase();
  const visible = q ? models.filter((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)) : models;

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal" role="dialog" aria-label="API Key and Model Selection">
        <header>
          <span className="row" style={{ gap: 8 }}>
            <KeyRound size={16} strokeWidth={1.5} />
            <h2>API Key &amp; Model</h2>
          </span>
          <span className="grow" />
          {hasKey && provider && (
            <span className="status-dot on" style={{ marginRight: 8 }}>
              <i />
              {PROVIDER_LABEL[provider]}
            </span>
          )}
          <button className="icon-btn" title="Close  Esc" onClick={close}>
            <X size={16} strokeWidth={1.5} />
          </button>
        </header>

        <section>
          <h4>API Key (OS Keychain)</h4>
          <p>
            Supports Anthropic (<span className="mono">sk-ant-…</span>), OpenAI (<span className="mono">sk-…</span>), Google Gemini (
            <span className="mono">AIza…</span>), and OpenRouter (<span className="mono">sk-or-…</span>).
          </p>
          {!native ? (
            <p className="muted">Keychain storage runs in the desktop app.</p>
          ) : hasKey ? (
            <div className="row">
              <span className="status-dot on">
                <i />
                Key saved ({provider ? PROVIDER_LABEL[provider] : "detected"})
              </span>
              <span className="grow" />
              <button className="btn sm" disabled={detectingModels} onClick={() => void refreshKeyAndModels()}>
                <RefreshCw size={13} strokeWidth={1.5} /> {detectingModels ? "Detecting…" : "Refresh"}
              </button>
              <button className="btn sm danger" onClick={() => void clearKey()}>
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
                autoFocus
              />
              <button className="btn primary" disabled={!key.trim() || saving} onClick={() => void saveKey()}>
                {saving ? "Detecting…" : "Save"}
              </button>
            </div>
          )}
          {err && <p style={{ color: "var(--neg)", margin: "8px 0 0" }}>{err}</p>}
        </section>

        <section>
          <div className="row" style={{ marginBottom: 8 }}>
            <h4 style={{ margin: 0 }}>Available models</h4>
            <span className="mono muted" style={{ fontSize: 12 }}>
              {models.length ? `${models.length} detected` : ""}
            </span>
            <span className="grow" />
            <span className="mono muted" style={{ fontSize: 11 }}>
              active: {model}
            </span>
          </div>
          {models.length > 0 ? (
            <>
              <div className="row" style={{ marginBottom: 8 }}>
                <div className="search-box">
                  <Search size={13} strokeWidth={1.5} />
                  <input placeholder="Filter models" value={filter} onChange={(e) => setFilter(e.target.value)} />
                </div>
              </div>
              <div className="model-list" role="listbox" aria-label="Detected models">
                {visible.map((m) => {
                  const active = m.id === model;
                  return (
                    <button
                      key={m.id}
                      role="option"
                      aria-selected={active}
                      className={`model-row${active ? " on" : ""}`}
                      onClick={() => {
                        setModel(m.id);
                        close();
                      }}
                    >
                      <span className="model-name">{m.name}</span>
                      <span className="mono model-id">{m.id}</span>
                      {active ? <Check size={14} strokeWidth={2} style={{ color: "var(--accent)" }} /> : <span />}
                    </button>
                  );
                })}
                {visible.length === 0 && <div className="muted" style={{ padding: 8, fontSize: 12 }}>No models match “{filter}”</div>}
              </div>
            </>
          ) : (
            <p className="muted" style={{ margin: 0 }}>
              {detectingModels
                ? "Fetching models from your API key…"
                : hasKey
                  ? "No models returned. Click Refresh or check key permissions."
                  : "Save an API key above to detect and switch models."}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
