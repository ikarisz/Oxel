import { newId, type Image } from "@oxel/core";
import { ArrowUp, ImagePlus, Square, Undo2, X } from "lucide-react";
import { useEffect, useRef, useState, type ClipboardEvent } from "react";
import { agent } from "./agent";
import { confirmDialog } from "./native";
import { useStore } from "./store";

const I = { size: 15, strokeWidth: 1.5 };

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
  "32×32 fire slime with a 4-frame idle bounce",
  "Shade the selected layer with light from top-left",
  "Turn the attached reference into a 48×48 character",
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
  const activeLayerName = session?.doc.sprite?.layers.find((l) => l.id === layerId)?.name;

  const send = async (t = text.trim()) => {
    if (!t || !session) return;
    const f = session.doc.sprite?.frames[frame]?.id;
    const accepted = await agent.prompt(t, { ...(layerId ? { layerId } : {}), ...(f ? { frameId: f } : {}) });
    if (accepted) {
      setText("");
      setRefs([]);
    }
  };

  const attach = async (files: FileList | File[] | null) => {
    if (!files || !session) return;
    for (const f of [...files]) {
      if (!f.type.startsWith("image/")) continue;
      try {
        const r = await loadReference(f);
        const id = newId("ref");
        session.refs.push({ id, name: f.name || "pasted.png", image: r.image, png: r.png });
        setRefs((x) => [...x, { id, name: f.name || "pasted.png", url: r.url }]);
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

  const unattach = (id: string) => {
    if (!session) return;
    const i = session.refs.findIndex((r) => r.id === id);
    if (i >= 0) session.refs.splice(i, 1);
    setRefs((x) => x.filter((r) => r.id !== id));
  };

  const undoRun = async () => {
    if (!session || view.startDepth === null) return;
    const humanAfter = session.humanEditsSince(view.startDepth);
    if (humanAfter > 0) {
      const ok = await confirmDialog(
        `You made ${humanAfter} manual edit${humanAfter > 1 ? "s" : ""} since this AI run started. Undo everything back to before the run?`,
        "Undo AI run",
      );
      if (!ok) return;
    }
    const { undone } = session.undoTo(view.startDepth);
    set({
      status: `Undid ${undone} change${undone === 1 ? "" : "s"} from the last run`,
      agent: { ...view, startDepth: null },
    });
  };

  return (
    <aside className="claude" aria-label="AI Assistant">
      <header>
        <h3>AI Assistant</h3>
        <button
          className="btn xs ghost mono"
          style={{ fontSize: 11, maxWidth: 148, overflow: "hidden", textOverflow: "ellipsis" }}
          onClick={() => set({ byokOpen: true })}
          title="Switch model or API key"
        >
          {view.cost ? `$${view.cost.toFixed(2)} · ` : ""}
          {model}
        </button>
        <span className="grow" />
        {running && (
          <button className="btn xs" onClick={() => agent.stop()}>
            <Square size={11} strokeWidth={1.5} /> Stop
          </button>
        )}
        {!running && view.startDepth !== null && session && (
          <button className="btn xs ghost" title="Undo changes from the last run" onClick={() => void undoRun()}>
            <Undo2 size={13} strokeWidth={1.5} /> Undo run
          </button>
        )}
      </header>

      <div className="log" ref={log}>
        {view.items.length === 0 && (
          <div className="empty">
            <h4>Optional AI copilot</h4>
            <p style={{ margin: 0 }}>
              Describe a sprite, paste a reference image, or ask for shading and animation. Every change is a normal undoable edit.
            </p>
            {!hasKey && (
              <button className="btn sm" style={{ marginTop: 12 }} onClick={() => set({ byokOpen: true })}>
                Configure API key
              </button>
            )}
            <div className="suggest">
              {SUGGESTIONS.map((s) => (
                <button key={s} onClick={() => setText(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {view.items.map((it) => {
          switch (it.kind) {
            case "user":
              return (
                <div key={it.id} className="msg user">
                  {it.text}
                  {it.refs ? (
                    <span className="refs">
                      {it.refs} reference{it.refs > 1 ? "s" : ""}
                    </span>
                  ) : null}
                </div>
              );
            case "assistant":
              return (
                <div key={it.id} className="msg ai">
                  {it.text}
                </div>
              );
            case "progress":
              return (
                <div key={it.id} className="msg thinking">
                  {it.text}
                </div>
              );
            case "status":
              return (
                <div key={it.id} className={`msg status${it.tone === "error" ? " error" : ""}`}>
                  {it.text}
                </div>
              );
            case "tool":
              return (
                <div key={it.id} className={`toolcall ${it.done ? (it.ok ? "ok" : "err") : "run"}`} title={it.summary}>
                  <i />
                  <b>{it.name}</b>
                  <span>{it.summary}</span>
                </div>
              );
          }
        })}
      </div>

      <div className="composer">
        <div className="box">
          {refs.length > 0 && (
            <div className="refchips">
              {refs.map((r) => (
                <span key={r.id} className="refchip">
                  <img src={r.url} alt="" />
                  {r.name.slice(0, 18)}
                  <button
                    className="icon-btn"
                    style={{ width: 20, height: 20 }}
                    title="Remove"
                    onClick={() => unattach(r.id)}
                  >
                    <X size={12} strokeWidth={1.5} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <textarea
            value={text}
            disabled={!session}
            placeholder={
              running ? "Add a follow-up to this run" : view.status === "waiting" ? "Reply to assistant" : "Describe an edit or paste a reference"
            }
            onChange={(e) => setText(e.target.value)}
            onPaste={onPaste}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div className="row">
            <label className="icon-btn" title="Attach reference image (or paste)">
              <ImagePlus {...I} />
              <input
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  void attach(e.target.files);
                  e.target.value = "";
                }}
              />
            </label>
            <span className="mono muted" style={{ fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {activeLayerName ? `${activeLayerName} · ` : ""}frame {frame + 1}
            </span>
            <button
              className="btn xs accent"
              style={{ width: 28, padding: 0, justifyContent: "center" }}
              title="Send  Enter"
              disabled={!text.trim()}
              onClick={() => send()}
            >
              <ArrowUp {...I} />
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
