import {
  applyCommand,
  composite,
  decodePng,
  emptyDocument,
  type Command,
} from "@oxel/core";
import { describe, expect, it } from "vitest";
import { buildAnimationBakeCommands, buildStaticBakeCommands, defaultBakeConfig } from "./baker";
import { countSceneTriangles, loadModelFromBytes, parseGlb, parseObj } from "./loader";
import { createConvert3dMcpTools } from "./mcp-tools";
import { BUILTIN_PRESETS, loadBuiltinPreset } from "./primitives";
import {
  CAMERA_PRESETS,
  defaultCameraConfig,
  defaultLightConfig,
  defaultStyleConfig,
  renderSceneToPixelArt,
  renderSceneWireframe,
} from "./renderer";

/** Build a real spec-compliant binary GLB 2.0 buffer with mesh, material, node, and keyframe animation. */
function buildTestGlb(): Uint8Array {
  // Simple pyramid (5 verts, 6 tris = 18 indices)
  const positions = new Float32Array([
    -1, 0, -1,
    1, 0, -1,
    1, 0, 1,
    -1, 0, 1,
    0, 1.6, 0,
  ]);
  const indices = new Uint16Array([
    0, 1, 2, 0, 2, 3,
    0, 4, 1,
    1, 4, 2,
    2, 4, 3,
    3, 4, 0,
  ]);
  // Keyframe translation animation (0s -> 1s)
  const times = new Float32Array([0, 0.5, 1.0]);
  const trans = new Float32Array([
    0, 0, 0,
    0, 0.6, 0,
    0, 0, 0,
  ]);

  const align4 = (n: number) => (n + 3) & ~3;
  const posOff = 0;
  const idxOff = align4(positions.byteLength);
  const timeOff = align4(idxOff + indices.byteLength);
  const transOff = align4(timeOff + times.byteLength);
  const binLen = align4(transOff + trans.byteLength);

  const bin = new Uint8Array(binLen);
  bin.set(new Uint8Array(positions.buffer), posOff);
  bin.set(new Uint8Array(indices.buffer), idxOff);
  bin.set(new Uint8Array(times.buffer), timeOff);
  bin.set(new Uint8Array(trans.buffer), transOff);

  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    buffers: [{ byteLength: binLen }],
    bufferViews: [
      { buffer: 0, byteOffset: posOff, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: idxOff, byteLength: indices.byteLength },
      { buffer: 0, byteOffset: timeOff, byteLength: times.byteLength },
      { buffer: 0, byteOffset: transOff, byteLength: trans.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 5, type: "VEC3" },
      { bufferView: 1, componentType: 5123, count: 18, type: "SCALAR" },
      { bufferView: 2, componentType: 5126, count: 3, type: "SCALAR" },
      { bufferView: 3, componentType: 5126, count: 3, type: "VEC3" },
    ],
    materials: [
      {
        name: "ember_mat",
        pbrMetallicRoughness: { baseColorFactor: [0.95, 0.4, 0.18, 1], metallicFactor: 0.2, roughnessFactor: 0.5 },
        doubleSided: true,
      },
    ],
    meshes: [
      {
        name: "pyramid",
        primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }],
      },
    ],
    nodes: [{ name: "pyramid_node", mesh: 0, translation: [0, 0, 0] }],
    animations: [
      {
        name: "bounce",
        samplers: [{ input: 2, output: 3, interpolation: "LINEAR" }],
        channels: [{ sampler: 0, target: { node: 0, path: "translation" } }],
      },
    ],
  };

  const jsonBytesRaw = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonPad = align4(jsonBytesRaw.byteLength);
  const jsonBytes = new Uint8Array(jsonPad);
  jsonBytes.fill(0x20); // space padding per glTF 2.0 GLB spec
  jsonBytes.set(jsonBytesRaw, 0);

  const totalLen = 12 + 8 + jsonPad + 8 + binLen;
  const glb = new Uint8Array(totalLen);
  const dv = new DataView(glb.buffer);
  dv.setUint32(0, 0x46546c67, true); // "glTF"
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);

  // JSON chunk
  dv.setUint32(12, jsonPad, true);
  dv.setUint32(16, 0x4e4f534a, true);
  glb.set(jsonBytes, 20);

  // BIN chunk
  const binHeader = 20 + jsonPad;
  dv.setUint32(binHeader, binLen, true);
  dv.setUint32(binHeader + 4, 0x004e4942, true);
  glb.set(bin, binHeader + 8);
  return glb;
}

const SAMPLE_OBJ = `
# Simple quad-based cube with negative indices and materials
o crate
usemtl wood
v -1 -1  1
v  1 -1  1
v  1  1  1
v -1  1  1
v -1 -1 -1
v  1 -1 -1
v  1  1 -1
v -1  1 -1
f 1 2 3 4
f 6 5 8 7
f 2 6 7 3
f 5 1 4 8
usemtl lid
f -5 -6 -2 -1
f 5 6 2 1
`;

const SAMPLE_MTL = `
newmtl wood
Kd 0.65 0.42 0.22
newmtl lid
Kd 0.85 0.68 0.38
`;

describe("convert3d loader (OBJ + GLB 2.0)", () => {
  it("parses Wavefront OBJ with quads, negative indices, and MTL materials", () => {
    const scene = parseObj(SAMPLE_OBJ, "crate.obj", SAMPLE_MTL);
    expect(scene.name).toBe("crate");
    expect(countSceneTriangles(scene)).toBe(12); // 6 quads -> 12 triangles
    expect(scene.materials.some((m) => m.name === "wood" && m.baseColor[0] > 0.6)).toBe(true);
    expect(scene.materials.some((m) => m.name === "lid" && m.baseColor[0] > 0.8)).toBe(true);
    expect(scene.bounds.radius).toBeGreaterThan(1.5);
  });

  it("parses binary GLB 2.0 with meshes, materials, nodes, and keyframe animations", () => {
    const glb = buildTestGlb();
    const scene = parseGlb(glb, "pyramid.glb");
    expect(scene.name).toBe("pyramid");
    expect(countSceneTriangles(scene)).toBe(6);
    expect(scene.materials[0]?.name).toBe("ember_mat");
    expect(scene.animations.length).toBe(1);
    expect(scene.animations[0]?.name).toBe("bounce");
    expect(scene.animations[0]?.duration).toBeCloseTo(1.0, 4);

    // Auto-detection via loadModelFromBytes
    const auto = loadModelFromBytes(glb, "pyramid.glb");
    expect(countSceneTriangles(auto)).toBe(6);

    // Verify animated frame differs between t=0 and t=0.5
    const cam = defaultCameraConfig("front");
    const light = defaultLightConfig();
    const style = defaultStyleConfig(32, 32);
    const r0 = renderSceneToPixelArt(scene, cam, light, style, { clipName: "bounce", timeSec: 0 });
    const r1 = renderSceneToPixelArt(scene, cam, light, style, { clipName: "bounce", timeSec: 0.5 });
    expect(r0.coveredPixels).toBeGreaterThan(40);
    expect(Buffer.compare(Buffer.from(r0.indexed), Buffer.from(r1.indexed))).not.toBe(0);
  });
});

describe("convert3d showcase presets & deterministic rasterizer", () => {
  it("loads all built-in showcase presets and renders deterministically with crisp binary alpha", () => {
    const light = defaultLightConfig();
    const style = defaultStyleConfig(48, 48);

    for (const preset of BUILTIN_PRESETS) {
      const scene = loadBuiltinPreset(preset.id);
      expect(countSceneTriangles(scene)).toBeGreaterThan(50);
      expect(scene.animations.length).toBeGreaterThan(0);

      const cam = defaultCameraConfig(preset.defaultCamera);
      const a = renderSceneToPixelArt(scene, cam, light, style, { clipName: scene.animations[0]!.name, timeSec: 0 });
      const b = renderSceneToPixelArt(scene, cam, light, style, { clipName: scene.animations[0]!.name, timeSec: 0 });

      expect(a.coveredPixels).toBeGreaterThan(150);
      // 100% deterministic byte-for-byte
      expect(a.indexed).toEqual(b.indexed);
      expect(a.pixelImage.data).toEqual(b.pixelImage.data);
      expect(a.normals).toEqual(b.normals);

      // Crisp nearest-neighbor edges: zero semi-transparent anti-aliasing halo
      for (let i = 3; i < a.pixelImage.data.length; i += 4) {
        const alpha = a.pixelImage.data[i]!;
        expect(alpha === 0 || alpha === 255).toBe(true);
      }
    }
  });

  it("supports all camera presets, projections, outlines, dithers, and wireframe mode", () => {
    const knight = loadBuiltinPreset("knight");
    const light = defaultLightConfig();

    for (const preset of Object.keys(CAMERA_PRESETS) as (keyof typeof CAMERA_PRESETS)[]) {
      const cam = defaultCameraConfig(preset);
      const res = renderSceneToPixelArt(knight, cam, light, {
        ...defaultStyleConfig(32, 32),
        outline: "dark",
        dither: "bayer4",
      });
      expect(res.coveredPixels).toBeGreaterThan(60);
    }

    const persp = renderSceneToPixelArt(
      knight,
      { ...defaultCameraConfig("three-quarter"), projection: "perspective" },
      light,
      { ...defaultStyleConfig(40, 40), supersample: 2, outline: "selout" },
    );
    expect(persp.coveredPixels).toBeGreaterThan(100);

    const wire = renderSceneWireframe(knight, defaultCameraConfig("iso"), 48, 48);
    let wirePixels = 0;
    for (let i = 3; i < wire.data.length; i += 4) if (wire.data[i] === 255) wirePixels++;
    expect(wirePixels).toBeGreaterThan(80);
  });
});

describe("convert3d Oxel Command[] baking", () => {
  it("bakes static frame + normal layer cleanly into an Oxel Document with full undo", () => {
    const doc = emptyDocument("test_static");
    const knight = loadBuiltinPreset("knight");
    const cam = defaultCameraConfig("three-quarter");
    const light = defaultLightConfig();
    const style = { ...defaultStyleConfig(48, 48), bakeNormalLayer: true };
    const bake = defaultBakeConfig(knight);

    const plan = buildStaticBakeCommands(doc, knight, cam, light, style, bake);
    expect(plan.commands.length).toBeGreaterThan(3);

    const { inverse } = applyCommand(doc, { t: "batch", label: plan.label, cmds: plan.commands });
    expect(doc.sprite).not.toBeNull();
    expect(doc.sprite!.width).toBe(48);
    expect(doc.sprite!.height).toBe(48);
    expect(doc.sprite!.layers.length).toBe(2);
    expect(doc.sprite!.layers[0]!.role).toBe("base");
    expect(doc.sprite!.layers[1]!.role).toBe("normal");
    expect(doc.sprite!.palette.colors.length).toBeGreaterThan(4);

    // Composite frame 0 and confirm visible sprite pixels
    const img = composite(doc.sprite!, doc.sprite!.frames[0]!.id);
    let opaque = 0;
    for (let i = 3; i < img.data.length; i += 4) if (img.data[i]! > 0) opaque++;
    expect(opaque).toBeGreaterThan(150);

    // Full undo restores empty document cleanly
    applyCommand(doc, inverse);
    expect(doc.sprite).toBeNull();
  });

  it("bakes articulated 3D animation clip AND 8-dir turntable into Oxel frames + tags", () => {
    // 1. Keyframe animation clip bake (Knight walk)
    const docAnim = emptyDocument("test_anim");
    const knight = loadBuiltinPreset("knight");
    const planAnim = buildAnimationBakeCommands(
      docAnim,
      knight,
      defaultCameraConfig("side"),
      defaultLightConfig(),
      defaultStyleConfig(40, 40),
      {
        ...defaultBakeConfig(knight),
        mode: "animation",
        animMode: "clip",
        clipName: "walk",
        frameCount: 6,
        fps: 10,
      },
    );

    applyCommand(docAnim, { t: "batch", label: planAnim.label, cmds: planAnim.commands });
    expect(docAnim.sprite!.frames.length).toBe(6);
    expect(docAnim.sprite!.frames[0]!.durationMs).toBe(100);
    expect(docAnim.sprite!.tags.length).toBe(1);
    expect(docAnim.sprite!.tags[0]!.name).toBe("walk");
    expect(docAnim.sprite!.tags[0]!.from).toBe(0);
    expect(docAnim.sprite!.tags[0]!.to).toBe(5);

    const f0 = composite(docAnim.sprite!, docAnim.sprite!.frames[0]!.id);
    const f2 = composite(docAnim.sprite!, docAnim.sprite!.frames[2]!.id);
    expect(Buffer.compare(Buffer.from(f0.data), Buffer.from(f2.data))).not.toBe(0);

    // 2. Multi-direction turntable bake (House 8-dir)
    const docTurn = emptyDocument("test_turn");
    const house = loadBuiltinPreset("house");
    const planTurn = buildAnimationBakeCommands(
      docTurn,
      house,
      defaultCameraConfig("iso"),
      defaultLightConfig(),
      defaultStyleConfig(48, 48),
      {
        ...defaultBakeConfig(house),
        mode: "animation",
        animMode: "turntable",
        turntableSteps: 8,
        fps: 6,
        tagName: "turntable-8dir",
      },
    );

    applyCommand(docTurn, { t: "batch", label: planTurn.label, cmds: planTurn.commands });
    expect(docTurn.sprite!.frames.length).toBe(8);
    expect(docTurn.sprite!.tags[0]!.name).toBe("turntable-8dir");
    const t0 = composite(docTurn.sprite!, docTurn.sprite!.frames[0]!.id);
    const t2 = composite(docTurn.sprite!, docTurn.sprite!.frames[2]!.id);
    expect(Buffer.compare(Buffer.from(t0.data), Buffer.from(t2.data))).not.toBe(0);
  });
});

describe("convert3d MCP tools", () => {
  it("loads presets/OBJ, renders valid PNG previews, and bakes into Document via Command[]", async () => {
    const doc = emptyDocument("mcp_test");
    const appliedLabels: string[] = [];
    const tools = createConvert3dMcpTools({
      getDocument: async () => doc,
      applyCommands: async (cmds: Command[], label: string) => {
        appliedLabels.push(label);
        applyCommand(doc, { t: "batch", label, cmds });
      },
    });

    const byName = new Map(tools.map((t) => [t.name, t]));
    expect([...byName.keys()]).toEqual(["convert3d_load", "convert3d_preview", "convert3d_bake"]);

    // 1. Load built-in mech preset
    const loadRes = await byName.get("convert3d_load")!.run({ preset: "mech" });
    expect(loadRes.isError).toBeFalsy();
    expect(loadRes.content[0]?.type === "text" && loadRes.content[0].text).toContain("Vanguard Mech");

    // 2. Preview PNG
    const prevRes = await byName.get("convert3d_preview")!.run({
      camera_preset: "iso",
      width: 32,
      height: 32,
      preview_scale: 2,
    });
    expect(prevRes.isError).toBeFalsy();
    const imgItem = prevRes.content.find((c) => c.type === "image");
    expect(imgItem?.type).toBe("image");
    if (imgItem?.type === "image") {
      const decoded = decodePng(imgItem.png);
      expect(decoded.width).toBe(64);
      expect(decoded.height).toBe(64);
    }

    // 3. Bake 4-frame animation directly into Document
    const bakeRes = await byName.get("convert3d_bake")!.run({
      mode: "animation",
      anim_mode: "clip",
      clip: "walk",
      frame_count: 4,
      fps: 8,
      width: 32,
      height: 32,
    });
    expect(bakeRes.isError).toBeFalsy();
    expect(appliedLabels.length).toBe(1);
    expect(doc.sprite?.frames.length).toBe(4);
    expect(doc.sprite?.tags[0]?.name).toBe("walk");

    // 4. Load inline OBJ via MCP
    const objLoad = await byName.get("convert3d_load")!.run({ obj_text: SAMPLE_OBJ, name: "crate.obj" });
    expect(objLoad.isError).toBeFalsy();
    expect(objLoad.content[0]?.type === "text" && objLoad.content[0].text).toContain("12 triangles");
  });
});
