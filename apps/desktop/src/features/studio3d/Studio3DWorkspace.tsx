import {
  encodePixels,
  encodePng,
  exportGlbFromProject3D,
  exportObjFromProject3D,
  makeLayer,
  newId,
  pickMeshSurface3D,
  renderProject3D,
  type MarkerRole3D,
  type PrimitiveKind3D,
  type ProceduralAnimPreset3D,
  type ProceduralTexturePattern3D,
  type RigArchetype3D,
  type SculptBrushKind3D,
  type ShaderMode3D,
  type StarterTemplate3D,
  type Vec3_3D,
  type Vec4_3D,
} from "@oxel/core";
import {
  Archive,
  Bone,
  Box,
  Compass,
  Download,
  Eye,
  EyeOff,
  Film,
  FolderSearch,
  Grid,
  Layers,
  MapPin,
  Palette,
  Pause,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Sparkles,
  Sun,
  Trash2,
  Undo2,
  Upload,
  Wand2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { newDocument } from "../../files";
import { download, native, pickSave, readLocalAsset, scanLocalAssets, writeFile, type LocalAssetEntry } from "../../native";
import { fitZoom, useStore } from "../../store";
import { useWorkspaceTabs } from "../../workspace-tabs";
import { useVaultStore } from "../vault/vault-store";
import { useStudio3DStore, type Studio3DSubMode } from "./studio3d-store";

const SUB_MODES: Array<{ id: Studio3DSubMode; label: string }> = [
  { id: "model", label: "Model" },
  { id: "sculpt", label: "Sculpt" },
  { id: "rig", label: "Rig & Pin" },
  { id: "material", label: "Shader & Tex" },
  { id: "animate", label: "Animate" },
  { id: "render", label: "Render & Export" },
];

const PRIMITIVES: Array<{ id: PrimitiveKind3D; label: string }> = [
  { id: "box", label: "Box" },
  { id: "sphere", label: "Sphere" },
  { id: "icosphere", label: "Icosphere" },
  { id: "cylinder", label: "Cylinder" },
  { id: "capsule", label: "Capsule" },
  { id: "cone", label: "Cone" },
  { id: "torus", label: "Torus" },
  { id: "plane", label: "Plane" },
  { id: "lathe", label: "Lathe" },
  { id: "tube", label: "Tube" },
];

const SCULPT_BRUSHES: Array<{ id: SculptBrushKind3D; label: string }> = [
  { id: "draw", label: "Draw" },
  { id: "inflate", label: "Inflate" },
  { id: "flatten", label: "Flatten" },
  { id: "smooth", label: "Smooth" },
  { id: "grab", label: "Grab" },
  { id: "pinch", label: "Pinch" },
  { id: "crease", label: "Crease" },
];

const MARKER_ROLES: MarkerRole3D[] = [
  "root-pelvis",
  "spine-chain",
  "chest",
  "neck",
  "head",
  "jaw-hinge",
  "eye-look",
  "ear-spring",
  "limb-shoulder",
  "limb-hinge",
  "limb-wrist-ankle",
  "limb-tip",
  "finger-chain",
  "tail-chain",
  "wing-chain",
  "attachment-socket",
];

const SHADERS: Array<{ id: ShaderMode3D; label: string }> = [
  { id: "pbr", label: "Standard PBR" },
  { id: "toon", label: "Toon / Cel + Outline" },
  { id: "matcap-clay", label: "Sculpt Clay Matcap" },
  { id: "ps1-retro", label: "PS1 Retro Dither" },
  { id: "fresnel-holo", label: "Fresnel Hologram" },
  { id: "unlit", label: "Unlit Flat" },
  { id: "normal-debug", label: "World Normals" },
  { id: "weight-heatmap", label: "Bone Weights" },
];

const PATTERNS: Array<{ id: ProceduralTexturePattern3D; label: string }> = [
  { id: "none", label: "Solid / Custom Tex" },
  { id: "checker", label: "Checkerboard" },
  { id: "grid-uv", label: "UV Grid" },
  { id: "noise-stone", label: "Stone Noise" },
  { id: "wood-grain", label: "Wood Grain" },
  { id: "brushed-metal", label: "Brushed Metal" },
  { id: "scales", label: "Dragon Scales" },
  { id: "neon-circuit", label: "Neon Circuit" },
];

const ANIM_PRESETS: Array<{ id: ProceduralAnimPreset3D; label: string }> = [
  { id: "idle-breathe", label: "Idle Breathe" },
  { id: "walk", label: "Walk Cycle" },
  { id: "run", label: "Run Cycle" },
  { id: "quadruped-gallop", label: "Quadruped Gallop" },
  { id: "attack-strike", label: "Attack Strike" },
  { id: "wave-emote", label: "Wave Emote" },
  { id: "tail-wing-flow", label: "Tail & Wing Flow" },
];

function vec4ToHex(v: Vec4_3D): string {
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(n * 255))).toString(16).padStart(2, "0");
  return `#${c(v[0])}${c(v[1])}${c(v[2])}`;
}

function hexToVec4(hex: string, alpha = 1): Vec4_3D {
  const clean = hex.replace(/^#/, "");
  if (clean.length < 6) return [0.78, 0.78, 0.82, alpha];
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
    alpha,
  ];
}

export function Studio3DWorkspace() {
  const st = useStudio3DStore();
  const {
    project,
    undoStack,
    redoStack,
    subMode,
    selectedMeshId,
    selectedMaterialId,
    selectedMarkerId,
    selectedBoneId,
    activeClipId,
    timeSec,
    playing,
    sculptBrush,
    sculptRadius,
    sculptStrength,
    sculptFalloff,
    sculptSymmetryX,
    markerDraftRole,
    markerDraftName,
    markerDraftNote,
    markerDraftMirrorX,
    markerDraftSegments,
    setUi,
    mutateProject,
    undo,
    redo,
    newEmptyScene,
    loadStarter,
    importModelBytes,
    fitCamera,
    addPrimitive,
    removeMesh,
    updateMesh,
    setMeshTransform,
    subdivideMesh,
    decimateMesh,
    extrudeMeshFaces,
    deformMesh,
    mergeAllVisibleMeshes,
    sculptStroke,
    unwrapUV,
    addMaterial,
    updateMaterial,
    syncActive2DSpriteToMaterial,
    pinMarker,
    removeMarker,
    clearMarkers,
    suggestMarkers,
    buildRig,
    setBonePoseEuler,
    resetPose,
    keyframeCurrentPose,
    generateClip,
    removeClip,
  } = st;

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragRef = useRef<{
    kind: "orbit" | "pan" | "sculpt";
    x: number;
    y: number;
    yaw: number;
    pitch: number;
    target: Vec3_3D;
    lastHit?: Vec3_3D;
  } | null>(null);

  const [notice, setNotice] = useState("");
  const [renderSize, setRenderSize] = useState(512);
  const [localScanOpen, setLocalScanOpen] = useState(false);
  const [localFiles, setLocalFiles] = useState<LocalAssetEntry[]>([]);
  const [shaderOverride, setShaderOverride] = useState<ShaderMode3D | "material">("material");

  const selectedMesh = project.meshes.find((m) => m.id === selectedMeshId) ?? project.meshes[0] ?? null;
  const selectedMat =
    project.materials.find((m) => m.id === (selectedMesh?.materialId ?? selectedMaterialId)) ??
    project.materials[0] ??
    null;
  const selectedBone = project.skeleton?.bones.find((b) => b.id === selectedBoneId) ?? null;
  const activeClip = project.animations.find((a) => a.id === activeClipId) ?? null;

  const totalStats = useMemo(() => {
    let verts = 0;
    let tris = 0;
    for (const m of project.meshes) {
      if (!m.visible) continue;
      verts += m.positions.length / 3;
      tris += Math.floor(m.indices.length / 3);
    }
    return { verts, tris };
  }, [project.meshes]);

  // Animation playback ticker
  useEffect(() => {
    if (!playing || !activeClip) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      const cur = useStudio3DStore.getState().timeSec;
      const next = (cur + dt) % Math.max(0.1, activeClip.durationSec);
      useStudio3DStore.setState({ timeSec: next });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, activeClip?.id, activeClip?.durationSec]);

  // Live software 3D viewport render
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const W = 420;
    const H = 360;
    const img = renderProject3D(project, W, H, {
      ...(shaderOverride !== "material" ? { shaderOverride } : {}),
      clip: activeClip,
      timeSec,
      showOverlays: true,
      showRulers: true,
    });
    if (c.width !== W || c.height !== H) {
      c.width = W;
      c.height = H;
    }
    c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(img.data), W, H), 0, 0);
  }, [project, shaderOverride, activeClip, timeSec]);

  const handleImportFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const arr = Array.from(files);
    const modelFile = arr.find((f) => /\.(glb|gltf|obj)$/i.test(f.name)) ?? arr[0]!;
    const mtlFile = arr.find((f) => /\.mtl$/i.test(f.name));
    try {
      const bytes = new Uint8Array(await modelFile.arrayBuffer());
      const mtlText = mtlFile ? await mtlFile.text() : undefined;
      importModelBytes(bytes, modelFile.name, mtlText);
      setNotice(`Imported "${modelFile.name}" into 3D Studio.`);
    } catch (e) {
      setNotice(`Import error: ${String(e)}`);
    }
  };

  const openLocalScan = async () => {
    const entries = await scanLocalAssets("3d");
    setLocalFiles(entries);
    setLocalScanOpen(true);
  };

  const loadScannedAsset = async (entry: LocalAssetEntry) => {
    if (!/^(glb|gltf|obj)$/i.test(entry.ext)) {
      setNotice(`"${entry.name}" is .${entry.ext} — export to .glb/.obj in Blender first or drag .glb/.obj here.`);
      return;
    }
    try {
      const bytes = await readLocalAsset(entry.path);
      importModelBytes(bytes, entry.name);
      setLocalScanOpen(false);
      setNotice(`Loaded "${entry.name}" from ${entry.folder}.`);
    } catch (e) {
      setNotice(`Could not load ${entry.name}: ${String(e)}`);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    const aspect = rect.width / Math.max(1, rect.height);

    const forceOrbit = e.button === 2 || e.altKey;
    const forcePan = e.button === 1 || e.shiftKey;

    if (!forceOrbit && !forcePan && e.button === 0 && subMode === "rig") {
      const hit = pickMeshSurface3D(project, nx, ny, aspect, activeClip, timeSec);
      if (hit) {
        const pinned = pinMarker({
          name: markerDraftName.trim() || `joint_${project.markers.length + 1}`,
          role: markerDraftRole,
          functionNote: markerDraftNote.trim() || `${markerDraftRole} landmark`,
          position: hit.point,
          mirrorX: markerDraftMirrorX,
          chainSegments: markerDraftSegments,
        });
        setNotice(`Pinned "${pinned.name}" (${pinned.role}) at [${pinned.position.map((v) => v.toFixed(2)).join(", ")}]`);
        return;
      }
    }

    if (!forceOrbit && !forcePan && e.button === 0 && subMode === "sculpt") {
      e.currentTarget.setPointerCapture(e.pointerId);
      const hit = pickMeshSurface3D(project, nx, ny, aspect, activeClip, timeSec);
      if (hit) {
        setUi({ selectedMeshId: hit.meshId });
        if (sculptBrush !== "grab") {
          sculptStroke(hit.meshId, {
            brush: sculptBrush,
            center: hit.point,
            normal: hit.normal,
            radius: sculptRadius,
            strength: sculptStrength,
            falloff: sculptFalloff,
            symmetryX: sculptSymmetryX,
          });
        }
        dragRef.current = {
          kind: "sculpt",
          x: e.clientX,
          y: e.clientY,
          yaw: project.camera.yawDeg,
          pitch: project.camera.pitchDeg,
          target: [...project.camera.target],
          lastHit: hit.point,
        };
        return;
      }
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      kind: forcePan ? "pan" : "orbit",
      x: e.clientX,
      y: e.clientY,
      yaw: project.camera.yawDeg,
      pitch: project.camera.pitchDeg,
      target: [...project.camera.target],
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (!d) return;
    if (d.kind === "sculpt") {
      const rect = e.currentTarget.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / rect.width;
      const ny = (e.clientY - rect.top) / rect.height;
      const hit = pickMeshSurface3D(project, nx, ny, rect.width / Math.max(1, rect.height), activeClip, timeSec);
      if (hit) {
        sculptStroke(
          hit.meshId,
          {
            brush: sculptBrush,
            center: d.lastHit && sculptBrush === "grab" ? d.lastHit : hit.point,
            normal: hit.normal,
            ...(sculptBrush === "grab" && d.lastHit
              ? {
                  grabDelta: [
                    hit.point[0] - d.lastHit[0],
                    hit.point[1] - d.lastHit[1],
                    hit.point[2] - d.lastHit[2],
                  ],
                }
              : {}),
            radius: sculptRadius,
            strength: sculptStrength,
            falloff: sculptFalloff,
            symmetryX: sculptSymmetryX,
          },
          false,
        );
        d.lastHit = hit.point;
      }
      return;
    }

    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (d.kind === "orbit") {
      mutateProject((p) => {
        p.camera.yawDeg = d.yaw - dx * 0.45;
        p.camera.pitchDeg = Math.max(-85, Math.min(85, d.pitch + dy * 0.45));
        return p;
      }, false);
    } else {
      const scale = project.camera.distance * 0.0025;
      mutateProject((p) => {
        p.camera.target = [d.target[0] - dx * scale, d.target[1] + dy * scale, d.target[2]];
        return p;
      }, false);
    }
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const factor = e.deltaY > 0 ? 1.1 : 0.9;
    mutateProject((p) => {
      p.camera.distance = Math.max(0.4, Math.min(25, p.camera.distance * factor));
      p.camera.orthoScale = Math.max(0.2, Math.min(12, p.camera.orthoScale * factor));
      return p;
    }, false);
  };

  const handleExportGlb = async () => {
    const bytes = exportGlbFromProject3D(project);
    const fname = `${project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "model"}.glb`;
    if (native) {
      const p = await pickSave(fname, [{ name: "glTF Binary (.glb)", extensions: ["glb"] }]);
      if (!p) return;
      await writeFile(p, bytes);
      setNotice(`Exported rigged .glb to ${p}`);
    } else {
      download(fname, bytes, "model/gltf-binary");
      setNotice(`Downloaded ${fname}`);
    }
  };

  const handleExportObj = async () => {
    const { obj } = exportObjFromProject3D(project);
    const fname = `${project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "model"}.obj`;
    if (native) {
      const p = await pickSave(fname, [{ name: "Wavefront OBJ (.obj)", extensions: ["obj"] }]);
      if (!p) return;
      await writeFile(p, obj);
      setNotice(`Exported ${p}`);
    } else {
      download(fname, obj, "text/plain");
      setNotice(`Downloaded ${fname}`);
    }
  };

  const handleRenderPng = async () => {
    const img = renderProject3D(project, renderSize, renderSize, {
      ...(shaderOverride !== "material" ? { shaderOverride } : {}),
      clip: activeClip,
      timeSec,
      transparentBackground: true,
      showOverlays: false,
    });
    const png = encodePng(img);
    const fname = `${project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "render"}-${renderSize}px.png`;
    if (native) {
      const p = await pickSave(fname, [{ name: "PNG Render", extensions: ["png"] }]);
      if (!p) return;
      await writeFile(p, png);
      setNotice(`Rendered ${renderSize}×${renderSize} PNG to ${p}`);
    } else {
      download(fname, png, "image/png");
      setNotice(`Downloaded ${fname}`);
    }
  };

  const handleSaveVault = async () => {
    const glb = exportGlbFromProject3D(project);
    const fname = `${project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "model"}.glb`;
    const meta = await useVaultStore.getState().ingestBytes(fname, glb, ["studio3d", "rigged"]);
    setNotice(`Saved "${meta.name}" to Raw Asset Vault (${meta.summary}).`);
  };

  const handleBakeTo2D = () => {
    const W = 64;
    const H = 64;
    const frameCount = activeClip ? 8 : 8;
    const ses = newDocument();
    const firstFid = newId("frm");
    ses.dispatch({ t: "sprite.create", width: W, height: H, colorMode: "rgba", palette: [0, 0xffffffff], frameId: firstFid });
    const layer = makeLayer(`3D ${project.name}`, "base");
    ses.dispatch({ t: "layer.add", layer, index: 0 });
    const fids = [firstFid];
    for (let i = 1; i < frameCount; i++) {
      const fid = newId("frm");
      fids.push(fid);
      ses.dispatch({ t: "frame.add", frame: { id: fid, durationMs: 100 }, index: i });
    }
    for (let i = 0; i < frameCount; i++) {
      const u = i / frameCount;
      const cam = activeClip ? project.camera : { ...project.camera, yawDeg: project.camera.yawDeg + u * 360 };
      const img = renderProject3D(project, W, H, {
        cameraOverride: cam,
        clip: activeClip,
        timeSec: activeClip ? u * activeClip.durationSec : 0,
        transparentBackground: true,
        showOverlays: false,
      });
      const packed = new Uint32Array(W * H);
      for (let p = 0; p < W * H; p++) {
        const a = img.data[p * 4 + 3]!;
        packed[p] = a === 0 ? 0 : (((img.data[p * 4]! << 24) | (img.data[p * 4 + 1]! << 16) | (img.data[p * 4 + 2]! << 8) | a) >>> 0);
      }
      ses.dispatch({ t: "cel.patch", layerId: layer.id, frameId: fids[i]!, region: { x: 0, y: 0, w: W, h: H }, data: encodePixels(packed) });
    }
    if (frameCount > 1) {
      ses.dispatch({
        t: "tag.set",
        tag: { id: newId("tag"), name: activeClip ? activeClip.name : "turntable", from: 0, to: frameCount - 1, direction: "forward" },
      });
    }
    useStore.getState().set({ zoom: fitZoom(W, H), status: `Baked 3D "${project.name}" into 2D Sprite (${frameCount}f)` });
    useWorkspaceTabs.getState().openTab("pixel");
  };

  const bonePose: Vec3_3D = selectedBone ? (project.poseEulerDeg[selectedBone.id] ?? [0, 0, 0]) : [0, 0, 0];

  return (
    <div style={{ display: "grid", gridTemplateColumns: "252px minmax(0, 1fr) 316px", height: "100%", minHeight: 0, background: "var(--bg)" }}>
      {/* LEFT: Templates, Local PC Assets & Scene Outliner */}
      <aside style={{ borderRight: "1px solid var(--line)", display: "flex", flexDirection: "column", minHeight: 0, background: "var(--bg-deep)" }}>
        <div style={{ padding: 10, borderBottom: "1px solid var(--line)", display: "flex", flexDirection: "column", gap: 6 }}>
          <div className="row" style={{ justifyContent: "space-between" }}>
            <span style={{ fontWeight: 600, fontSize: 12, display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Box size={14} strokeWidth={1.5} /> 3D Studio
            </span>
            <span className="mono muted" style={{ fontSize: 10 }}>{totalStats.verts}v · {totalStats.tris}t</span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
            <button className="btn xs" onClick={() => fileInputRef.current?.click()} title="Import .glb, .gltf, .obj + .mtl">
              <Upload size={12} /> Import 3D
            </button>
            <button className="btn xs" onClick={() => void openLocalScan()} title="Scan Downloads / Desktop / Documents">
              <FolderSearch size={12} /> Scan PC
            </button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".glb,.gltf,.obj,.mtl"
            multiple
            style={{ display: "none" }}
            onChange={(e) => void handleImportFiles(e.target.files)}
          />
          <select
            className="field sm"
            value=""
            aria-label="Load 3D Starter Template"
            onChange={(e) => {
              const v = e.target.value;
              if (v === "empty") newEmptyScene("New 3D Model");
              else if (v) loadStarter(v as StarterTemplate3D);
            }}
          >
            <option value="">Load Starter Template…</option>
            <option value="humanoid-hero">Vanguard Hero (Rigged Biped)</option>
            <option value="dragon-wyrm">Ember Wyrm (Rigged Dragon)</option>
            <option value="cyber-blade">Cyber Blade (Weapon)</option>
            <option value="sculpt-sphere">Sculpt Clay Sphere</option>
            <option value="empty">Blank Box Scene</option>
          </select>
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: 10, display: "flex", flexDirection: "column", gap: 12 }}>
          {/* Meshes Outliner */}
          <div>
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
              <span className="mono muted" style={{ fontSize: 10 }}>MESHES ({project.meshes.length})</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              {project.meshes.map((m) => (
                <div
                  key={m.id}
                  onClick={() => setUi({ selectedMeshId: m.id })}
                  className="row"
                  style={{
                    padding: "4px 6px",
                    borderRadius: 6,
                    cursor: "pointer",
                    background: m.id === selectedMesh?.id ? "var(--raised)" : "transparent",
                    border: `1px solid ${m.id === selectedMesh?.id ? "var(--line-strong)" : "transparent"}`,
                    gap: 4,
                  }}
                >
                  <button
                    className="icon-btn"
                    style={{ width: 20, height: 20 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      updateMesh(m.id, { visible: !m.visible });
                    }}
                  >
                    {m.visible ? <Eye size={12} /> : <EyeOff size={12} />}
                  </button>
                  <span style={{ flex: 1, fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.name}</span>
                  <span className="mono muted" style={{ fontSize: 10 }}>{Math.floor(m.indices.length / 3)}t</span>
                  <button
                    className="icon-btn"
                    style={{ width: 20, height: 20 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      removeMesh(m.id);
                    }}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Semantic Markers */}
          <div>
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
              <span className="mono muted" style={{ fontSize: 10 }}>MARKERS ({project.markers.length})</span>
              {project.markers.length > 0 && (
                <button className="btn xs ghost" onClick={clearMarkers}>Clear</button>
              )}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              {project.markers.map((mk) => (
                <div
                  key={mk.id}
                  onClick={() => setUi({ selectedMarkerId: mk.id, subMode: "rig" })}
                  className="row"
                  style={{
                    padding: "4px 6px",
                    borderRadius: 6,
                    cursor: "pointer",
                    background: mk.id === selectedMarkerId ? "var(--raised)" : "transparent",
                    gap: 6,
                    fontSize: 11,
                  }}
                >
                  <MapPin size={11} style={{ color: /\.L$/i.test(mk.name) ? "var(--pos)" : "var(--accent)", flexShrink: 0 }} />
                  <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{mk.name}</span>
                  <span className="mono muted" style={{ fontSize: 10 }}>{mk.chainSegments && mk.chainSegments > 1 ? `×${mk.chainSegments}` : mk.role.split("-")[0]}</span>
                  <button
                    className="icon-btn"
                    style={{ width: 18, height: 18 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      removeMarker(mk.id);
                    }}
                  >
                    <Trash2 size={10} />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Skeleton Bones */}
          {project.skeleton && (
            <div>
              <div className="row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
                <span className="mono muted" style={{ fontSize: 10 }}>SKELETON ({project.skeleton.bones.length} BONES)</span>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                {project.skeleton.bones.map((b) => (
                  <div
                    key={b.id}
                    onClick={() => setUi({ selectedBoneId: b.id, subMode: "rig" })}
                    className="row"
                    style={{
                      padding: "3px 6px",
                      borderRadius: 5,
                      cursor: "pointer",
                      background: b.id === selectedBoneId ? "var(--accent-soft)" : "transparent",
                      color: b.id === selectedBoneId ? "var(--accent)" : "var(--text-2)",
                      fontSize: 11,
                      gap: 5,
                    }}
                  >
                    <Bone size={11} />
                    <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{b.name}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* CENTER: Mode Tabs + Interactive 3D Viewport */}
      <div style={{ display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0, background: "var(--canvas-bg)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 4, padding: "6px 10px", borderBottom: "1px solid var(--line)", background: "var(--bg)", overflowX: "auto", scrollbarWidth: "none" }}>
          <div className="seg" style={{ flexShrink: 0 }}>
            {SUB_MODES.map((m) => (
              <button
                key={m.id}
                style={{ whiteSpace: "nowrap", padding: "0 8px" }}
                className={subMode === m.id ? "on" : ""}
                onClick={() => setUi({ subMode: m.id })}
              >
                {m.label}
              </button>
            ))}
          </div>
          <span className="grow" />
          <select
            className="field sm"
            style={{ width: 120, flexShrink: 0 }}
            aria-label="Viewport Shader Override"
            value={shaderOverride}
            onChange={(e) => setShaderOverride(e.target.value as ShaderMode3D | "material")}
          >
            <option value="material">Material Shader</option>
            {SHADERS.map((s) => (
              <option key={s.id} value={s.id}>{s.label}</option>
            ))}
          </select>
          <button className="icon-btn" style={{ flexShrink: 0 }} title="Undo 3D" disabled={undoStack.length === 0} onClick={undo}>
            <Undo2 size={14} />
          </button>
          <button className="icon-btn" style={{ flexShrink: 0 }} title="Redo 3D" disabled={redoStack.length === 0} onClick={redo}>
            <Redo2 size={14} />
          </button>
          <button className="btn xs" style={{ flexShrink: 0 }} onClick={fitCamera} title="Fit Camera to Model">
            <Compass size={12} /> Fit
          </button>
        </div>

        {/* Viewport Canvas */}
        <div style={{ flex: 1, minHeight: 0, position: "relative", display: "grid", placeItems: "center", padding: 12 }}>
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onWheel={handleWheel}
            onContextMenu={(e) => e.preventDefault()}
            style={{
              width: "100%",
              height: "100%",
              maxWidth: 760,
              maxHeight: 640,
              objectFit: "contain",
              borderRadius: 10,
              border: "1px solid var(--line)",
              cursor: subMode === "sculpt" || subMode === "rig" ? "crosshair" : "grab",
            }}
          />
          <div
            className="mono"
            style={{
              position: "absolute",
              left: 20,
              bottom: 18,
              padding: "4px 8px",
              borderRadius: 6,
              background: "rgba(15,15,16,0.78)",
              border: "1px solid var(--line)",
              fontSize: 11,
              color: "var(--text-2)",
              pointerEvents: "none",
            }}
          >
            {subMode === "sculpt"
              ? `Click/drag mesh to Sculpt (${sculptBrush}) · Alt/Right-drag to Orbit`
              : subMode === "rig"
                ? `Click mesh to Pin "${markerDraftName}" (${markerDraftRole}) · Alt/Right-drag to Orbit`
                : "Drag to Orbit · Shift-drag to Pan · Wheel to Zoom"}
          </div>
          {notice && (
            <div className="toast" style={{ top: 14, bottom: "auto" }}>
              {notice}
            </div>
          )}
        </div>

        {/* Quick Viewport Toggles Footer */}
        <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "6px 12px", borderTop: "1px solid var(--line)", background: "var(--bg)", fontSize: 12 }}>
          <label className="check">
            <input
              type="checkbox"
              checked={project.environment.showFloorGrid}
              onChange={(e) => mutateProject((p) => { p.environment.showFloorGrid = e.target.checked; return p; }, false)}
            />
            Floor Grid
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={project.environment.showMarkers}
              onChange={(e) => mutateProject((p) => { p.environment.showMarkers = e.target.checked; return p; }, false)}
            />
            Markers
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={project.environment.showBones}
              onChange={(e) => mutateProject((p) => { p.environment.showBones = e.target.checked; return p; }, false)}
            />
            Bones
          </label>
          <button
            className="btn xs"
            onClick={() =>
              mutateProject((p) => {
                p.camera.projection = p.camera.projection === "perspective" ? "orthographic" : "perspective";
                return p;
              }, false)
            }
          >
            {project.camera.projection === "perspective" ? "Perspective" : "Orthographic"}
          </button>
          <span className="grow" />
          <span className="mono muted" style={{ fontSize: 11 }}>
            Yaw {Math.round(project.camera.yawDeg)}° · Pitch {Math.round(project.camera.pitchDeg)}°
          </span>
        </div>
      </div>

      {/* RIGHT: Clean Context-Sensitive Inspector (No Clutter!) */}
      <aside style={{ borderLeft: "1px solid var(--line)", overflowY: "auto", padding: 12, display: "flex", flexDirection: "column", gap: 12, background: "var(--bg)" }}>
        {subMode === "model" && (
          <>
            <h4 style={{ margin: 0, fontSize: 13 }}>Add Geometry (Primitive / Curve)</h4>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5 }}>
              {PRIMITIVES.map((pr) => (
                <button key={pr.id} className="btn sm" onClick={() => addPrimitive(pr.id)}>
                  <Plus size={12} /> {pr.label}
                </button>
              ))}
            </div>

            {selectedMesh && (
              <>
                <h4 style={{ margin: "6px 0 0", fontSize: 13 }}>Mesh Quality &amp; Deform ({selectedMesh.name})</h4>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                  <button className="btn sm primary" onClick={() => subdivideMesh(selectedMesh.id, 1)}>
                    Subdivide (High-Poly)
                  </button>
                  <button className="btn sm" onClick={() => decimateMesh(selectedMesh.id, 0.08)}>
                    Low-Poly Decimate
                  </button>
                  <button className="btn sm" onClick={() => extrudeMeshFaces(selectedMesh.id, [0, 1], 0.16, 0.82)}>
                    Extrude Faces
                  </button>
                  <button className="btn sm" onClick={() => deformMesh(selectedMesh.id, { kind: "mirror-x" })}>
                    Mirror X
                  </button>
                  <button className="btn sm" onClick={() => deformMesh(selectedMesh.id, { kind: "taper", axis: "y", amount: -0.45 })}>
                    Taper Top
                  </button>
                  <button className="btn sm" onClick={() => deformMesh(selectedMesh.id, { kind: "twist", axis: "y", totalDeg: 45 })}>
                    Twist 45°
                  </button>
                  <button className="btn sm" onClick={() => unwrapUV(selectedMesh.id, "box")}>
                    UV Box Unwrap
                  </button>
                  <button className="btn sm" onClick={() => mergeAllVisibleMeshes(project.name)}>
                    Merge Visible
                  </button>
                </div>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={selectedMesh.flatShading}
                    onChange={(e) => updateMesh(selectedMesh.id, { flatShading: e.target.checked })}
                  />
                  Faceted Low-Poly Flat Shading
                </label>

                <div style={{ borderTop: "1px solid var(--line)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
                  <span className="muted">Position (X / Y / Z)</span>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 4 }}>
                    {[0, 1, 2].map((ax) => (
                      <input
                        key={ax}
                        className="field sm num"
                        type="number"
                        step={0.1}
                        value={Number(selectedMesh.transform.translation[ax]!.toFixed(2))}
                        onChange={(e) => {
                          const next: Vec3_3D = [...selectedMesh.transform.translation];
                          next[ax] = Number(e.target.value) || 0;
                          setMeshTransform(selectedMesh.id, next);
                        }}
                      />
                    ))}
                  </div>
                </div>
              </>
            )}
          </>
        )}

        {subMode === "sculpt" && (
          <>
            <h4 style={{ margin: 0, fontSize: 13 }}>3D Organic Sculpt Brushes</h4>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5 }}>
              {SCULPT_BRUSHES.map((b) => (
                <button
                  key={b.id}
                  className={`btn sm ${sculptBrush === b.id ? "primary" : ""}`}
                  onClick={() => setUi({ sculptBrush: b.id })}
                >
                  {b.label}
                </button>
              ))}
            </div>
            <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
              <span>Radius ({sculptRadius.toFixed(2)})</span>
              <input type="range" min={0.04} max={1.0} step={0.02} value={sculptRadius} onChange={(e) => setUi({ sculptRadius: Number(e.target.value) })} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
              <span>Strength ({sculptStrength.toFixed(2)})</span>
              <input type="range" min={-1.0} max={1.0} step={0.05} value={sculptStrength} onChange={(e) => setUi({ sculptStrength: Number(e.target.value) })} />
            </label>
            <label className="row" style={{ justifyContent: "space-between", fontSize: 12 }}>
              <span>Falloff</span>
              <select className="field sm" style={{ width: 130 }} value={sculptFalloff} onChange={(e) => setUi({ sculptFalloff: e.target.value as "smooth" | "sharp" | "constant" })}>
                <option value="smooth">Smooth</option>
                <option value="sharp">Sharp Crease</option>
                <option value="constant">Constant</option>
              </select>
            </label>
            <label className="check">
              <input type="checkbox" checked={sculptSymmetryX} onChange={(e) => setUi({ sculptSymmetryX: e.target.checked })} />
              Mirror Symmetry X
            </label>
          </>
        )}

        {subMode === "rig" && (
          <>
            <h4 style={{ margin: 0, fontSize: 13 }}>Semantic Pinning &amp; Delicate Auto-Rig</h4>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
              <span className="muted">1. Quick Auto-Suggest Markers by Archetype</span>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
                {(["biped", "quadruped", "dragon-serpent", "arachnid", "weapon-prop"] as RigArchetype3D[]).map((arch) => (
                  <button
                    key={arch}
                    className="btn xs"
                    onClick={() => {
                      const list = suggestMarkers(arch);
                      setNotice(`Placed ${list.length} semantic markers for "${arch}".`);
                    }}
                  >
                    <Sparkles size={11} /> {arch}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ borderTop: "1px solid var(--line)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
              <span className="muted">2. Click Mesh to Pin Next Marker</span>
              <input
                className="field sm"
                placeholder="Marker name (e.g. fingers.L, jaw)"
                value={markerDraftName}
                onChange={(e) => setUi({ markerDraftName: e.target.value })}
              />
              <select
                className="field sm"
                value={markerDraftRole}
                onChange={(e) => setUi({ markerDraftRole: e.target.value as MarkerRole3D })}
              >
                {MARKER_ROLES.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
              <input
                className="field sm"
                placeholder="Function note for AI & auto-rig..."
                value={markerDraftNote}
                onChange={(e) => setUi({ markerDraftNote: e.target.value })}
              />
              <div className="row" style={{ justifyContent: "space-between" }}>
                <label className="check">
                  <input type="checkbox" checked={markerDraftMirrorX} onChange={(e) => setUi({ markerDraftMirrorX: e.target.checked })} />
                  Mirror .L/.R
                </label>
                <label className="row" style={{ gap: 4 }}>
                  <span className="muted">Segments</span>
                  <input
                    className="field sm num"
                    style={{ width: 48 }}
                    type="number"
                    min={1}
                    max={12}
                    value={markerDraftSegments}
                    onChange={(e) => setUi({ markerDraftSegments: Math.max(1, Math.min(12, Number(e.target.value) || 1)) })}
                  />
                </label>
              </div>
              <button
                className="btn sm primary"
                onClick={() => {
                  const summary = buildRig(3);
                  setNotice(summary);
                }}
              >
                <Wand2 size={13} /> Build Delicate Rig &amp; Skin
              </button>
            </div>

            {selectedBone && (
              <div style={{ borderTop: "1px solid var(--line)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <strong>Pose: {selectedBone.name}</strong>
                  <button className="btn xs ghost" onClick={resetPose}>
                    <RotateCcw size={11} /> Reset
                  </button>
                </div>
                {["Rot X", "Rot Y", "Rot Z"].map((lbl, idx) => (
                  <label key={lbl} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <span className="muted">{lbl} ({Math.round(bonePose[idx]!)}°)</span>
                    <input
                      type="range"
                      min={-135}
                      max={135}
                      step={1}
                      value={bonePose[idx]!}
                      onChange={(e) => {
                        const next: Vec3_3D = [...bonePose];
                        next[idx] = Number(e.target.value);
                        setBonePoseEuler(selectedBone.id, next);
                      }}
                    />
                  </label>
                ))}
              </div>
            )}
          </>
        )}

        {subMode === "material" && (
          <>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <h4 style={{ margin: 0, fontSize: 13 }}>Game-Engine Shaders &amp; Textures</h4>
              <button className="btn xs" onClick={() => addMaterial()}>
                <Plus size={12} /> Mat
              </button>
            </div>
            {selectedMat && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 12 }}>
                <select
                  className="field sm"
                  value={selectedMat.id}
                  onChange={(e) => {
                    setUi({ selectedMaterialId: e.target.value });
                    if (selectedMesh) updateMesh(selectedMesh.id, { materialId: e.target.value });
                  }}
                >
                  {project.materials.map((m) => (
                    <option key={m.id} value={m.id}>{m.name}</option>
                  ))}
                </select>
                <label className="row" style={{ justifyContent: "space-between" }}>
                  <span>Shader</span>
                  <select
                    className="field sm"
                    style={{ width: 156 }}
                    value={selectedMat.shader}
                    onChange={(e) => updateMaterial(selectedMat.id, { shader: e.target.value as ShaderMode3D })}
                  >
                    {SHADERS.map((s) => (
                      <option key={s.id} value={s.id}>{s.label}</option>
                    ))}
                  </select>
                </label>
                <label className="row" style={{ justifyContent: "space-between" }}>
                  <span>Base Color</span>
                  <input
                    type="color"
                    value={vec4ToHex(selectedMat.baseColor)}
                    onChange={(e) => updateMaterial(selectedMat.id, { baseColor: hexToVec4(e.target.value, selectedMat.baseColor[3]) })}
                  />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <span>Metallic ({Math.round(selectedMat.metallic * 100)}%)</span>
                  <input type="range" min={0} max={1} step={0.02} value={selectedMat.metallic} onChange={(e) => updateMaterial(selectedMat.id, { metallic: Number(e.target.value) })} />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <span>Roughness ({Math.round(selectedMat.roughness * 100)}%)</span>
                  <input type="range" min={0.05} max={1} step={0.02} value={selectedMat.roughness} onChange={(e) => updateMaterial(selectedMat.id, { roughness: Number(e.target.value) })} />
                </label>
                <label className="row" style={{ justifyContent: "space-between" }}>
                  <span>Texture Pattern</span>
                  <select
                    className="field sm"
                    style={{ width: 156 }}
                    value={selectedMat.proceduralPattern}
                    onChange={(e) => updateMaterial(selectedMat.id, { proceduralPattern: e.target.value as ProceduralTexturePattern3D })}
                  >
                    {PATTERNS.map((p) => (
                      <option key={p.id} value={p.id}>{p.label}</option>
                    ))}
                  </select>
                </label>
                <button
                  className="btn sm"
                  onClick={() => {
                    const ok = syncActive2DSpriteToMaterial(selectedMat.id);
                    setNotice(ok ? "Applied active 2D Oxel Sprite as 3D texture!" : "Open a 2D sprite first to bind it as texture.");
                  }}
                >
                  <Palette size={13} /> Use Active 2D Sprite Texture
                </button>
                <div className="row" style={{ gap: 12 }}>
                  <label className="check">
                    <input type="checkbox" checked={selectedMat.triplanar} onChange={(e) => updateMaterial(selectedMat.id, { triplanar: e.target.checked })} />
                    Triplanar
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={selectedMat.wireframeOverlay} onChange={(e) => updateMaterial(selectedMat.id, { wireframeOverlay: e.target.checked })} />
                    Wireframe
                  </label>
                </div>
              </div>
            )}
          </>
        )}

        {subMode === "animate" && (
          <>
            <h4 style={{ margin: 0, fontSize: 13 }}>3D Skeletal Animation</h4>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5 }}>
              {ANIM_PRESETS.map((ap) => (
                <button key={ap.id} className="btn xs" onClick={() => generateClip(ap.id)}>
                  <Film size={11} /> {ap.label}
                </button>
              ))}
            </div>
            <div style={{ borderTop: "1px solid var(--line)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 8, fontSize: 12 }}>
              <div className="row" style={{ gap: 6 }}>
                <button className="btn sm primary" disabled={!activeClip} onClick={() => setUi({ playing: !playing })}>
                  {playing ? <Pause size={13} /> : <Play size={13} />} {playing ? "Pause" : "Play"}
                </button>
                <button className="btn sm" onClick={() => keyframeCurrentPose()}>
                  Keyframe Pose
                </button>
              </div>
              {activeClip && (
                <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <span>Scrub ({timeSec.toFixed(2)}s / {activeClip.durationSec.toFixed(2)}s)</span>
                  <input
                    type="range"
                    min={0}
                    max={activeClip.durationSec}
                    step={0.01}
                    value={timeSec}
                    onChange={(e) => setUi({ playing: false, timeSec: Number(e.target.value) })}
                  />
                </label>
              )}
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {project.animations.map((clip) => (
                  <div
                    key={clip.id}
                    onClick={() => setUi({ activeClipId: clip.id, timeSec: 0, playing: true })}
                    className="row"
                    style={{
                      padding: "5px 8px",
                      borderRadius: 6,
                      cursor: "pointer",
                      border: `1px solid ${clip.id === activeClip?.id ? "var(--accent)" : "var(--line)"}`,
                      background: clip.id === activeClip?.id ? "var(--accent-soft)" : "var(--card)",
                      justifyContent: "space-between",
                    }}
                  >
                    <span>{clip.name}</span>
                    <button
                      className="icon-btn"
                      style={{ width: 20, height: 20 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        removeClip(clip.id);
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}

        {subMode === "render" && (
          <>
            <h4 style={{ margin: 0, fontSize: 13 }}>Studio Lighting, Render &amp; Export</h4>
            <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 12 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <span>Key Light Azimuth ({Math.round(project.environment.keyLightAzimuthDeg)}°)</span>
                <input
                  type="range"
                  min={-180}
                  max={180}
                  value={project.environment.keyLightAzimuthDeg}
                  onChange={(e) => mutateProject((p) => { p.environment.keyLightAzimuthDeg = Number(e.target.value); return p; }, false)}
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <span>Key Light Elevation ({Math.round(project.environment.keyLightElevationDeg)}°)</span>
                <input
                  type="range"
                  min={-45}
                  max={85}
                  value={project.environment.keyLightElevationDeg}
                  onChange={(e) => mutateProject((p) => { p.environment.keyLightElevationDeg = Number(e.target.value); return p; }, false)}
                />
              </label>
              <label className="row" style={{ justifyContent: "space-between" }}>
                <span>Render Size</span>
                <select className="field sm" style={{ width: 120 }} value={renderSize} onChange={(e) => setRenderSize(Number(e.target.value))}>
                  <option value={256}>256×256</option>
                  <option value={512}>512×512</option>
                  <option value={1024}>1024×1024</option>
                </select>
              </label>
              <button className="btn sm primary" onClick={() => void handleRenderPng()}>
                <Sun size={13} /> Render PNG ({renderSize}px)
              </button>
              <button className="btn sm" onClick={() => void handleExportGlb()}>
                <Download size={13} /> Export .GLB (Rig + Anim)
              </button>
              <button className="btn sm" onClick={() => void handleExportObj()}>
                <Download size={13} /> Export .OBJ + .MTL
              </button>
              <button className="btn sm" onClick={() => void handleSaveVault()}>
                <Archive size={13} /> Save .GLB to Raw Vault
              </button>
              <button className="btn sm accent" onClick={handleBakeTo2D}>
                <Layers size={13} /> Bake to 2D Sprite (8f)
              </button>
            </div>
          </>
        )}
      </aside>

      {/* Local PC 3D Scanner Modal */}
      {localScanOpen && (
        <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && setLocalScanOpen(false)}>
          <div className="modal" style={{ width: "min(680px, calc(100vw - 32px))" }}>
            <header>
              <FolderSearch size={15} />
              <h2>Local PC 3D Assets (Downloads / Desktop / Documents)</h2>
              <span className="grow" />
              <button className="btn xs" onClick={() => setLocalScanOpen(false)}>Close</button>
            </header>
            <section style={{ maxHeight: 400, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
              {localFiles.length === 0 ? (
                <p className="muted">
                  {native
                    ? "No .glb/.gltf/.obj/.fbx/.blend files found in Downloads, Desktop, or Documents."
                    : "Local PC folder scan runs in the native desktop app (`pnpm app`). You can drag-and-drop or click Import 3D in browser mode."}
                </p>
              ) : (
                localFiles.map((f) => (
                  <div key={f.path} className="row" style={{ justifyContent: "space-between", padding: "6px 8px", borderRadius: 6, border: "1px solid var(--line)" }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 12, fontWeight: 500 }}>{f.name}</div>
                      <div className="mono muted" style={{ fontSize: 10, overflow: "hidden", textOverflow: "ellipsis" }}>{f.path}</div>
                    </div>
                    <button className="btn xs primary" onClick={() => void loadScannedAsset(f)}>
                      {/^(glb|gltf|obj)$/i.test(f.ext) ? "Load 3D" : `.${f.ext}`}
                    </button>
                  </div>
                ))
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
