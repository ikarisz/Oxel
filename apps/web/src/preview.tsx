import { composite, range, type Sprite } from "@oxel/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { imageToCanvas } from "./canvas-view";
import { useStore } from "./store";

/** Animation preview: plays a tag (or all frames) with real durations; optional game sandbox. */
export function Preview({ sprite }: { sprite: Sprite }) {
  const { rev, playing, previewTag, set } = useStore();
  const [scale, setScale] = useState(3);
  const [speed, setSpeed] = useState(1);
  const [bg, setBg] = useState("#2b2a33");
  const [sandbox, setSandbox] = useState(false);
  const [runSpeed, setRunSpeed] = useState(60);
  const ref = useRef<HTMLCanvasElement>(null);

  const frames = useMemo(() => {
    const t = sprite.tags.find((x) => x.name === previewTag);
    return t ? range(t.from, t.to, t.direction) : sprite.frames.map((_, i) => i);
  }, [sprite, previewTag, rev]);
  // Pre-render every frame once per document change.
  const images = useMemo(() => frames.map((i) => imageToCanvas(composite(sprite, sprite.frames[i]!.id, { includeNonExportable: false }))), [frames, sprite, rev]);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const W = sandbox ? Math.max(320, sprite.width * scale * 4) : sprite.width * scale, H = sprite.height * scale + (sandbox ? 24 : 0);
    c.width = W;
    c.height = H;
    const g = c.getContext("2d")!;
    g.imageSmoothingEnabled = false;
    let k = 0, acc = 0, last = performance.now(), x = 0, raf = 0;
    const draw = () => {
      g.fillStyle = bg;
      g.fillRect(0, 0, W, H);
      if (sandbox) {
        const groundY = sprite.height * scale;
        g.fillStyle = "#3d5a3a";
        g.fillRect(0, groundY, W, H - groundY);
        g.fillStyle = "#2c4229";
        const off = Math.floor(-(x * scale)) % (16 * scale);
        for (let gx = off; gx < W; gx += 16 * scale) g.fillRect(gx, groundY, 8 * scale, 3);
      }
      const img = images[k % images.length];
      if (img) g.drawImage(img, sandbox ? Math.floor(W / 2 - (sprite.width * scale) / 2) : 0, 0, sprite.width * scale, sprite.height * scale);
    };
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
      draw();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [images, playing, scale, speed, bg, sandbox, runSpeed, sprite, frames]);

  return (
    <section className="panel">
      <header>
        Preview <span className="muted small">{previewTag ?? "all frames"} · {frames.length}f</span>
        <span><button onClick={() => set({ playing: !playing })}>{playing ? "■" : "▶"}</button></span>
      </header>
      <div className="preview"><canvas ref={ref} /></div>
      <div className="row small">
        <select value={scale} onChange={(e) => setScale(+e.target.value)}>{[1, 2, 3, 4, 6].map((s) => <option key={s} value={s}>{s}x</option>)}</select>
        <select value={speed} onChange={(e) => setSpeed(+e.target.value)}>{[0.25, 0.5, 1, 2, 4].map((s) => <option key={s} value={s}>{s}× speed</option>)}</select>
        <input type="color" value={bg} onChange={(e) => setBg(e.target.value)} title="Background" />
        <label><input type="checkbox" checked={sandbox} onChange={(e) => setSandbox(e.target.checked)} /> game sandbox</label>
        {sandbox && <label>px/s <input type="number" value={runSpeed} min={0} max={400} onChange={(e) => setRunSpeed(+e.target.value)} /></label>}
      </div>
    </section>
  );
}
