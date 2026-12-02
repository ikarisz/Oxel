import { decodePxl, newId, parseHex, serializeSprite } from "@oxel/core";
import { useEffect, useState } from "react";
import { api, supabase, type Health } from "./api";
import { CanvasView } from "./canvas-view";
import { ChatPanel } from "./chat";
import { exportAs, type ExportKind } from "./export";
import { LayersPanel, PalettePanel, Timeline, Toolbar } from "./panels";
import { Preview } from "./preview";
import { RemoteSession } from "./session";
import { useStore, type ToolName } from "./store";

const DEFAULT_PALETTE = ["#14101e", "#3b2f4a", "#6b5a7a", "#a49ab0", "#f2eee6", "#7a2f3a", "#c8503c", "#f0a050", "#f5d76e", "#3c7a3c", "#7ec850", "#2c4a7a", "#4c8ac8", "#8cd0e8", "#8a5a3c", "#d8a07a"];

interface ProjectInfo {
  id: string;
  name: string;
  width: number | null;
  height: number | null;
  updated_at: string;
}

export function App() {
  const session = useStore((s) => s.session);
  return session ? <Editor /> : <Home />;
}

function Home() {
  const { openLocal, openRemote } = useStore();
  const [health, setHealth] = useState<Health | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  const [projects, setProjects] = useState<ProjectInfo[] | null>(null);
  const [err, setErr] = useState("");
  const [email, setEmail] = useState("");

  useEffect(() => {
    fetch("/api/health").then((r) => r.json()).then(setHealth).catch(() => setErr("Worker unreachable — run `pnpm dev`."));
    supabase?.auth.getSession().then(({ data }) => setSignedIn(!!data.session));
    supabase?.auth.onAuthStateChange((_e, s) => setSignedIn(!!s));
  }, []);
  const canUseCloud = !!health && (health.devAuth || signedIn);
  useEffect(() => {
    if (canUseCloud) api<ProjectInfo[]>("/api/projects").then(setProjects).catch((e: Error) => setErr(e.message));
  }, [canUseCloud]);

  const create = async () => {
    const name = prompt("Project name", "New sprite");
    if (!name) return;
    const p = await api<ProjectInfo>("/api/projects", { method: "POST", body: JSON.stringify({ name }) });
    openRemote(p.id);
  };
  const openFile = (f: File | undefined) => f && f.arrayBuffer().then((b) => openLocal(decodePxl(new Uint8Array(b))));

  return (
    <main className="home">
      <h1>Pixel <span className="muted">— sprite & animation workstation, built for Claude</span></h1>
      {err && <p className="error">{err}</p>}
      <div className="cards">
        <section className="card">
          <h2>Cloud projects</h2>
          {!health ? <p className="muted">checking worker…</p> : !canUseCloud ? (
            supabase ? (
              <form onSubmit={async (e) => { e.preventDefault(); const { error } = await supabase!.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin } }); setErr(error ? error.message : "Check your email for the sign-in link."); }}>
                <p className="muted small">Sign in to sync projects and use the AI agent.</p>
                <input type="email" required placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} /> <button className="primary">Email me a link</button>
              </form>
            ) : <p className="muted small">Supabase is not configured (set VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY) and DEV_AUTH is off.</p>
          ) : (
            <>
              <p className="muted small">{health.devAuth ? "Local dev mode (DEV_AUTH)." : "Signed in."} AI agent: {health.agent ? "ready" : "no ANTHROPIC_API_KEY on the Worker"}</p>
              <button className="primary" onClick={() => void create()}>+ New project</button>
              <ul className="projects">
                {projects?.map((p) => (
                  <li key={p.id}><button onClick={() => openRemote(p.id)}>{p.name}</button> <span className="muted small">{p.width ? `${p.width}×${p.height} · ` : ""}{new Date(p.updated_at).toLocaleDateString()}</span></li>
                ))}
                {projects?.length === 0 && <li className="muted small">No projects yet.</li>}
              </ul>
            </>
          )}
        </section>
        <section className="card">
          <h2>Local</h2>
          <p className="muted small">Edit without an account. Everything runs in your browser.</p>
          <button className="primary" onClick={() => fetch("/demo/lyra.pxl").then((r) => r.arrayBuffer()).then((b) => { openLocal(decodePxl(new Uint8Array(b))); useStore.getState().set({ previewTag: "run", playing: true, frame: 1, zoom: 10 }); })}>Open demo: Lyra the elf ranger (run cycle)</button>
          <button onClick={() => openLocal()}>New local sprite</button>
          <label className="button">Open .pxl file<input type="file" accept=".pxl" hidden onChange={(e) => openFile(e.target.files?.[0])} /></label>
        </section>
      </div>
    </main>
  );
}

function NewSprite() {
  const session = useStore((s) => s.session)!;
  const [w, setW] = useState(32);
  const [h, setH] = useState(32);
  const [mode, setMode] = useState<"indexed" | "rgba">("indexed");
  return (
    <div className="new-sprite card">
      <h2>New sprite</h2>
      <div className="row">
        <label>W <input type="number" min={1} max={1024} value={w} onChange={(e) => setW(+e.target.value)} /></label>
        <label>H <input type="number" min={1} max={1024} value={h} onChange={(e) => setH(+e.target.value)} /></label>
        <select value={mode} onChange={(e) => setMode(e.target.value as "indexed")}><option value="indexed">indexed (palette)</option><option value="rgba">rgba</option></select>
      </div>
      <div className="row">
        {[16, 32, 48, 64, 128].map((s) => <button key={s} onClick={() => { setW(s); setH(s); }}>{s}²</button>)}
      </div>
      <button className="primary" onClick={async () => {
        session.dispatch({ t: "sprite.create", width: w, height: h, colorMode: mode, palette: [0, ...DEFAULT_PALETTE.map(parseHex)], frameId: newId("frm") });
        await session.tool("layer_add", { name: "base", role: "base" });
        useStore.getState().set({ zoom: Math.max(1, Math.min(24, Math.floor(560 / Math.max(w, h)))), color: mode === "indexed" ? 1 : DEFAULT_PALETTE[0] });
      }}>Create</button>
      <p className="muted small">…or ask Claude in the panel on the right to set it up.</p>
    </div>
  );
}

const KEYS: Record<string, ToolName> = { b: "pencil", e: "eraser", l: "line", r: "rect", o: "ellipse", g: "fill", i: "picker" };

function Editor() {
  const { session, rev, status, connection, frame, previewTag, set, close } = useStore();
  const sprite = session?.doc.sprite ?? null;
  void rev;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea, select")) return;
      const st = useStore.getState();
      const s = st.session;
      if (!s) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); return e.shiftKey ? s.redo() : s.undo(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); return s.redo(); }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const n = s.doc.sprite?.frames.length ?? 1;
      if (KEYS[e.key.toLowerCase()]) st.set({ tool: KEYS[e.key.toLowerCase()]! });
      else if (e.key === "[") st.set({ brush: Math.max(1, st.brush - 1) });
      else if (e.key === "]") st.set({ brush: Math.min(16, st.brush + 1) });
      else if (e.key === ",") st.set({ frame: (st.frame - 1 + n) % n });
      else if (e.key === ".") st.set({ frame: (st.frame + 1) % n });
      else if (e.key === "Enter") st.set({ playing: !st.playing });
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => set({ status: "" }), 5000);
    return () => clearTimeout(t);
  }, [status, set]);

  if (!session) return null;
  const doExport = (k: string) => { if (k) exportAs(k as ExportKind, session.doc, previewTag, frame, session instanceof RemoteSession ? "project" : "sprite"); };
  const importPxl = (f: File | undefined) => f && f.arrayBuffer().then((b) => {
    const d = decodePxl(new Uint8Array(b));
    if (session.dispatch({ t: "doc.restore", sprite: d.sprite ? serializeSprite(d.sprite) : null })) set({ status: `imported ${f.name}` });
  });

  return (
    <div className="editor">
      <header className="top">
        <button onClick={close}>← Home</button>
        <b>Pixel</b>
        <span className="muted small">{session.kind === "remote" ? `project · ${connection}` : "local"}{sprite ? ` · ${sprite.width}×${sprite.height} ${sprite.colorMode} · ${sprite.layers.length} layers · ${sprite.frames.length} frames` : ""}</span>
        <span className="grow" />
        <label className="button small">Import .pxl<input type="file" accept=".pxl" hidden onChange={(e) => importPxl(e.target.files?.[0])} /></label>
        <select value="" onChange={(e) => doExport(e.target.value)} disabled={!sprite}>
          <option value="">Export…</option>
          <option value="sheet">Sprite sheet PNG</option>
          <option value="sheet4x">Sprite sheet PNG @4x</option>
          <option value="gif">Animated GIF</option>
          <option value="aseprite">Aseprite JSON + PNG</option>
          <option value="godot">Godot SpriteFrames (.tres)</option>
          <option value="phaser">Phaser atlas</option>
          <option value="unity">Unity slices</option>
          <option value="frame">Current frame PNG</option>
          <option value="pxl">Project file (.pxl)</option>
        </select>
      </header>
      {sprite && <Toolbar />}
      <div className="main">
        <div className="center">
          {sprite ? <CanvasView /> : <NewSprite />}
          {status && <div className="toast">{status}</div>}
        </div>
        <aside className="side">
          {sprite && <Preview sprite={sprite} />}
          {sprite && <LayersPanel sprite={sprite} />}
          {sprite && <PalettePanel sprite={sprite} />}
          <ChatPanel />
        </aside>
      </div>
      {sprite && <Timeline sprite={sprite} />}
    </div>
  );
}
