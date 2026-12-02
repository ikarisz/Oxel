import { newId, type Image } from "@oxel/core";
import { ArrowUp, ImagePlus, Square, Undo2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { agent } from "./agent";
import { useStore } from "./store";

const I = { size: 16, strokeWidth: 1.5 };

/** Decode any image file to RGBA (long side ≤ 1568 px) plus a PNG for the model. */
export async function loadReference(file: File): Promise<{ image: Image; png: string; url: string }> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1568 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(bmp.width * k));
  c.height = Math.max(1, Math.round(bmp.height * k));
  const g = c.getContext("2d")!;
  g.imageSmoothingEnabled = k < 1;
  g.drawImage(bmp, 0, 0, c.width, c.height);
  const d = g.getImageData(0, 0, c.width, c.height);
  const url = c.toDataURL("image/png");
  return { image: { width: c.width, height: c.height, data: d.data }, png: url.slice(url.indexOf(",") + 1), url };
}

const SUGGESTIONS = [
  "A 32×32 slime with a 4-frame idle bounce",
  "Shade the selected layer with light from the top left",
  "Turn this reference into a 48 px knight with a run cycle",
];

export function ClaudePanel() {
  const { session, agent: view, layerId, frame, hasKey, model, set } = useStore();
  const [text, setText] = useState("");
  const [refs, setRefs] = useState<{ id: string; name: string; url: string }[]>([]);
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    log.current?.scrollTo(0, log.current.scrollHeight);
  }, [view.items.length, view.items.at(-1)]);

  const running = view.status === "running";
  const send = (t = text.trim()) => {
    if (!t || !session) return;
    const f = session.doc.sprite?.frames[frame]?.id;
    void agent.prompt(t, { ...(layerId ? { layerId } : {}), ...(f ? { frameId: f } : {}) });
    setText("");
    setRefs([]);
  };
  const attach = async (files: FileList | null) => {
    if (!files || !session) return;
    for (const f of [...files]) {
      try {
        const r = await loadReference(f);
        const id = newId("ref");
        session.refs.push({ id, name: f.name, image: r.image, png: r.png });
        setRefs((x) => [...x, { id, name: f.name, url: r.url }]);
      } catch {
        set({ status: `Could not read ${f.name}` });
      }
    }
  };
  const unattach = (id: string) => {
    if (!session) return;
    const i = session.refs.findIndex((r) => r.id === id);
    if (i >= 0) session.refs.splice(i, 1);
    setRefs((x) => x.filter((r) => r.id !== id));
  };

  return (
    <aside className="claude" aria-label="Claude">
      <header>
        <h3>AI Agent</h3>
        <button className="btn sm ghost mono" style={{ fontSize: 11, maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis" }} onClick={() => set({ byokOpen: true })} title="Switch model or BYOK key">
          {view.cost ? `$${view.cost.toFixed(2)} · ` : ""}{model}
        </button>
        <span className="grow" />
        {running && <button className="btn sm" onClick={() => agent.stop()}><Square {...I} size={12} /> Stop</button>}
        {!running && view.startDepth !== null && session && (
          <button className="btn sm ghost" title="Undo every change from the last run" onClick={() => { const n = session.undoTo(view.startDepth!); set({ status: `Undid ${n} changes from the last run`, agent: { ...view, startDepth: null } }); }}>
            <Undo2 {...I} size={14} /> Undo run
          </button>
        )}
      </header>
      <div className="log" ref={log}>
        {view.items.length === 0 && (
          <div className="empty">
            <h4>Draw with Claude</h4>
            <p style={{ margin: 0 }}>Describe a sprite, attach a reference, or ask for shading and animation. Every change is a normal edit you can undo.</p>
            {!hasKey && <button className="btn sm" style={{ marginTop: 12 }} onClick={() => set({ settingsOpen: true })}>Add API key</button>}
            <div className="suggest">
              {SUGGESTIONS.map((s) => <button key={s} onClick={() => setText(s)}>{s}</button>)}
            </div>
          </div>
        )}
        {view.items.map((it, i) => {
          switch (it.kind) {
            case "user": return <div key={i} className="msg user">{it.text}{it.refs ? <span className="refs">{it.refs} reference{it.refs > 1 ? "s" : ""}</span> : null}</div>;
            case "assistant": return <div key={i} className="msg ai">{it.text}</div>;
            case "progress": return <div key={i} className="msg thinking">{it.text}</div>;
            case "status": return <div key={i} className={`msg status${it.tone === "error" ? " error" : ""}`}>{it.text}</div>;
            case "tool": return <div key={i} className={`toolcall ${it.done ? (it.ok ? "ok" : "err") : "run"}`} title={it.summary}><i /><b>{it.name}</b><span>{it.summary}</span></div>;
          }
        })}
      </div>
      <div className="composer">
        <div className="box">
          {refs.length > 0 && (
            <div className="refchips">
              {refs.map((r) => (
                <span key={r.id} className="refchip"><img src={r.url} alt="" />{r.name.slice(0, 18)}<button className="icon-btn" style={{ width: 20, height: 20 }} title="Remove" onClick={() => unattach(r.id)}><X size={12} /></button></span>
              ))}
            </div>
          )}
          <textarea
            value={text}
            disabled={!session}
            placeholder={running ? "Add to the current run" : view.status === "waiting" ? "Answer Claude" : "Describe what to draw"}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
          />
          <div className="row">
            <label className="icon-btn" title="Attach reference image"><ImagePlus {...I} /><input type="file" accept="image/*" multiple hidden onChange={(e) => { void attach(e.target.files); e.target.value = ""; }} /></label>
            <span className="mono muted" style={{ fontSize: 11 }}>frame {frame}</span>
            <button className="btn sm accent" style={{ width: 28, padding: 0, justifyContent: "center" }} title="Send  Enter" disabled={!text.trim()} onClick={() => send()}><ArrowUp {...I} /></button>
          </div>
        </div>
      </div>
    </aside>
  );
}
