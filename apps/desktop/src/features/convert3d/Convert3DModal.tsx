import { toHex, type Command, type Image } from "@oxel/core";
import {
  Box,
  Compass,
  Film,
  Layers,
  Palette,
  Pause,
  Play,
  RefreshCw,
  RotateCw,
  Sun,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { newDocument } from "../../files";
import { useStore } from "../../store";
import { buildAnimationBakeCommands, buildStaticBakeCommands, defaultBakeConfig } from "./baker";
import "./convert3d.css";
import { countSceneTriangles, loadModelFromBytes } from "./loader";
import { clamp } from "./math";
import { BUILTIN_PRESETS, loadBuiltinPreset } from "./primitives";
import {
  CAMERA_PRESETS,
  defaultCameraConfig,
  defaultLightConfig,
  defaultStyleConfig,
  renderSceneToPixelArt,
  renderSceneWireframe,
} from "./renderer";
import type {
  BakeAnimationMode,
  BuiltinPresetId,
  CameraConfig,
  CameraPreset,
  DitherMode,
  LightConfig,
  OutlineMode,
  PaletteMode,
  PreviewMode,
  Scene3D,
  StyleConfig,
} from "./types";

export interface Convert3DPanelProps {
  onClose?: () => void;
  /** Optional custom command handler; defaults to dispatching into the active Oxel session. */
  onApplyCommands?: (cmds: Command[], label: string) => void;
}

export interface Convert3DModalProps extends Convert3DPanelProps {
  open: boolean;
  onClose: () => void;
}

const SIZE_PRESETS = [24, 32, 48, 64, 96, 128] as const;

const CAMERA_BUTTONS: { id: CameraPreset; label: string }[] = [
  { id: "side", label: "Side" },
  { id: "iso", label: "Iso 2:1" },
  { id: "three-quarter", label: "3/4" },
  { id: "front", label: "Front" },
  { id: "turntable", label: "Turntable" },
];

function drawImageToCanvas(canvas: HTMLCanvasElement, img: Image, splitImg?: Image, splitRatio = 0.5) {
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.imageSmoothingEnabled = false;

  if (!splitImg) {
    const idata = new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);
    ctx.putImageData(idata, 0, 0);
    return;
  }

  const splitX = Math.round(img.width * clamp(splitRatio, 0, 1));
  const merged = new Uint8ClampedArray(img.data.length);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const o = (y * img.width + x) * 4;
      const src = x < splitX ? splitImg.data : img.data;
      merged[o] = src[o]!;
      merged[o + 1] = src[o + 1]!;
      merged[o + 2] = src[o + 2]!;
      merged[o + 3] = src[o + 3]!;
    }
  }
  ctx.putImageData(new ImageData(merged, img.width, img.height), 0, 0);
}

export function Convert3DPanel({ onClose, onApplyCommands }: Convert3DPanelProps) {
  const session = useStore((s) => s.session);
  const docPalette = session?.doc.sprite?.palette.colors;

  const [presetId, setPresetId] = useState<BuiltinPresetId | "custom">("knight");
  const [scene, setScene] = useState<Scene3D>(() => loadBuiltinPreset("knight"));
  const [camera, setCamera] = useState<CameraConfig>(() => defaultCameraConfig("three-quarter"));
  const [light, setLight] = useState<LightConfig>(() => defaultLightConfig());
  const [style, setStyle] = useState<StyleConfig>(() => {
    const sp = useStore.getState().session?.doc.sprite;
    const w = sp ? clamp(sp.width, 16, 128) : 48;
    const h = sp ? clamp(sp.height, 16, 128) : 48;
    return defaultStyleConfig(w, h);
  });

  const [viewMode, setViewMode] = useState<PreviewMode>("pixel");
  const [splitRatio, setSplitRatio] = useState(0.45);
  const [animMode, setAnimMode] = useState<BakeAnimationMode>("clip");
  const [clipName, setClipName] = useState<string>("walk");
  const [timeSec, setTimeSec] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [frameCount, setFrameCount] = useState(8);
  const [fps, setFps] = useState(10);
  const [turntableSteps, setTurntableSteps] = useState<4 | 8 | 12 | 16>(8);
  const [layerName, setLayerName] = useState("3D Knight");
  const [resizeCanvas, setResizeCanvas] = useState(true);
  const viewportRef = useRef<HTMLDivElement>(null);
  const splitDragCleanupRef = useRef<(() => void) | null>(null);
  const [replacePalette, setReplacePalette] = useState(true);
  const [dropActive, setDropActive] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [status, setStatus] = useState<{ text: string; err?: boolean } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragRef = useRef<{ mode: "orbit" | "pan"; x: number; y: number; cam: CameraConfig } | null>(null);
  const dialDraggingRef = useRef(false);

  const activeClip = useMemo(
    () => scene.animations.find((a) => a.name === clipName) ?? scene.animations[0],
    [scene, clipName],
  );
  const triCount = useMemo(() => countSceneTriangles(scene), [scene]);

  // Select a built-in showcase model
  const selectPreset = useCallback((id: BuiltinPresetId) => {
    const next = loadBuiltinPreset(id);
    const info = BUILTIN_PRESETS.find((p) => p.id === id);
    setPresetId(id);
    setScene(next);
    setCamera(defaultCameraConfig(info?.defaultCamera ?? "three-quarter"));
    const firstClip = next.animations[1]?.name ?? next.animations[0]?.name ?? "";
    setClipName(firstClip);
    setAnimMode(next.animations.length > 0 ? "clip" : "turntable");
    setTimeSec(0);
    setLayerName(`3D ${next.name}`);
    setStatus(null);
  }, []);

  // Load dropped or selected .glb / .gltf / .obj file
  const handleFile = useCallback(async (file: File) => {
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const loaded = loadModelFromBytes(buf, file.name);
      setPresetId("custom");
      setScene(loaded);
      setCamera(defaultCameraConfig("three-quarter"));
      setClipName(loaded.animations[0]?.name ?? "");
      setAnimMode(loaded.animations.length > 0 ? "clip" : "turntable");
      setTimeSec(0);
      setLayerName(`3D ${loaded.name}`);
      setStatus({ text: `Loaded ${file.name} (${countSceneTriangles(loaded)} tris)` });
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : String(e), err: true });
    }
  }, []);

  // Animation / Turntable playback loop
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (animMode === "turntable" || !activeClip) {
        setCamera((c) => ({ ...c, yaw: (c.yaw + dt * 72) % 360 }));
      } else {
        setTimeSec((t) => (t + dt) % activeClip.duration);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, animMode, activeClip]);

  // Render preview on parameter change
  const renderResult = useMemo(
    () =>
      renderSceneToPixelArt(scene, camera, light, style, {
        clipName: activeClip?.name,
        timeSec,
        documentPalette: docPalette,
      }),
    [scene, camera, light, style, activeClip, timeSec, docPalette],
  );

  const wireImage = useMemo(() => {
    if (viewMode !== "wireframe") return null;
    return renderSceneWireframe(scene, camera, style.width, style.height, activeClip?.name, timeSec);
  }, [viewMode, scene, camera, style.width, style.height, activeClip, timeSec]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (viewMode === "wireframe" && wireImage) {
      drawImageToCanvas(canvas, wireImage);
    } else if (viewMode === "normal") {
      drawImageToCanvas(canvas, renderResult.normalImage);
    } else if (viewMode === "shaded") {
      drawImageToCanvas(canvas, renderResult.shadedImage);
    } else if (viewMode === "split") {
      drawImageToCanvas(canvas, renderResult.pixelImage, renderResult.shadedImage, splitRatio);
    } else {
      drawImageToCanvas(canvas, renderResult.pixelImage);
    }
  }, [renderResult, wireImage, viewMode, splitRatio]);

  // Display scale so small sprites fill the stage crisply
  const displayScale = useMemo(() => {
    const maxDim = Math.max(style.width, style.height);
    return Math.max(1, Math.floor(384 / maxDim));
  }, [style.width, style.height]);

  // Viewport pointer orbit / pan / zoom
  const onViewportPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button, input, .c3d-split-handle")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const mode = e.button === 2 || e.shiftKey ? "pan" : "orbit";
    dragRef.current = { mode, x: e.clientX, y: e.clientY, cam: { ...camera } };
    setDragging(true);
  };

  const onViewportPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (d.mode === "orbit") {
      setCamera({
        ...d.cam,
        yaw: ((d.cam.yaw - dx * 0.65) % 360 + 360) % 360,
        pitch: clamp(d.cam.pitch + dy * 0.55, -85, 85),
      });
    } else {
      setCamera({
        ...d.cam,
        panX: clamp(d.cam.panX + dx / 220, -1, 1),
        panY: clamp(d.cam.panY + dy / 220, -1, 1),
      });
    }
  };

  const onViewportPointerUp = () => {
    dragRef.current = null;
    setDragging(false);
  };

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 0.91;
      setCamera((c) => ({ ...c, zoom: clamp(c.zoom * factor, 0.35, 4) }));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      splitDragCleanupRef.current?.();
      splitDragCleanupRef.current = null;
    };
  }, []);

  // Interactive 2D light dial
  const updateLightFromDial = (clientX: number, clientY: number, el: HTMLDivElement) => {
    const rect = el.getBoundingClientRect();
    const nx = clamp(((clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
    const ny = clamp(1 - ((clientY - rect.top) / rect.height) * 2, -1, 1);
    const r = Math.min(1, Math.hypot(nx, ny));
    const clampedX = r > 0 ? (nx / Math.max(1, Math.hypot(nx, ny))) : 0;
    const clampedY = r > 0 ? (ny / Math.max(1, Math.hypot(nx, ny))) : 0;
    const nz = Math.sqrt(Math.max(0.02, 1 - clampedX * clampedX - clampedY * clampedY));
    const elevation = clamp(Math.asin(clamp(clampedY, -0.95, 0.95)) * (180 / Math.PI), -60, 85);
    const azimuth = Math.atan2(clampedX, nz) * (180 / Math.PI);
    setLight((l) => ({ ...l, azimuth: Math.round(azimuth), elevation: Math.round(elevation) }));
  };

  const dialDotPos = useMemo(() => {
    const az = (light.azimuth * Math.PI) / 180;
    const el = (light.elevation * Math.PI) / 180;
    const x = Math.sin(az) * Math.cos(el);
    const y = Math.sin(el);
    return { left: `${50 + x * 42}%`, top: `${50 - y * 42}%` };
  }, [light.azimuth, light.elevation]);

  // Bake commands to Oxel document
  const dispatchBake = useCallback(
    (mode: "static" | "animation") => {
      try {
        const st = useStore.getState();
        const activeSession = st.session ?? newDocument();
        const doc = activeSession.doc;

        const bakeCfg = {
          ...defaultBakeConfig(scene),
          mode,
          animMode: scene.animations.length > 0 ? animMode : ("turntable" as BakeAnimationMode),
          clipName: activeClip?.name,
          frameCount,
          fps,
          turntableSteps,
          layerName: layerName.trim() || `3D ${scene.name}`,
          tagName:
            animMode === "turntable" || !activeClip
              ? `turntable-${turntableSteps}dir`
              : activeClip.name,
          resizeCanvas,
          replacePalette,
        };

        const plan =
          mode === "animation"
            ? buildAnimationBakeCommands(doc, scene, camera, light, style, bakeCfg)
            : buildStaticBakeCommands(doc, scene, camera, light, style, bakeCfg, {
                frameIndex: st.frame,
                clipName: activeClip?.name,
                timeSec,
              });

        if (onApplyCommands) {
          onApplyCommands(plan.commands, plan.label);
        } else {
          const ok = activeSession.dispatch(
            plan.commands.length === 1
              ? plan.commands[0]!
              : { t: "batch", label: plan.label, cmds: plan.commands },
          );
          if (!ok) {
            setStatus({ text: useStore.getState().status || "Bake failed", err: true });
            return;
          }
          useStore.getState().set({ layerId: plan.layerId });
        }

        setStatus({
          text:
            mode === "animation"
              ? `Baked ${plan.frameCount} frames (${plan.width}x${plan.height}, tag "${plan.tagName}")`
              : `Baked static frame (${plan.width}x${plan.height}, ${renderResult.palette.length - 1} colors)`,
        });
      } catch (e) {
        setStatus({ text: e instanceof Error ? e.message : String(e), err: true });
      }
    },
    [
      scene,
      animMode,
      activeClip,
      frameCount,
      fps,
      turntableSteps,
      layerName,
      resizeCanvas,
      replacePalette,
      camera,
      light,
      style,
      timeSec,
      onApplyCommands,
      renderResult.palette.length,
    ],
  );

  const bakeFrameCount =
    animMode === "turntable" || !activeClip ? turntableSteps : frameCount;

  return (
    <div className="c3d-panel">
      {/* Header */}
      <header className="c3d-header">
        <h2>
          <Box size={16} />
          3D to Pixel
        </h2>
        <span className="c3d-meta-pill">
          {scene.name} · {triCount} tris
        </span>

        <div className="seg" role="group" aria-label="Built-in 3D models">
          {BUILTIN_PRESETS.map((p) => (
            <button
              key={p.id}
              className={presetId === p.id ? "on" : ""}
              onClick={() => selectPreset(p.id)}
              title={p.subtitle}
            >
              {p.label.split(" ").pop()}
            </button>
          ))}
        </div>

        <span className="grow" />

        <input
          ref={fileInputRef}
          type="file"
          accept=".glb,.gltf,.obj"
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleFile(f);
            e.target.value = "";
          }}
        />
        <button className="btn sm" onClick={() => fileInputRef.current?.click()}>
          <Upload size={13} />
          Load .GLB / .OBJ
        </button>

        {onClose && (
          <button className="icon-btn" title="Close  Esc" onClick={onClose}>
            <X size={16} />
          </button>
        )}
      </header>

      <div className="c3d-body">
        {/* Left/Center Viewport Stage */}
        <div className="c3d-stage">
          <div
            ref={viewportRef}
            className={`c3d-viewport${dragging ? " dragging" : ""}${dropActive ? " drop-active" : ""}`}
            onPointerDown={onViewportPointerDown}
            onPointerMove={onViewportPointerMove}
            onPointerUp={onViewportPointerUp}
            onPointerCancel={onViewportPointerUp}
            onContextMenu={(e) => e.preventDefault()}
            onDragOver={(e) => {
              e.preventDefault();
              setDropActive(true);
            }}
            onDragLeave={() => setDropActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDropActive(false);
              const f = e.dataTransfer.files?.[0];
              if (f) void handleFile(f);
            }}
          >
            {/* Top HUD: View Modes */}
            <div className="c3d-hud-top">
              <div className="c3d-pill-bar" role="group" aria-label="Preview mode">
                {(["pixel", "split", "shaded", "normal", "wireframe"] as PreviewMode[]).map((m) => (
                  <button
                    key={m}
                    className={viewMode === m ? "on" : ""}
                    onClick={() => setViewMode(m)}
                  >
                    {m === "wireframe" ? "Wire" : m[0]!.toUpperCase() + m.slice(1)}
                  </button>
                ))}
              </div>

              <div className="c3d-pill-bar" role="group" aria-label="Projection">
                <button
                  className={camera.projection === "orthographic" ? "on" : ""}
                  onClick={() => setCamera((c) => ({ ...c, projection: "orthographic" }))}
                >
                  Ortho
                </button>
                <button
                  className={camera.projection === "perspective" ? "on" : ""}
                  onClick={() => setCamera((c) => ({ ...c, projection: "perspective" }))}
                >
                  Persp
                </button>
              </div>
            </div>

            {/* Live Pixel Canvas */}
            <div
              className="c3d-canvas-wrap"
              style={{
                width: style.width * displayScale,
                height: style.height * displayScale,
              }}
            >
              <canvas
                ref={canvasRef}
                className="c3d-canvas"
                style={{
                  width: style.width * displayScale,
                  height: style.height * displayScale,
                }}
              />
              {viewMode === "split" && (
                <div className="c3d-split-line" style={{ left: `${splitRatio * 100}%` }}>
                  <div
                    className="c3d-split-handle"
                    title="Drag to compare Shaded vs Pixel Art"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      const wrap = e.currentTarget.parentElement?.parentElement;
                      if (!wrap) return;
                      const rect = wrap.getBoundingClientRect();
                      const move = (ev: PointerEvent) => {
                        setSplitRatio(clamp((ev.clientX - rect.left) / rect.width, 0.05, 0.95));
                      };
                      const cleanup = () => {
                        window.removeEventListener("pointermove", move);
                        window.removeEventListener("pointerup", cleanup);
                        window.removeEventListener("pointercancel", cleanup);
                        if (splitDragCleanupRef.current === cleanup) splitDragCleanupRef.current = null;
                      };
                      splitDragCleanupRef.current?.();
                      splitDragCleanupRef.current = cleanup;
                      window.addEventListener("pointermove", move);
                      window.addEventListener("pointerup", cleanup);
                      window.addEventListener("pointercancel", cleanup);
                    }}
                  >
                    ||
                  </div>
                </div>
              )}
            </div>

            {/* Bottom HUD: Camera Presets + Readout */}
            <div className="c3d-hud-bottom">
              <div className="c3d-pill-bar" role="group" aria-label="Camera presets">
                <Compass size={12} style={{ margin: "0 4px 0 6px", color: "var(--muted)" }} />
                {CAMERA_BUTTONS.map((btn) => (
                  <button
                    key={btn.id}
                    onClick={() => {
                      setCamera((c) => ({ ...c, ...CAMERA_PRESETS[btn.id] }));
                      if (btn.id === "turntable") setAnimMode("turntable");
                    }}
                  >
                    {btn.label}
                  </button>
                ))}
                <button
                  title="Reset camera"
                  onClick={() => setCamera(defaultCameraConfig("three-quarter"))}
                >
                  <RefreshCw size={11} />
                </button>
              </div>

              <div className="c3d-readout">
                YAW {Math.round(camera.yaw)}° · PITCH {Math.round(camera.pitch)}° · {style.width}×{style.height} ·{" "}
                {Math.max(0, renderResult.palette.length - 1)} COL
              </div>
            </div>
          </div>

          {/* Animation & Turntable Timeline */}
          <div className="c3d-timeline">
            <button
              className="icon-btn on"
              title={playing ? "Pause preview" : "Play preview"}
              onClick={() => setPlaying((p) => !p)}
            >
              {playing ? <Pause size={14} /> : <Play size={14} />}
            </button>

            <div className="seg" role="group" aria-label="Animation bake source">
              <button
                className={animMode === "clip" ? "on" : ""}
                disabled={scene.animations.length === 0}
                onClick={() => setAnimMode("clip")}
              >
                <Film size={11} style={{ marginRight: 4, verticalAlign: "-1px" }} />
                Clip
              </button>
              <button
                className={animMode === "turntable" ? "on" : ""}
                onClick={() => setAnimMode("turntable")}
              >
                <RotateCw size={11} style={{ marginRight: 4, verticalAlign: "-1px" }} />
                Turntable
              </button>
            </div>

            {animMode === "clip" && activeClip ? (
              <>
                <select
                  className="field"
                  style={{ width: 108, height: 26, fontSize: 12 }}
                  value={activeClip.name}
                  onChange={(e) => {
                    setClipName(e.target.value);
                    setTimeSec(0);
                  }}
                >
                  {scene.animations.map((a) => (
                    <option key={a.name} value={a.name}>
                      {a.name} ({a.duration.toFixed(1)}s)
                    </option>
                  ))}
                </select>
                <input
                  type="range"
                  min={0}
                  max={activeClip.duration}
                  step={0.01}
                  value={timeSec}
                  onChange={(e) => {
                    setPlaying(false);
                    setTimeSec(Number(e.target.value));
                  }}
                />
                <span className="mono muted" style={{ fontSize: 11 }}>
                  {timeSec.toFixed(2)}s
                </span>
                <label className="row" style={{ gap: 4, fontSize: 11, color: "var(--muted)" }}>
                  F
                  <input
                    className="field num"
                    style={{ width: 46, height: 26 }}
                    type="number"
                    min={2}
                    max={64}
                    value={frameCount}
                    onChange={(e) => setFrameCount(clamp(Number(e.target.value) || 8, 2, 64))}
                  />
                </label>
                <label className="row" style={{ gap: 4, fontSize: 11, color: "var(--muted)" }}>
                  FPS
                  <input
                    className="field num"
                    style={{ width: 46, height: 26 }}
                    type="number"
                    min={1}
                    max={30}
                    value={fps}
                    onChange={(e) => setFps(clamp(Number(e.target.value) || 10, 1, 30))}
                  />
                </label>
              </>
            ) : (
              <>
                <div className="seg" role="group" aria-label="Turntable angles">
                  {([4, 8, 12, 16] as const).map((n) => (
                    <button
                      key={n}
                      className={turntableSteps === n ? "on" : ""}
                      onClick={() => setTurntableSteps(n)}
                    >
                      {n}-dir
                    </button>
                  ))}
                </div>
                <input
                  type="range"
                  min={0}
                  max={359}
                  step={1}
                  value={Math.round(camera.yaw)}
                  onChange={(e) => {
                    setPlaying(false);
                    setCamera((c) => ({ ...c, yaw: Number(e.target.value) }));
                  }}
                />
                <span className="mono muted" style={{ fontSize: 11 }}>
                  {Math.round(camera.yaw)}°
                </span>
              </>
            )}
          </div>
        </div>

        {/* Right Inspector */}
        <aside className="c3d-inspector">
          <div className="c3d-inspector-scroll">
            {/* Pixel Size */}
            <div className="c3d-group">
              <div className="c3d-group-head">
                <span>
                  <Layers size={13} /> Pixel Output
                </span>
                <div className="seg">
                  <button
                    className={style.supersample === 1 ? "on" : ""}
                    onClick={() => setStyle((s) => ({ ...s, supersample: 1 }))}
                    title="Direct crisp pixel-center rasterization"
                  >
                    1×
                  </button>
                  <button
                    className={style.supersample === 2 ? "on" : ""}
                    onClick={() => setStyle((s) => ({ ...s, supersample: 2 }))}
                    title="2x2 majority coverage vote (zero color blur)"
                  >
                    2×
                  </button>
                </div>
              </div>

              <div className="c3d-size-chips">
                {SIZE_PRESETS.map((sz) => (
                  <button
                    key={sz}
                    className={style.width === sz && style.height === sz ? "on" : ""}
                    onClick={() => setStyle((s) => ({ ...s, width: sz, height: sz }))}
                  >
                    {sz}
                  </button>
                ))}
              </div>

              <div className="row">
                <span className="muted" style={{ fontSize: 12 }}>
                  W
                </span>
                <input
                  className="field num"
                  type="number"
                  min={16}
                  max={256}
                  value={style.width}
                  onChange={(e) =>
                    setStyle((s) => ({ ...s, width: clamp(Number(e.target.value) || 48, 16, 256) }))
                  }
                />
                <span className="muted" style={{ fontSize: 12 }}>
                  H
                </span>
                <input
                  className="field num"
                  type="number"
                  min={16}
                  max={256}
                  value={style.height}
                  onChange={(e) =>
                    setStyle((s) => ({ ...s, height: clamp(Number(e.target.value) || 48, 16, 256) }))
                  }
                />
                <span className="grow" />
                <span className="mono muted" style={{ fontSize: 11 }}>
                  {renderResult.coveredPixels} px
                </span>
              </div>
            </div>

            {/* Lighting Dial & Toon Bands */}
            <div className="c3d-group">
              <div className="c3d-group-head">
                <span>
                  <Sun size={13} /> Lighting & Shading
                </span>
                <span className="mono muted" style={{ fontSize: 11 }}>
                  {light.azimuth}° / {light.elevation}°
                </span>
              </div>

              <div className="c3d-light-row">
                <div
                  className="c3d-dial"
                  title="Drag to aim directional key light"
                  onPointerDown={(e) => {
                    dialDraggingRef.current = true;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    updateLightFromDial(e.clientX, e.clientY, e.currentTarget);
                  }}
                  onPointerMove={(e) => {
                    if (!dialDraggingRef.current) return;
                    updateLightFromDial(e.clientX, e.clientY, e.currentTarget);
                  }}
                  onPointerUp={() => {
                    dialDraggingRef.current = false;
                  }}
                >
                  <div className="c3d-dial-cross-h" />
                  <div className="c3d-dial-cross-v" />
                  <div className="c3d-dial-dot" style={dialDotPos} />
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <label className="c3d-slider-row" style={{ gridTemplateColumns: "52px 1fr 26px" }}>
                    <span>Bands</span>
                    <input
                      type="range"
                      min={2}
                      max={5}
                      step={1}
                      value={light.toonBands}
                      onChange={(e) => setLight((l) => ({ ...l, toonBands: Number(e.target.value) }))}
                    />
                    <span className="mono">{light.toonBands}</span>
                  </label>
                  <label className="c3d-slider-row" style={{ gridTemplateColumns: "52px 1fr 26px" }}>
                    <span>Amb</span>
                    <input
                      type="range"
                      min={0}
                      max={0.85}
                      step={0.05}
                      value={light.ambient}
                      onChange={(e) => setLight((l) => ({ ...l, ambient: Number(e.target.value) }))}
                    />
                    <span className="mono">{Math.round(light.ambient * 100)}</span>
                  </label>
                  <label className="c3d-slider-row" style={{ gridTemplateColumns: "52px 1fr 26px" }}>
                    <span>Rim</span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={light.rimStrength}
                      onChange={(e) =>
                        setLight((l) => ({ ...l, rimStrength: Number(e.target.value) }))
                      }
                    />
                    <span className="mono">{Math.round(light.rimStrength * 100)}</span>
                  </label>
                </div>
              </div>
            </div>

            {/* Palette, Dither & Outline */}
            <div className="c3d-group">
              <div className="c3d-group-head">
                <span>
                  <Palette size={13} /> Palette & Stylize
                </span>
                <div className="seg">
                  {(["extract", "document"] as PaletteMode[]).map((pm) => (
                    <button
                      key={pm}
                      className={style.paletteMode === pm ? "on" : ""}
                      disabled={pm === "document" && (!docPalette || docPalette.length <= 1)}
                      onClick={() => setStyle((s) => ({ ...s, paletteMode: pm }))}
                    >
                      {pm === "extract" ? "Auto" : "Doc"}
                    </button>
                  ))}
                </div>
              </div>

              {style.paletteMode === "extract" && (
                <label className="c3d-slider-row">
                  <span>Colors</span>
                  <input
                    type="range"
                    min={4}
                    max={48}
                    step={1}
                    value={style.maxColors}
                    onChange={(e) =>
                      setStyle((s) => ({ ...s, maxColors: Number(e.target.value) }))
                    }
                  />
                  <span className="mono">{style.maxColors}</span>
                </label>
              )}

              <div className="c3d-swatches" aria-label="Active quantized palette">
                {renderResult.palette.slice(1, 33).map((c, idx) => (
                  <span
                    key={`${idx}_${c}`}
                    className="c3d-swatch"
                    style={{ background: toHex(c) }}
                    title={toHex(c)}
                  />
                ))}
              </div>

              <div className="row">
                <span className="secondary" style={{ fontSize: 12, width: 54 }}>
                  Dither
                </span>
                <select
                  className="field"
                  style={{ height: 28, fontSize: 12 }}
                  value={style.dither}
                  onChange={(e) => setStyle((s) => ({ ...s, dither: e.target.value as DitherMode }))}
                >
                  <option value="none">None</option>
                  <option value="bayer2">Bayer 2×2</option>
                  <option value="bayer4">Bayer 4×4</option>
                  <option value="checker">Checker</option>
                </select>
              </div>

              {style.dither !== "none" && (
                <label className="c3d-slider-row">
                  <span>Strength</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={style.ditherStrength}
                    onChange={(e) =>
                      setStyle((s) => ({ ...s, ditherStrength: Number(e.target.value) }))
                    }
                  />
                  <span className="mono">{Math.round(style.ditherStrength * 100)}%</span>
                </label>
              )}

              <div className="row">
                <span className="secondary" style={{ fontSize: 12, width: 54 }}>
                  Outline
                </span>
                <div className="seg" style={{ flex: 1, justifyContent: "space-between" }}>
                  {(["none", "dark", "selout"] as OutlineMode[]).map((om) => (
                    <button
                      key={om}
                      style={{ flex: 1 }}
                      className={style.outline === om ? "on" : ""}
                      onClick={() => setStyle((s) => ({ ...s, outline: om }))}
                    >
                      {om === "none" ? "Off" : om === "dark" ? "Dark" : "Selout"}
                    </button>
                  ))}
                </div>
                {style.outline === "dark" && (
                  <input
                    type="color"
                    value={style.outlineColor}
                    onChange={(e) => setStyle((s) => ({ ...s, outlineColor: e.target.value }))}
                    title="Outline color"
                  />
                )}
              </div>

              <label className="check" style={{ fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={style.cleanup}
                  onChange={(e) => setStyle((s) => ({ ...s, cleanup: e.target.checked }))}
                />
                Orphan pixel cleanup
              </label>

              <label className="check" style={{ fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={style.bakeNormalLayer}
                  onChange={(e) => setStyle((s) => ({ ...s, bakeNormalLayer: e.target.checked }))}
                />
                Include normal-map layer on bake
              </label>
            </div>
          </div>

          {/* Bake Footer */}
          <div className="c3d-footer">
            <input
              className="field"
              style={{ height: 28, fontSize: 12 }}
              value={layerName}
              onChange={(e) => setLayerName(e.target.value)}
              placeholder="Target layer name"
              aria-label="Target layer name"
            />
            <div className="row" style={{ justifyContent: "space-between" }}>
              <label className="check" style={{ fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={resizeCanvas}
                  onChange={(e) => setResizeCanvas(e.target.checked)}
                />
                Resize canvas
              </label>
              <label className="check" style={{ fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={replacePalette}
                  onChange={(e) => setReplacePalette(e.target.checked)}
                />
                Replace palette
              </label>
            </div>

            <div className="c3d-bake-btns">
              <button className="btn sm" onClick={() => dispatchBake("static")}>
                Bake Static
              </button>
              <button className="btn sm accent" onClick={() => dispatchBake("animation")}>
                Bake Anim ({bakeFrameCount}f)
              </button>
            </div>

            {status && (
              <div className={`c3d-status${status.err ? " err" : ""}`}>{status.text}</div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

export function Convert3DModal({ open, onClose, onApplyCommands }: Convert3DModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="c3d-modal" role="dialog" aria-label="3D to 2D Pixel Art Studio">
        <Convert3DPanel onClose={onClose} onApplyCommands={onApplyCommands} />
      </div>
    </div>
  );
}
