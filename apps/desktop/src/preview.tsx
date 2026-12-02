import { composite, range, type Sprite } from "@oxel/core";
import { Pause, Play } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { imageToCanvas } from "./canvas-view";
import { useStore } from "./store";

/** Live animation preview: plays the selected tag with real frame durations; optional run test. */
export function Preview({ sprite }: { sprite: Sprite }) {
  const { rev, playing, previewTag, set } = useStore();
  const [speed, setSpeed] = useState(1);
  const [sandbox, setSandbox] = useState(false);
  const [runSpeed, setRunSpeed] = useState(60);
  const ref = useRef<HTMLCanvasElement>(null);

  const frames = useMemo(() => {
    const t = sprite.tags.find((x) => x.name === previewTag);
    return t ? range(t.from, t.to, t.direction) : sprite.frames.map((_, i) => i);
  }, [sprite, previewTag, rev]);
  const images = useMemo(() => frames.map((i) => imageToCanvas(composite(sprite, sprite.frames[i]!.id, { includeNonExportable: false }))), [frames, sprite, rev]);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const scale = Math.max(1, Math.floor(Math.min(256 / sprite.width, 152 / sprite.height)));
    const sw = sprite.width * scale, sh = sprite.height * scale;
    const W = sandbox ? 256 : sw, H = sh + (sandbox ? 8 : 0);
    c.width = W;
    c.height = H;
    const g = c.getContext("2d")!;
    g.imageSmoothingEnabled = false;
    let k = 0, acc = 0, last = performance.now(), x = 0, raf = 0;
    const tick = (now: number) => {
      const dt = (now - last) * speed;
      last = now;
      if (playing && images.length) {
        acc += dt;
        x += (runSpeed * dt) / 1000;
        let d = sprite.frames[frames[k % frames.length]!]?.durationMs ?? 100;
        while (acc >= d) {
          acc -= d;
          k = (k + 1) % images.length;
          d = sprite.frames[frames[k]!]?.durationMs ?? 100;
        }
      }
      g.clearRect(0, 0, W, H);
      if (sandbox) {
        g.fillStyle = "#232325";
        g.fillRect(0, sh, W, H - sh);
        g.fillStyle = "#3a3a3e";
        const step = 16 * scale;
        for (let gx = -(Math.floor(x * scale) % step); gx < W; gx += step) g.fillRect(gx, sh, 6 * scale, 2);
      }
      const img = images[k % images.length];
      if (img) g.drawImage(img, sandbox ? Math.floor(W / 2 - sw / 2) : 0, 0, sw, sh);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [images, playing, speed, sandbox, runSpeed, sprite, frames]);

  return (
    <section className="panel">
      <header>
        <h3>Preview</h3>
        <span className="meta">{previewTag ?? "all"} · {frames.length}f</span>
        <span className="tools">
          <button className="icon-btn" title="Play  Enter" onClick={() => set({ playing: !playing })}>{playing ? <Pause size={16} strokeWidth={1.5} /> : <Play size={16} strokeWidth={1.5} />}</button>
        </span>
      </header>
      <div className="preview-box"><canvas ref={ref} /></div>
      <div className="row" style={{ marginTop: 12 }}>
        <select className="field" style={{ width: 88 }} value={speed} onChange={(e) => setSpeed(+e.target.value)} aria-label="Playback speed">
          {[0.25, 0.5, 1, 2].map((s) => <option key={s} value={s}>{s}×</option>)}
        </select>
        <label className="check"><input type="checkbox" checked={sandbox} onChange={(e) => setSandbox(e.target.checked)} /> Run test</label>
        {sandbox && <input className="field num" type="number" value={runSpeed} min={0} max={400} title="Ground speed, px/s" onChange={(e) => setRunSpeed(+e.target.value)} />}
      </div>
    </section>
  );
}
