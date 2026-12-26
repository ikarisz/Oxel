import { composite, range, type Sprite } from "@oxel/core";
import { Pause, Play } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { imageToCanvas } from "./canvas-view";
import { useStore } from "./store";

type PreviewBg = "dark" | "check" | "light";

/**
 * Live animation preview: plays the selected tag with real frame durations.
 * Stops rAF completely when paused and clamps dt so backgrounded tabs never freeze.
 */
export function Preview({ sprite }: { sprite: Sprite }) {
  const { rev, frame, playing, previewTag, set } = useStore();
  const [speed, setSpeed] = useState(1);
  const [scaleMode, setScaleMode] = useState<number>(0); // 0 = auto-fit
  const [bg, setBg] = useState<PreviewBg>("dark");
  const [sandbox, setSandbox] = useState(false);
  const [runSpeed, setRunSpeed] = useState(60);
  const ref = useRef<HTMLCanvasElement>(null);

  const frames = useMemo(() => {
    const t = sprite.tags.find((x) => x.name === previewTag);
    return t ? range(t.from, t.to, t.direction) : sprite.frames.map((_, i) => i);
  }, [sprite, previewTag, rev]);

  // Only re-composite all frames when playing; when paused, only composite the active frame!
  const images = useMemo(() => {
    if (!playing) {
      const f = sprite.frames[frame] ?? sprite.frames[0];
      return f ? [imageToCanvas(composite(sprite, f.id, { includeNonExportable: false }))] : [];
    }
    return frames.map((i) => imageToCanvas(composite(sprite, sprite.frames[i]!.id, { includeNonExportable: false })));
  }, [frames, sprite, rev, playing, frame]);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const maxW = 248;
    const maxH = 144;
    const fitScale = Math.min(maxW / Math.max(1, sprite.width), maxH / Math.max(1, sprite.height));
    const scale =
      scaleMode > 0
        ? scaleMode
        : fitScale >= 1
          ? Math.max(1, Math.floor(fitScale))
          : fitScale;
    const sw = Math.max(1, Math.round(sprite.width * scale));
    const sh = Math.max(1, Math.round(sprite.height * scale));
    const W = sandbox ? Math.max(248, sw) : sw;
    const H = sh + (sandbox ? 8 : 0);
    c.width = W;
    c.height = H;
    const g = c.getContext("2d")!;
    g.imageSmoothingEnabled = false;

    const drawFrame = (idx: number, groundX: number) => {
      g.clearRect(0, 0, W, H);
      if (sandbox) {
        g.fillStyle = "#232325";
        g.fillRect(0, sh, W, H - sh);
        g.fillStyle = "#3a3a3e";
        const step = Math.max(8, Math.round(16 * scale));
        const offset = ((Math.floor(groundX * scale) % step) + step) % step;
        for (let gx = -offset; gx < W; gx += step) g.fillRect(gx, sh, Math.max(3, Math.round(6 * scale)), 2);
      }
      const img = images[idx % Math.max(1, images.length)];
      if (img) g.drawImage(img, sandbox ? Math.floor(W / 2 - sw / 2) : 0, 0, sw, sh);
    };

    if (!playing) {
      drawFrame(0, 0);
      return;
    }

    let k = 0;
    let acc = 0;
    let last = performance.now();
    let x = 0;
    let raf = 0;
    const tick = (now: number) => {
      // Clamp dt to 250ms so returning from a backgrounded tab never triggers a long catch-up loop.
      const dt = Math.min(250, Math.max(0, now - last)) * speed;
      last = now;
      if (images.length > 0) {
        acc += dt;
        x += (runSpeed * dt) / 1000;
        let guard = 0;
        let d = Math.max(10, sprite.frames[frames[k % frames.length]!]?.durationMs ?? 100);
        while (acc >= d && guard < 16) {
          acc -= d;
          k = (k + 1) % images.length;
          d = Math.max(10, sprite.frames[frames[k]!]?.durationMs ?? 100);
          guard++;
        }
        if (acc >= d) acc = 0;
      }
      drawFrame(k, x);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [images, playing, speed, scaleMode, sandbox, runSpeed, sprite, frames]);

  return (
    <section className="panel">
      <header>
        <h3>Preview</h3>
        <span className="meta">
          {previewTag ?? "all"} · {frames.length}f
        </span>
        <span className="tools">
          <button
            className="icon-btn"
            title="Play / Pause  Enter"
            onClick={() => set({ playing: !playing })}
          >
            {playing ? <Pause size={15} strokeWidth={1.5} /> : <Play size={15} strokeWidth={1.5} />}
          </button>
        </span>
      </header>
      <div className={`preview-box${bg === "check" ? " bg-check" : bg === "light" ? " bg-light" : ""}`}>
        <canvas ref={ref} />
      </div>
      <div className="row" style={{ marginTop: 8 }}>
        <select
          className="field sm"
          style={{ width: 68 }}
          value={speed}
          onChange={(e) => setSpeed(+e.target.value)}
          aria-label="Playback speed"
        >
          {[0.25, 0.5, 1, 2, 4].map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
        <select
          className="field sm"
          style={{ width: 64 }}
          value={scaleMode}
          onChange={(e) => setScaleMode(+e.target.value)}
          aria-label="Preview scale"
        >
          <option value={0}>Fit</option>
          <option value={1}>1×</option>
          <option value={2}>2×</option>
          <option value={4}>4×</option>
        </select>
        <select
          className="field sm"
          style={{ width: 76 }}
          value={bg}
          onChange={(e) => setBg(e.target.value as PreviewBg)}
          aria-label="Preview background"
        >
          <option value="dark">Dark</option>
          <option value="check">Check</option>
          <option value="light">Light</option>
        </select>
      </div>
      <div className="row" style={{ marginTop: 8 }}>
        <label className="check">
          <input type="checkbox" checked={sandbox} onChange={(e) => setSandbox(e.target.checked)} />
          Run test
        </label>
        <span className="grow" />
        {sandbox && (
          <>
            <input
              className="field sm num"
              style={{ width: 56 }}
              type="number"
              value={runSpeed}
              min={0}
              max={400}
              title="Ground speed, px/s"
              onChange={(e) => setRunSpeed(+e.target.value)}
            />
            <span className="mono muted" style={{ fontSize: 11 }}>
              px/s
            </span>
          </>
        )}
      </div>
    </section>
  );
}
