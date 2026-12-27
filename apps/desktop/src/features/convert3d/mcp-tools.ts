import type { McpExtraTool } from "@oxel/agent-runner";
import type { ToolResult } from "@oxel/agent-tools";
import { encodePng, fromBase64, type Command, type Document, type Image } from "@oxel/core";
import { buildAnimationBakeCommands, buildStaticBakeCommands, defaultBakeConfig } from "./baker";
import { countSceneTriangles, loadModelFromBytes, loadModelFromText } from "./loader";
import { clamp } from "./math";
import { BUILTIN_PRESETS, isBuiltinPresetId, loadBuiltinPreset } from "./primitives";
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
  CameraConfig,
  CameraPreset,
  DitherMode,
  LightConfig,
  OutlineMode,
  PaletteMode,
  ProjectionMode,
  Scene3D,
  StyleConfig,
} from "./types";

export interface Convert3dMcpContext {
  getDocument(): Promise<Document>;
  applyCommands(cmds: Command[], label: string): Promise<void>;
  readDiskFile?(path: string): Promise<Uint8Array>;
}

const okText = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const errText = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

function nearestScaleImage(src: Image, scale: number): Image {
  if (scale <= 1) return src;
  const w = src.width * scale;
  const h = src.height * scale;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = Math.floor(y / scale);
    for (let x = 0; x < w; x++) {
      const sx = Math.floor(x / scale);
      const so = (sy * src.width + sx) * 4;
      const doff = (y * w + x) * 4;
      data[doff] = src.data[so]!;
      data[doff + 1] = src.data[so + 1]!;
      data[doff + 2] = src.data[so + 2]!;
      data[doff + 3] = src.data[so + 3]!;
    }
  }
  return { width: w, height: h, data };
}

function summarizeScene(scene: Scene3D): string {
  const tris = countSceneTriangles(scene);
  const anims =
    scene.animations.length > 0
      ? scene.animations.map((a) => `${a.name} (${a.duration.toFixed(2)}s)`).join(", ")
      : "none (use turntable for multi-angle sprites)";
  const sizeX = (scene.bounds.max[0] - scene.bounds.min[0]).toFixed(2);
  const sizeY = (scene.bounds.max[1] - scene.bounds.min[1]).toFixed(2);
  const sizeZ = (scene.bounds.max[2] - scene.bounds.min[2]).toFixed(2);
  return [
    `Loaded 3D model "${scene.name}" (${scene.source})`,
    `Geometry: ${scene.meshes.length} meshes, ${tris} triangles, ${scene.nodes.length} nodes, ${scene.materials.length} materials`,
    `Bounds: ${sizeX} x ${sizeY} x ${sizeZ}`,
    `Animations: ${anims}`,
  ].join("\n");
}

function parseCameraArgs(a: Record<string, unknown>, base?: CameraConfig): CameraConfig {
  const preset =
    typeof a.camera_preset === "string" && a.camera_preset in CAMERA_PRESETS
      ? (a.camera_preset as CameraPreset)
      : undefined;
  const cam: CameraConfig = preset
    ? defaultCameraConfig(preset)
    : { ...(base ?? defaultCameraConfig("three-quarter")) };

  if (typeof a.yaw === "number") cam.yaw = a.yaw;
  if (typeof a.pitch === "number") cam.pitch = clamp(a.pitch, -85, 85);
  if (typeof a.roll === "number") cam.roll = a.roll;
  if (a.projection === "orthographic" || a.projection === "perspective") {
    cam.projection = a.projection as ProjectionMode;
  }
  if (typeof a.zoom === "number") cam.zoom = clamp(a.zoom, 0.25, 4);
  if (typeof a.pan_x === "number") cam.panX = clamp(a.pan_x, -1, 1);
  if (typeof a.pan_y === "number") cam.panY = clamp(a.pan_y, -1, 1);
  if (typeof a.fov === "number") cam.fov = clamp(a.fov, 15, 90);
  return cam;
}

function parseLightArgs(a: Record<string, unknown>): LightConfig {
  const light = defaultLightConfig();
  if (typeof a.light_azimuth === "number") light.azimuth = a.light_azimuth;
  if (typeof a.light_elevation === "number") light.elevation = clamp(a.light_elevation, -60, 85);
  if (typeof a.ambient === "number") light.ambient = clamp(a.ambient, 0, 0.9);
  if (typeof a.rim_strength === "number") light.rimStrength = clamp(a.rim_strength, 0, 1.5);
  if (typeof a.toon_bands === "number") light.toonBands = clamp(Math.round(a.toon_bands), 2, 5);
  return light;
}

function parseStyleArgs(a: Record<string, unknown>, doc?: Document): StyleConfig {
  const defW = doc?.sprite?.width ?? 48;
  const defH = doc?.sprite?.height ?? 48;
  const style = defaultStyleConfig(clamp(defW, 16, 256), clamp(defH, 16, 256));
  if (typeof a.width === "number") style.width = clamp(Math.round(a.width), 16, 256);
  if (typeof a.height === "number") style.height = clamp(Math.round(a.height), 16, 256);
  if (a.palette_mode === "extract" || a.palette_mode === "document") {
    style.paletteMode = a.palette_mode as PaletteMode;
  }
  if (typeof a.max_colors === "number") style.maxColors = clamp(Math.round(a.max_colors), 4, 64);
  if (a.dither === "none" || a.dither === "bayer2" || a.dither === "bayer4" || a.dither === "checker") {
    style.dither = a.dither as DitherMode;
  }
  if (typeof a.dither_strength === "number") style.ditherStrength = clamp(a.dither_strength, 0, 1);
  if (a.outline === "none" || a.outline === "dark" || a.outline === "selout") {
    style.outline = a.outline as OutlineMode;
  }
  if (typeof a.outline_color === "string") style.outlineColor = a.outline_color;
  if (typeof a.cleanup === "boolean") style.cleanup = a.cleanup;
  if (typeof a.bake_normal_layer === "boolean") style.bakeNormalLayer = a.bake_normal_layer;
  if (a.supersample === 1 || a.supersample === 2) style.supersample = a.supersample;
  return style;
}

const CAMERA_STYLE_SCHEMA_PROPS = {
  preset: {
    type: "string",
    enum: BUILTIN_PRESETS.map((p) => p.id),
    description: "Optional built-in 3D showcase model to load on the fly (knight, mech, house).",
  },
  camera_preset: {
    type: "string",
    enum: ["front", "side", "iso", "three-quarter", "turntable"],
    description: "Game-art camera preset.",
  },
  yaw: { type: "number", description: "Camera orbit yaw in degrees (0..360)." },
  pitch: { type: "number", description: "Camera orbit pitch in degrees (-85..85)." },
  roll: { type: "number", description: "Camera roll in degrees." },
  projection: { type: "string", enum: ["orthographic", "perspective"] },
  zoom: { type: "number", description: "Camera zoom factor (0.25..4.0)." },
  pan_x: { type: "number", description: "Camera horizontal pan offset (-1..1)." },
  pan_y: { type: "number", description: "Camera vertical pan offset (-1..1)." },
  fov: { type: "number", description: "Perspective field of view in degrees (15..90)." },
  width: { type: "number", description: "Target pixel width (16..256)." },
  height: { type: "number", description: "Target pixel height (16..256)." },
  light_azimuth: { type: "number", description: "Directional light azimuth angle in degrees (-180..180)." },
  light_elevation: { type: "number", description: "Directional light elevation angle in degrees (-60..85)." },
  ambient: { type: "number", description: "Ambient light strength (0..0.9)." },
  rim_strength: { type: "number", description: "Rim lighting strength (0..1.5)." },
  toon_bands: { type: "number", description: "Number of quantized cel shading bands (2..5)." },
  palette_mode: { type: "string", enum: ["extract", "document"] },
  max_colors: { type: "number", description: "Max extracted palette colors (4..64)." },
  dither: { type: "string", enum: ["none", "bayer2", "bayer4", "checker"] },
  dither_strength: { type: "number", description: "Ordered dithering intensity (0..1)." },
  outline: { type: "string", enum: ["none", "dark", "selout"] },
  outline_color: { type: "string", description: "Hex outline color when outline='dark', e.g. '#14101c'." },
  cleanup: { type: "boolean", description: "Remove stray 1px orphan pixels while preserving eyes/glints." },
  supersample: { type: "number", enum: [1, 2], description: "1 = direct crisp raster, 2 = 2x coverage vote." },
  clip: { type: "string", description: "Animation clip name (e.g. 'idle', 'walk')." },
};

/**
 * Create the 3D-to-2D MCP toolset bound to a document/command host context.
 * Pure & testable in headless Vitest without DOM or Tauri.
 */
export function createConvert3dMcpTools(ctx: Convert3dMcpContext): McpExtraTool[] {
  let activeScene: Scene3D | null = null;

  const resolveScene = (a: Record<string, unknown>): Scene3D => {
    if (typeof a.preset === "string" && isBuiltinPresetId(a.preset)) {
      activeScene = loadBuiltinPreset(a.preset);
      return activeScene;
    }
    if (!activeScene) {
      activeScene = loadBuiltinPreset("knight");
    }
    return activeScene;
  };

  return [
    {
      name: "convert3d_load",
      description:
        "Load a 3D model (.glb, .gltf, .obj) from disk, inline text/base64, or a built-in articulated preset (knight, mech, house) for 3D-to-2D pixel-art conversion.",
      inputSchema: {
        type: "object",
        properties: {
          preset: {
            type: "string",
            enum: BUILTIN_PRESETS.map((p) => p.id),
            description: "Built-in articulated 3D model preset (knight, mech, house).",
          },
          path: {
            type: "string",
            description: "Absolute disk path to a .glb, .gltf, or .obj file.",
          },
          obj_text: {
            type: "string",
            description: "Inline Wavefront .obj source text.",
          },
          gltf_json: {
            type: "string",
            description: "Inline glTF 2.0 JSON string (with embedded data URI buffers).",
          },
          glb_base64: {
            type: "string",
            description: "Inline base64-encoded binary .glb payload.",
          },
          name: {
            type: "string",
            description: "Optional display name for inline models.",
          },
        },
      },
      run: async (a) => {
        try {
          if (typeof a.preset === "string") {
            if (!isBuiltinPresetId(a.preset)) {
              return errText(`Unknown preset "${a.preset}". Available: knight, mech, house.`);
            }
            activeScene = loadBuiltinPreset(a.preset);
            return okText(summarizeScene(activeScene));
          }
          if (typeof a.path === "string" && a.path.trim()) {
            if (!ctx.readDiskFile) {
              return errText("Disk file loading is only available in the Oxel desktop host.");
            }
            const bytes = await ctx.readDiskFile(a.path);
            const fname = a.path.split(/[\\/]/).pop() ?? a.path;
            activeScene = loadModelFromBytes(bytes, fname);
            return okText(summarizeScene(activeScene));
          }
          if (typeof a.glb_base64 === "string" && a.glb_base64.trim()) {
            const bytes = fromBase64(a.glb_base64.trim());
            activeScene = loadModelFromBytes(bytes, typeof a.name === "string" ? a.name : "inline.glb");
            return okText(summarizeScene(activeScene));
          }
          if (typeof a.gltf_json === "string" && a.gltf_json.trim()) {
            activeScene = loadModelFromText(a.gltf_json, typeof a.name === "string" ? a.name : "inline.gltf");
            return okText(summarizeScene(activeScene));
          }
          if (typeof a.obj_text === "string" && a.obj_text.trim()) {
            activeScene = loadModelFromText(a.obj_text, typeof a.name === "string" ? a.name : "inline.obj");
            return okText(summarizeScene(activeScene));
          }
          return errText("Provide one of: preset, path, obj_text, gltf_json, or glb_base64.");
        } catch (e) {
          return errText(`Failed to load 3D model: ${e instanceof Error ? e.message : String(e)}`);
        }
      },
    },
    {
      name: "convert3d_preview",
      description:
        "Render a deterministic 3D-to-2D pixel-art PNG preview of the loaded 3D model from any camera angle, projection, lighting, and pixel-art stylization parameters.",
      inputSchema: {
        type: "object",
        properties: {
          ...CAMERA_STYLE_SCHEMA_PROPS,
          time: { type: "number", description: "Animation timestamp in seconds." },
          view: {
            type: "string",
            enum: ["pixel", "shaded", "normal", "wireframe"],
            description: "Preview output channel (default: pixel).",
          },
          preview_scale: {
            type: "number",
            description: "Nearest-neighbor PNG upscale factor (1..8, auto by default for clear inspection).",
          },
        },
      },
      run: async (a) => {
        try {
          const scene = resolveScene(a);
          const doc = await ctx.getDocument();
          const camera = parseCameraArgs(a);
          const light = parseLightArgs(a);
          const style = parseStyleArgs(a, doc);
          const clipName = typeof a.clip === "string" ? a.clip : scene.animations[0]?.name;
          const timeSec = typeof a.time === "number" ? a.time : 0;
          const view = typeof a.view === "string" ? a.view : "pixel";

          let outImg: Image;
          let meta: string;
          if (view === "wireframe") {
            outImg = renderSceneWireframe(scene, camera, style.width, style.height, clipName, timeSec);
            meta = `Wireframe preview: "${scene.name}" ${style.width}x${style.height} yaw=${camera.yaw}° pitch=${camera.pitch}° (${camera.projection})`;
          } else {
            const res = renderSceneToPixelArt(scene, camera, light, style, {
              clipName,
              timeSec,
              documentPalette: doc.sprite?.palette.colors,
            });
            outImg =
              view === "normal"
                ? res.normalImage
                : view === "shaded"
                  ? res.shadedImage
                  : res.pixelImage;
            meta = `Preview "${scene.name}" (${view}): ${res.width}x${res.height}, ${res.palette.length - 1} colors, ${res.coveredPixels} px covered, yaw=${camera.yaw}° pitch=${camera.pitch}° (${camera.projection})${clipName ? `, clip=${clipName}@${timeSec.toFixed(2)}s` : ""}`;
          }

          const autoScale = outImg.width <= 64 ? 4 : outImg.width <= 128 ? 2 : 1;
          const scale =
            typeof a.preview_scale === "number"
              ? clamp(Math.round(a.preview_scale), 1, 8)
              : autoScale;
          const png = encodePng(nearestScaleImage(outImg, scale));

          return {
            content: [
              { type: "text", text: meta },
              { type: "image", png },
            ],
          };
        } catch (e) {
          return errText(`convert3d_preview failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      },
    },
    {
      name: "convert3d_bake",
      description:
        "Bake the loaded 3D model into the open Oxel document as real editable pixel layers, frames, unified palette, and animation tags (via Oxel Command[]). Supports static single-frame, 3D keyframe animation clip, or 4/8/12/16-direction turntable baking.",
      inputSchema: {
        type: "object",
        properties: {
          ...CAMERA_STYLE_SCHEMA_PROPS,
          mode: {
            type: "string",
            enum: ["static", "animation"],
            description: "Bake a single static frame or a multi-frame animation/turntable (default: static).",
          },
          anim_mode: {
            type: "string",
            enum: ["clip", "turntable"],
            description: "When mode='animation': bake a 3D animation clip or a multi-angle turntable.",
          },
          frame_count: { type: "number", description: "Number of frames for animation clip (2..64, default 8)." },
          fps: { type: "number", description: "Playback FPS for baked animation frames (1..60, default 10)." },
          turntable_steps: {
            type: "number",
            enum: [4, 8, 12, 16],
            description: "Number of rotation directions for turntable bake (default 8).",
          },
          time: { type: "number", description: "Timestamp in seconds when mode='static'." },
          layer_name: { type: "string", description: "Name for the baked Oxel raster layer." },
          tag_name: { type: "string", description: "Animation tag name when mode='animation'." },
          resize_canvas: { type: "boolean", description: "Resize sprite canvas to match width x height (default true)." },
          replace_palette: { type: "boolean", description: "Replace sprite palette with extracted OKLab palette (default true)." },
          bake_normal_layer: { type: "boolean", description: "Also bake a hidden normal-map layer (default false)." },
        },
      },
      run: async (a) => {
        try {
          const scene = resolveScene(a);
          const doc = await ctx.getDocument();
          const camera = parseCameraArgs(a);
          const light = parseLightArgs(a);
          const style = parseStyleArgs(a, doc);

          const bake = defaultBakeConfig(scene);
          bake.mode = a.mode === "animation" ? "animation" : "static";
          if (a.anim_mode === "clip" || a.anim_mode === "turntable") {
            bake.animMode = a.anim_mode as BakeAnimationMode;
          }
          if (typeof a.clip === "string") bake.clipName = a.clip;
          if (typeof a.frame_count === "number") bake.frameCount = clamp(Math.round(a.frame_count), 2, 64);
          if (typeof a.fps === "number") bake.fps = clamp(Math.round(a.fps), 1, 60);
          if (a.turntable_steps === 4 || a.turntable_steps === 8 || a.turntable_steps === 12 || a.turntable_steps === 16) {
            bake.turntableSteps = a.turntable_steps;
          }
          if (typeof a.layer_name === "string" && a.layer_name.trim()) bake.layerName = a.layer_name.trim();
          if (typeof a.tag_name === "string" && a.tag_name.trim()) bake.tagName = a.tag_name.trim();
          if (typeof a.resize_canvas === "boolean") bake.resizeCanvas = a.resize_canvas;
          if (typeof a.replace_palette === "boolean") bake.replacePalette = a.replace_palette;

          const plan =
            bake.mode === "animation"
              ? buildAnimationBakeCommands(doc, scene, camera, light, style, bake)
              : buildStaticBakeCommands(doc, scene, camera, light, style, bake, {
                  clipName: bake.clipName,
                  timeSec: typeof a.time === "number" ? a.time : 0,
                });

          await ctx.applyCommands(plan.commands, plan.label);

          const firstImg = plan.renders[0]!.pixelImage;
          const autoScale = firstImg.width <= 64 ? 4 : firstImg.width <= 128 ? 2 : 1;
          const png = encodePng(nearestScaleImage(firstImg, autoScale));

          const summary = [
            `Baked "${scene.name}" into Oxel document (${plan.label}).`,
            `Frames: ${plan.frameCount} · Size: ${plan.width}x${plan.height} · Layer: ${plan.layerId}${plan.normalLayerId ? ` · Normal layer: ${plan.normalLayerId}` : ""}${plan.tagName ? ` · Tag: ${plan.tagName}` : ""}`,
          ].join("\n");

          return {
            content: [
              { type: "text", text: summary },
              { type: "image", png },
            ],
          };
        } catch (e) {
          return errText(`convert3d_bake failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      },
    },
  ];
}

/**
 * Default desktop-wired MCP tool array — spread directly into `extra` in `apps/desktop/src/mcp-host.ts`.
 * Uses lazy imports so importing this module in headless Node/Vitest never triggers browser globals.
 */
export const convert3dMcpTools: McpExtraTool[] = createConvert3dMcpTools({
  async getDocument() {
    const [{ useStore }, { newDocument }] = await Promise.all([
      import("../../store"),
      import("../../files"),
    ]);
    const st = useStore.getState();
    const session = st.session ?? newDocument();
    return session.doc;
  },
  async applyCommands(cmds, label) {
    const [{ useStore }, { newDocument }] = await Promise.all([
      import("../../store"),
      import("../../files"),
    ]);
    const st = useStore.getState();
    const session = st.session ?? newDocument();
    const ok = session.dispatch(cmds.length === 1 ? cmds[0]! : { t: "batch", label, cmds }, "agent");
    if (!ok) {
      throw new Error(useStore.getState().status || "Failed to apply 3D bake commands.");
    }
  },
  async readDiskFile(path) {
    const { native, readFile } = await import("../../native");
    if (!native) throw new Error("Reading local files by path requires the Oxel desktop app.");
    return readFile(path);
  },
});
