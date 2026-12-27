import { composite, heightFromSilhouette, lightImage, normalMap, type Sprite } from "@oxel/core";
import { Play, Pause, Sun, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

interface Props {
  open: boolean;
  onClose(): void;
  sprite: Sprite | null;
  embedded?: boolean;
}

export function LightingSandboxModal({ open, onClose, sprite, embedded }: Props) {
  const [lightX, setLightX] = useState(0.5);
  const [lightY, setLightY] = useState(0.25);
  const [ambient, setAmbient] = useState(0.35);
  const [parallaxSpeed, setParallaxSpeed] = useState(40);
  const [playing, setPlaying] = useState(true);
  const [frameIdx, setFrameIdx] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const litFrames = useMemo(() => {
    if (!sprite) return [];
    const lx = lightX * sprite.width;
    const ly = lightY * sprite.height;
    const lz = Math.max(12, Math.max(sprite.width, sprite.height) * 0.45);
    const radius = Math.max(sprite.width, sprite.height) * 2.2;

    return sprite.frames.map((f) => {
      const flat = composite(sprite, f.id);
      const solid = new Uint8Array(flat.width * flat.height);
      for (let i = 0; i < solid.length; i++) {
        solid[i] = flat.data[i * 4 + 3]! > 0 ? 1 : 0;
      }
      const height = heightFromSilhouette(solid, flat.width, flat.height);
      const nrm = normalMap(height, solid, flat.width, flat.height, 2);
      const lit = lightImage(
        flat,
        nrm,
        [{ pos: [lx, ly, lz], color: [255, 224, 184], radius }],
        ambient,
      );
      return { lit, nrm };
    });
  }, [sprite, lightX, lightY, ambient]);

  useEffect(() => {
    if (!open || !playing || !litFrames.length) return;
    const id = setInterval(() => setFrameIdx((f) => (f + 1) % litFrames.length), 100);
    return () => clearInterval(id);
  }, [open, playing, litFrames.length]);

  useEffect(() => {
    if (!open || !canvasRef.current || !sprite || !litFrames.length) return;
    let raf = 0;
    const start = performance.now();

    const draw = (now: number) => {
      const c = canvasRef.current;
      if (!c) return;
      const ctx = c.getContext("2d")!;
      ctx.imageSmoothingEnabled = false;
      const t = (now - start) / 1000;
      const scroll = playing ? t * parallaxSpeed : 0;

      // Sky gradient + distant hills + ground tiles
      ctx.fillStyle = "#161824";
      ctx.fillRect(0, 0, c.width, c.height);

      // Far parallax hills
      ctx.fillStyle = "#222638";
      for (let x = -64; x < c.width + 64; x += 64) {
        const hx = ((x - (scroll * 0.3) % 64) + 64) % (c.width + 64) - 64;
        ctx.beginPath();
        ctx.arc(hx + 32, c.height - 48, 36, Math.PI, 0);
        ctx.fill();
      }

      // Ground strip
      ctx.fillStyle = "#2a2d3a";
      ctx.fillRect(0, c.height - 44, c.width, 44);
      ctx.fillStyle = "#3c4154";
      for (let x = -32; x < c.width + 32; x += 32) {
        const gx = ((x - scroll % 32) + 32) % (c.width + 32) - 32;
        ctx.fillRect(gx, c.height - 44, 16, 4);
      }

      // Dynamic light glow
      const gx = lightX * c.width;
      const gy = lightY * c.height;
      const grad = ctx.createRadialGradient(gx, gy, 4, gx, gy, 140);
      grad.addColorStop(0, "rgba(255, 200, 130, 0.25)");
      grad.addColorStop(1, "rgba(255, 200, 130, 0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, c.width, c.height);

      // Draw lit sprite centered
      const cur = litFrames[frameIdx % litFrames.length]!;
      const tmp = document.createElement("canvas");
      tmp.width = cur.lit.width;
      tmp.height = cur.lit.height;
      tmp.getContext("2d")!.putImageData(
        new ImageData(new Uint8ClampedArray(cur.lit.data), cur.lit.width, cur.lit.height),
        0,
        0,
      );
      const scale = Math.max(2, Math.min(4, Math.floor(140 / Math.max(cur.lit.width, cur.lit.height))));
      const dw = cur.lit.width * scale;
      const dh = cur.lit.height * scale;
      ctx.drawImage(tmp, Math.floor((c.width - dw) / 2), c.height - 44 - dh, dw, dh);

      raf = requestAnimationFrame(draw);
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [open, sprite, litFrames, frameIdx, lightX, lightY, parallaxSpeed, playing]);

  if (!open && !embedded) return null;

  return (
    <div className={embedded ? "tab-studio-wrap" : "scrim"} onMouseDown={(e) => !embedded && e.target === e.currentTarget && onClose()}>
      <div className={`modal${embedded ? " embedded-studio" : ""}`} style={{ width: embedded ? "min(920px, 100%)" : "min(620px, calc(100vw - 32px))" }}>
        <header>
          <Sun size={15} strokeWidth={1.5} />
          <h2>Lighting &amp; Parallax Sandbox</h2>
          <span className="grow" />
          <button className="icon-btn" onClick={onClose} aria-label="Close Lighting Modal">
            <X size={15} />
          </button>
        </header>

        <section style={{ padding: 14, display: "flex", flexDirection: "column", gap: 12 }}>
          {!sprite ? (
            <p className="muted">Open a sprite to preview dynamic lighting and parallax motion.</p>
          ) : (
            <>
              <div style={{ borderRadius: 8, overflow: "hidden", border: "1px solid var(--line)" }}>
                <canvas
                  ref={canvasRef}
                  width={580}
                  height={260}
                  style={{ display: "block", width: "100%", cursor: "crosshair" }}
                  onPointerMove={(e) => {
                    if (e.buttons !== 1) return;
                    const r = e.currentTarget.getBoundingClientRect();
                    setLightX(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)));
                    setLightY(Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)));
                  }}
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setLightX(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)));
                    setLightY(Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)));
                  }}
                />
              </div>

              <div className="row" style={{ gap: 12, flexWrap: "wrap", fontSize: 12 }}>
                <button className="btn sm" onClick={() => setPlaying((p) => !p)}>
                  {playing ? <Pause size={13} /> : <Play size={13} />} {playing ? "Pause" : "Play"}
                </button>
                <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span style={{ whiteSpace: "nowrap" }}>Ambient ({Math.round(ambient * 100)}%)</span>
                  <input type="range" style={{ width: 92 }} min={0.1} max={0.9} step={0.05} value={ambient} onChange={(e) => setAmbient(Number(e.target.value))} />
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span style={{ whiteSpace: "nowrap" }}>Scroll ({parallaxSpeed} px/s)</span>
                  <input type="range" style={{ width: 92 }} min={0} max={180} step={5} value={parallaxSpeed} onChange={(e) => setParallaxSpeed(Number(e.target.value))} />
                </label>
                <span className="muted" style={{ marginLeft: "auto" }}>Click/drag stage to move light</span>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
