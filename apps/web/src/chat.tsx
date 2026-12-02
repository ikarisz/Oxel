import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { RemoteSession } from "./session";
import { useStore } from "./store";

/** Convert any image file to PNG (long side ≤ 1568px) in the browser before upload. */
async function toPng(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1568 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  const g = c.getContext("2d")!;
  g.imageSmoothingEnabled = k < 1;
  g.drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("png encode failed"))), "image/png"));
}

export function ChatPanel() {
  const { session, agent, layerId, frame } = useStore();
  const [text, setText] = useState("");
  const [refs, setRefs] = useState<{ id: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    log.current?.scrollTo(0, log.current.scrollHeight);
  }, [agent.items.length, agent.items.at(-1)]);

  if (!(session instanceof RemoteSession)) {
    return (
      <section className="panel chat">
        <header>Claude</header>
        <p className="muted small pad">The AI agent works inside cloud projects (it needs ANTHROPIC_API_KEY on the Worker). Open or create a project from the home screen; this local file can be imported there with “Import .pxl”.</p>
      </section>
    );
  }
  const running = agent.status === "running";
  const send = () => {
    const t = text.trim();
    if (!t) return;
    const f = session.doc.sprite?.frames[frame]?.id;
    session.prompt(t, { ...(layerId ? { layerId } : {}), ...(f ? { frameId: f } : {}) }, refs.map((r) => ({ refId: r.id })));
    useStore.getState().set({ agent: { ...agent, items: [...agent.items, { kind: "user", text: t + (refs.length ? `  [+${refs.length} ref]` : "") }] } });
    setText("");
    setRefs([]);
  };
  const attach = async (files: FileList | null) => {
    if (!files) return;
    setBusy(true);
    try {
      for (const f of [...files]) {
        const png = await toPng(f);
        const r = await api<{ id: string; name: string }>(`/api/projects/${session.projectId}/refs`, { method: "POST", body: png, headers: { "content-type": "image/png", "x-ref-name": f.name.slice(0, 80) } });
        setRefs((x) => [...x, r]);
      }
    } catch (e) {
      useStore.getState().set({ status: `upload failed: ${(e as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel chat">
      <header>
        Claude <span className="muted small">{agent.status}{agent.cost ? ` · $${agent.cost.toFixed(3)}` : ""}</span>
        <span>
          {running && agent.runId && <button onClick={() => session.stopAgent(agent.runId!)}>Stop</button>}
          {agent.runId && !running && <button title="Undo every change of the last AI run" onClick={() => confirm("Undo everything the AI did in its last run?") && session.undoAgent(agent.runId!)}>Undo AI run</button>}
        </span>
      </header>
      <div className="log" ref={log}>
        {agent.items.length === 0 && <p className="muted small">Ask for an asset: “32×32 slime with a 4-frame idle”, “pixelize this reference as a 48px knight with a run cycle”…</p>}
        {agent.items.map((it, i) => {
          switch (it.kind) {
            case "user": return <div key={i} className="msg user">{it.text}</div>;
            case "assistant": return <div key={i} className="msg ai">{it.text}</div>;
            case "progress": return <div key={i} className="msg progress">{it.text}</div>;
            case "status": return <div key={i} className="msg status">{it.text}</div>;
            case "tool": return <div key={i} className={`tool ${it.done ? (it.ok ? "ok" : "err") : "run"}`} title={it.summary}><b>{it.name}</b> <span>{it.summary}</span></div>;
          }
        })}
      </div>
      {refs.length > 0 && <div className="small muted pad">refs: {refs.map((r) => r.name).join(", ")}</div>}
      <div className="composer">
        <textarea value={text} placeholder={running ? "Message Claude (added to the current run)…" : agent.status === "waiting" ? "Answer Claude…" : "Describe what to draw…"} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <div className="row">
          <label className="button small">{busy ? "uploading…" : "＋ ref image"}<input type="file" accept="image/*" multiple hidden onChange={(e) => void attach(e.target.files)} /></label>
          <span className="muted small">context: layer + frame {frame}</span>
          <button className="primary" onClick={send}>Send</button>
        </div>
      </div>
    </section>
  );
}
