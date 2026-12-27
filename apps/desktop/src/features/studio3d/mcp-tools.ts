import type { McpExtraTool } from "@oxel/agent-runner";
import type { ToolResult } from "@oxel/agent-tools";
import {
  encodePixels,
  encodePng,
  exportGlbFromProject3D,
  exportObjFromProject3D,
  makeLayer,
  newId,
  pickMeshSurface3D,
  renderAiInspectionSheet3D,
  renderProject3D,
  type MarkerRole3D,
  type PrimitiveKind3D,
  type ProceduralAnimPreset3D,
  type ProceduralTexturePattern3D,
  type RigArchetype3D,
  type SculptBrushKind3D,
  type ShaderMode3D,
  type StarterTemplate3D,
  type Vec2_3D,
  type Vec3_3D,
  type Vec4_3D,
} from "@oxel/core";
import { newDocument } from "../../files";
import { basename, dirname, joinPath, native, readFile, writeFile } from "../../native";
import { fitZoom, useStore } from "../../store";
import { useVaultStore } from "../vault/vault-store";
import { useStudio3DStore } from "./studio3d-store";

const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const err = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

function parseHexToVec4(hex: string, alpha = 1): Vec4_3D {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 6 || clean.length === 8) {
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    const a = clean.length === 8 ? parseInt(clean.slice(6, 8), 16) / 255 : alpha;
    return [r, g, b, a];
  }
  return [0.78, 0.78, 0.82, alpha];
}

function asVec3(v: unknown, fallback: Vec3_3D): Vec3_3D {
  if (Array.isArray(v) && v.length >= 3) {
    return [Number(v[0]) || 0, Number(v[1]) || 0, Number(v[2]) || 0];
  }
  return fallback;
}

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

const SHADERS: ShaderMode3D[] = [
  "pbr",
  "toon",
  "matcap-clay",
  "ps1-retro",
  "fresnel-holo",
  "unlit",
  "normal-debug",
  "weight-heatmap",
];

const PATTERNS: ProceduralTexturePattern3D[] = [
  "none",
  "checker",
  "grid-uv",
  "noise-stone",
  "wood-grain",
  "brushed-metal",
  "scales",
  "neon-circuit",
];

export const studio3dMcpTools: McpExtraTool[] = [
  {
    name: "studio3d_inspect",
    description:
      "Render a 2x2 multi-angle 3D spatial contact sheet (FRONT +Z ortho, RIGHT +X ortho, 3/4 SHADED, and RIG WEIGHTS / NORMALS) and return structured JSON diagnostics (world bounds, mesh/vertex/triangle counts, semantic markers with roles & functionNotes, bone hierarchy, animations, materials, and warnings). ALWAYS call this after building/editing geometry or pinning/building rigs to verify proportions and skin weights visually.",
    inputSchema: {
      type: "object",
      properties: {
        panelSize: { type: "number", minimum: 120, maximum: 320, description: "Per-quadrant pixel size (default 200 -> 402x402 sheet)" },
        clipName: { type: "string", description: "Optional animation clip name to evaluate" },
        timeSec: { type: "number", minimum: 0, maximum: 30, description: "Optional evaluation timestamp in seconds" },
      },
    },
    run: async (args) => {
      const st = useStudio3DStore.getState();
      const panelSize = typeof args.panelSize === "number" ? args.panelSize : 200;
      const clip =
        typeof args.clipName === "string"
          ? st.project.animations.find((a) => a.name === args.clipName) ?? null
          : st.project.animations.find((a) => a.id === st.activeClipId) ?? null;
      const timeSec = typeof args.timeSec === "number" ? args.timeSec : st.timeSec;

      const { sheet, diagnostics } = renderAiInspectionSheet3D(st.project, panelSize, clip, timeSec);
      const fullSummary = {
        ...diagnostics,
        meshes: st.project.meshes.map((m) => ({
          id: m.id,
          name: m.name,
          verts: m.positions.length / 3,
          tris: Math.floor(m.indices.length / 3),
          materialId: m.materialId,
          skinned: Boolean(m.joints && m.weights),
          position: m.transform.translation,
        })),
        bones: st.project.skeleton?.bones.map((b) => ({
          id: b.id,
          name: b.name,
          parentId: b.parentId,
          role: b.role,
          head: b.head.map((x) => Number(x.toFixed(3))),
          tail: b.tail.map((x) => Number(x.toFixed(3))),
        })) ?? [],
      };
      return {
        content: [
          { type: "image", png: encodePng(sheet) },
          { type: "text", text: JSON.stringify(fullSummary, null, 2) },
        ],
      };
    },
  },
  {
    name: "studio3d_new_or_load",
    description:
      "Start a new 3D Studio project (empty scene or starter template: humanoid-hero, dragon-wyrm, cyber-blade, sculpt-sphere) OR import a real 3D model (.glb, .gltf, .obj) from a disk path or Raw Asset Vault ID.",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["empty", "template", "disk-path", "vault"] },
        template: { type: "string", enum: ["humanoid-hero", "dragon-wyrm", "cyber-blade", "sculpt-sphere"] },
        name: { type: "string" },
        path: { type: "string", description: "Absolute disk path to .glb/.gltf/.obj when mode='disk-path'" },
        mtlPath: { type: "string", description: "Optional companion .mtl file path for .obj" },
        vaultId: { type: "string", description: "Raw Asset Vault ID when mode='vault'" },
      },
      required: ["mode"],
    },
    run: async (args) => {
      try {
        const mode = String(args.mode);
        const st = useStudio3DStore.getState();
        if (mode === "empty") {
          st.newEmptyScene(typeof args.name === "string" ? args.name : "New 3D Model");
          return ok(`Created empty 3D Studio scene "${useStudio3DStore.getState().project.name}".`);
        }
        if (mode === "template") {
          const tpl = (typeof args.template === "string" ? args.template : "humanoid-hero") as StarterTemplate3D;
          st.loadStarter(tpl);
          const p = useStudio3DStore.getState().project;
          return ok(`Loaded 3D template "${p.name}" (${p.meshes.length} meshes, ${p.skeleton?.bones.length ?? 0} bones, ${p.animations.length} clips).`);
        }
        if (mode === "vault") {
          const vid = String(args.vaultId ?? "");
          const vs = useVaultStore.getState();
          if (!vs.loaded) await vs.loadFromDisk();
          const meta = vs.items.find((x) => x.id === vid);
          if (!meta) return err(`Vault item "${vid}" not found.`);
          const bytes = await vs.readBytes(vid);
          st.importModelBytes(bytes, meta.name);
          const p = useStudio3DStore.getState().project;
          return ok(`Imported "${meta.name}" from Raw Vault into 3D Studio (${p.meshes.length} meshes, ${p.skeleton?.bones.length ?? 0} bones).`);
        }
        if (mode === "disk-path") {
          if (!native) return err("Disk path reading requires the desktop app.");
          const path = String(args.path ?? "");
          const bytes = await readFile(path);
          let mtlText: string | undefined;
          if (typeof args.mtlPath === "string" && args.mtlPath.trim()) {
            const mtlBytes = await readFile(args.mtlPath.trim());
            mtlText = new TextDecoder("utf-8").decode(mtlBytes);
          }
          st.importModelBytes(bytes, basename(path), mtlText);
          const p = useStudio3DStore.getState().project;
          return ok(`Imported "${basename(path)}" (${p.meshes.length} meshes, ${p.skeleton?.bones.length ?? 0} bones, ${p.animations.length} animations).`);
        }
        return err(`Unsupported mode "${mode}"`);
      } catch (e) {
        return err(`studio3d_new_or_load failed: ${String(e)}`);
      }
    },
  },
  {
    name: "studio3d_add_primitive",
    description:
      "Add a 3D geometric primitive or procedural curve mesh: box, sphere, icosphere (uniform triangles for sculpting), cylinder, capsule, cone, torus, plane, lathe (revolved 2D [radius, y][] profile), or tube (extruded 3D spline path with per-point radius for limbs, horns, tails, weapons).",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["box", "sphere", "icosphere", "cylinder", "capsule", "cone", "torus", "plane", "lathe", "tube"] },
        name: { type: "string" },
        position: { type: "array", items: { type: "number" }, description: "[x, y, z]" },
        rotationEulerDeg: { type: "array", items: { type: "number" }, description: "[rx, ry, rz] degrees" },
        scale: { type: "array", items: { type: "number" }, description: "[sx, sy, sz]" },
        size: { type: "array", items: { type: "number" }, description: "[w, h, d] for box/plane" },
        radius: { type: "number", minimum: 0.01, maximum: 20 },
        tubeRadius: { type: "number", minimum: 0.005, maximum: 10 },
        height: { type: "number", minimum: 0.01, maximum: 20 },
        subdivisions: { type: "number", minimum: 0, maximum: 4 },
        radialSegments: { type: "number", minimum: 4, maximum: 64 },
        profile: {
          type: "array",
          description: "For kind='lathe': array of [radius, y] pairs",
          items: { type: "array", items: { type: "number" } },
        },
        path: {
          type: "array",
          description: "For kind='tube': array of {pos: [x,y,z], radius: number}",
          items: {
            type: "object",
            properties: {
              pos: { type: "array", items: { type: "number" } },
              radius: { type: "number" },
            },
          },
        },
        colorHex: { type: "string", description: "Optional material hex color (creates a dedicated material if given)" },
        flatShading: { type: "boolean" },
      },
      required: ["kind"],
    },
    run: async (args) => {
      try {
        const st = useStudio3DStore.getState();
        let materialId = st.selectedMaterialId ?? st.project.materials[0]?.id;
        if (typeof args.colorHex === "string" && args.colorHex.trim()) {
          const mat = st.addMaterial(`${String(args.name ?? args.kind)} Mat`);
          st.updateMaterial(mat.id, { baseColor: parseHexToVec4(args.colorHex) });
          materialId = mat.id;
        }
        const profile: Vec2_3D[] | undefined = Array.isArray(args.profile)
          ? args.profile
              .filter((p): p is number[] => Array.isArray(p) && p.length >= 2)
              .map((p) => [Math.max(0.0001, Number(p[0]) || 0.001), Number(p[1]) || 0])
          : undefined;
        const path = Array.isArray(args.path)
          ? args.path.map((pt: unknown) => {
              const obj = pt as { pos?: unknown; radius?: unknown };
              return { pos: asVec3(obj?.pos, [0, 0, 0]), radius: Math.max(0.002, Number(obj?.radius) || 0.1) };
            })
          : undefined;

        const mesh = st.addPrimitive(args.kind as PrimitiveKind3D, {
          ...(typeof args.name === "string" ? { name: args.name } : {}),
          ...(materialId ? { materialId } : {}),
          ...(Array.isArray(args.position) ? { position: asVec3(args.position, [0, 0.5, 0]) } : {}),
          ...(Array.isArray(args.size) ? { size: asVec3(args.size, [1, 1, 1]) } : {}),
          ...(typeof args.radius === "number" ? { radius: args.radius } : {}),
          ...(typeof args.tubeRadius === "number" ? { tubeRadius: args.tubeRadius } : {}),
          ...(typeof args.height === "number" ? { height: args.height } : {}),
          ...(typeof args.subdivisions === "number" ? { subdivisions: args.subdivisions } : {}),
          ...(typeof args.radialSegments === "number" ? { radialSegments: args.radialSegments } : {}),
          ...(profile ? { profile } : {}),
          ...(path ? { path } : {}),
          ...(typeof args.flatShading === "boolean" ? { flatShading: args.flatShading } : {}),
        });

        if (Array.isArray(args.rotationEulerDeg) || Array.isArray(args.scale)) {
          st.setMeshTransform(
            mesh.id,
            undefined,
            Array.isArray(args.rotationEulerDeg) ? asVec3(args.rotationEulerDeg, [0, 0, 0]) : undefined,
            Array.isArray(args.scale) ? asVec3(args.scale, [1, 1, 1]) : undefined,
          );
        }
        return ok(`Added ${args.kind} mesh "${mesh.name}" (id=${mesh.id}, ${mesh.positions.length / 3} verts, ${mesh.indices.length / 3} tris).`);
      } catch (e) {
        return err(`studio3d_add_primitive failed: ${String(e)}`);
      }
    },
  },
  {
    name: "studio3d_edit_mesh",
    description:
      "Modify a 3D mesh from low-poly to high-quality: subdivide (smooth high-poly), decimate-lowpoly (faceted low-poly), extrude-faces, taper, twist, bend, mirror-x, merge-all (combine kitbash primitives into one mesh), unwrap-uv, flat-shading, transform, or delete.",
    inputSchema: {
      type: "object",
      properties: {
        meshIdOrName: { type: "string", description: "Target mesh ID or name (defaults to selected mesh)" },
        action: {
          type: "string",
          enum: [
            "subdivide",
            "decimate-lowpoly",
            "extrude-faces",
            "taper",
            "twist",
            "bend",
            "mirror-x",
            "merge-all",
            "unwrap-uv",
            "flat-shading",
            "transform",
            "delete",
          ],
        },
        iterations: { type: "number", minimum: 1, maximum: 3 },
        cellSize: { type: "number", minimum: 0.01, maximum: 1 },
        faceIndices: { type: "array", items: { type: "number" } },
        distance: { type: "number", minimum: -5, maximum: 5 },
        insetScale: { type: "number", minimum: 0.1, maximum: 2 },
        axis: { type: "string", enum: ["x", "y", "z"] },
        amount: { type: "number", minimum: -360, maximum: 360 },
        uvMode: { type: "string", enum: ["box", "spherical", "cylindrical", "planar"] },
        flat: { type: "boolean" },
        position: { type: "array", items: { type: "number" } },
        rotationEulerDeg: { type: "array", items: { type: "number" } },
        scale: { type: "array", items: { type: "number" } },
      },
      required: ["action"],
    },
    run: async (args) => {
      const st = useStudio3DStore.getState();
      const action = String(args.action);
      if (action === "merge-all") {
        st.mergeAllVisibleMeshes(typeof args.meshIdOrName === "string" ? args.meshIdOrName : "Merged Model");
        const m = useStudio3DStore.getState().project.meshes[0];
        return ok(`Merged visible meshes into "${m?.name}" (${(m?.positions.length ?? 0) / 3} verts).`);
      }

      const target =
        typeof args.meshIdOrName === "string"
          ? st.project.meshes.find((m) => m.id === args.meshIdOrName || m.name.toLowerCase() === String(args.meshIdOrName).toLowerCase())
          : st.project.meshes.find((m) => m.id === st.selectedMeshId) ?? st.project.meshes[0];
      if (!target) return err("Target mesh not found.");

      if (action === "delete") {
        st.removeMesh(target.id);
        return ok(`Deleted mesh "${target.name}".`);
      }
      if (action === "subdivide") {
        st.subdivideMesh(target.id, typeof args.iterations === "number" ? args.iterations : 1);
      } else if (action === "decimate-lowpoly") {
        st.decimateMesh(target.id, typeof args.cellSize === "number" ? args.cellSize : 0.08);
      } else if (action === "extrude-faces") {
        const faces = Array.isArray(args.faceIndices) ? args.faceIndices.map(Number) : [0, 1];
        st.extrudeMeshFaces(target.id, faces, Number(args.distance) || 0.2, typeof args.insetScale === "number" ? args.insetScale : 0.85);
      } else if (action === "taper") {
        st.deformMesh(target.id, { kind: "taper", axis: (args.axis as "x" | "y" | "z") ?? "y", amount: Number(args.amount) || -0.5 });
      } else if (action === "twist") {
        st.deformMesh(target.id, { kind: "twist", axis: (args.axis as "x" | "y" | "z") ?? "y", totalDeg: Number(args.amount) || 45 });
      } else if (action === "bend") {
        st.deformMesh(target.id, { kind: "bend", axis: "y", angleDeg: Number(args.amount) || 35 });
      } else if (action === "mirror-x") {
        st.deformMesh(target.id, { kind: "mirror-x" });
      } else if (action === "unwrap-uv") {
        st.unwrapUV(target.id, (args.uvMode as "box" | "spherical" | "cylindrical" | "planar") ?? "box");
      } else if (action === "flat-shading") {
        st.updateMesh(target.id, { flatShading: Boolean(args.flat ?? true) });
      } else if (action === "transform") {
        st.setMeshTransform(
          target.id,
          Array.isArray(args.position) ? asVec3(args.position, target.transform.translation) : undefined,
          Array.isArray(args.rotationEulerDeg) ? asVec3(args.rotationEulerDeg, [0, 0, 0]) : undefined,
          Array.isArray(args.scale) ? asVec3(args.scale, target.transform.scale) : undefined,
        );
      }
      const updated = useStudio3DStore.getState().project.meshes.find((m) => m.id === target.id);
      return ok(`Applied ${action} on "${target.name}" -> ${(updated?.positions.length ?? 0) / 3} verts, ${(updated?.indices.length ?? 0) / 3} tris.`);
    },
  },
  {
    name: "studio3d_sculpt",
    description:
      "Sculpt organic 3D surface details with vertex brushes (draw, inflate, flatten, smooth, grab, pinch, crease). Accepts either 3D world center/normal OR normalized viewport coordinates (screenX, screenY in 0..1) raycast onto the mesh surface, with optional X-axis mirror symmetry.",
    inputSchema: {
      type: "object",
      properties: {
        meshIdOrName: { type: "string" },
        brush: { type: "string", enum: ["draw", "inflate", "flatten", "smooth", "grab", "pinch", "crease"] },
        center: { type: "array", items: { type: "number" }, description: "World-space [x, y, z] brush center" },
        normal: { type: "array", items: { type: "number" }, description: "World-space [nx, ny, nz] push direction" },
        screenX: { type: "number", minimum: 0, maximum: 1, description: "Alternative: raycast normalized X (0..1)" },
        screenY: { type: "number", minimum: 0, maximum: 1, description: "Alternative: raycast normalized Y (0..1)" },
        grabDelta: { type: "array", items: { type: "number" }, description: "World-space [dx, dy, dz] when brush='grab'" },
        radius: { type: "number", minimum: 0.02, maximum: 5 },
        strength: { type: "number", minimum: -2, maximum: 2 },
        falloff: { type: "string", enum: ["smooth", "sharp", "constant"] },
        symmetryX: { type: "boolean" },
      },
      required: ["brush"],
    },
    run: async (args) => {
      const st = useStudio3DStore.getState();
      let meshId =
        typeof args.meshIdOrName === "string"
          ? st.project.meshes.find((m) => m.id === args.meshIdOrName || m.name.toLowerCase() === String(args.meshIdOrName).toLowerCase())?.id
          : st.selectedMeshId ?? st.project.meshes[0]?.id;

      let center: Vec3_3D = asVec3(args.center, [0, 0.75, 0.3]);
      let normal: Vec3_3D = asVec3(args.normal, [0, 0, 1]);

      if (typeof args.screenX === "number" && typeof args.screenY === "number") {
        const hit = pickMeshSurface3D(st.project, args.screenX, args.screenY);
        if (!hit) return err(`Raycast at (${args.screenX}, ${args.screenY}) missed all visible meshes.`);
        meshId = hit.meshId;
        center = hit.point;
        normal = hit.normal;
      }
      if (!meshId) return err("No mesh available to sculpt.");

      st.sculptStroke(meshId, {
        brush: args.brush as SculptBrushKind3D,
        center,
        normal,
        ...(Array.isArray(args.grabDelta) ? { grabDelta: asVec3(args.grabDelta, [0, 0, 0]) } : {}),
        radius: typeof args.radius === "number" ? args.radius : 0.25,
        strength: typeof args.strength === "number" ? args.strength : 0.45,
        falloff: (args.falloff as "smooth" | "sharp" | "constant") ?? "smooth",
        symmetryX: args.symmetryX !== false,
      });
      return ok(`Sculpted "${args.brush}" at [${center.map((x) => x.toFixed(3)).join(", ")}] (symmetryX=${args.symmetryX !== false}).`);
    },
  },
  {
    name: "studio3d_pin_marker",
    description:
      "Place, update, auto-suggest, or clear Semantic Landmark Markers on the 3D model to define joint anatomy & mechanical function before auto-rigging. Supports mirrorX (.L -> .R) and chainSegments (1..12) to subdivide delicate multi-bone spines, tails, wings, or fingers.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["pin", "auto-suggest", "remove", "clear"] },
        archetype: { type: "string", enum: ["biped", "quadruped", "dragon-serpent", "arachnid", "weapon-prop"] },
        name: { type: "string", description: "Marker name, e.g. 'pelvis', 'elbow.L', 'fingers.L', 'tail_tip', 'jaw'" },
        role: { type: "string", enum: MARKER_ROLES },
        functionNote: { type: "string", description: "What this part is and how it moves (used by AI & auto-rigger)" },
        position: { type: "array", items: { type: "number" }, description: "World [x, y, z]" },
        screenX: { type: "number", minimum: 0, maximum: 1, description: "Alternative: pin via surface raycast X (0..1)" },
        screenY: { type: "number", minimum: 0, maximum: 1, description: "Alternative: pin via surface raycast Y (0..1)" },
        parentMarkerName: { type: "string", description: "Optional parent marker name or ID" },
        mirrorX: { type: "boolean", description: "Auto-generate mirrored .R counterpart during rig build" },
        chainSegments: { type: "number", minimum: 1, maximum: 12, description: "Subdivide parent->marker span into N delicate articulated bones" },
        falloffRadius: { type: "number", minimum: 0.15, maximum: 3.0, description: "Skin envelope radius multiplier (0.45 for fingers/jaw, 1.0 default)" },
        springiness: { type: "number", minimum: 0, maximum: 1, description: "Secondary follow-through spring factor (ears, hair, tail)" },
      },
      required: ["action"],
    },
    run: async (args) => {
      const st = useStudio3DStore.getState();
      const action = String(args.action);

      if (action === "clear") {
        st.clearMarkers();
        return ok("Cleared all semantic markers.");
      }
      if (action === "auto-suggest") {
        const arch = (args.archetype as RigArchetype3D) ?? "biped";
        const list = st.suggestMarkers(arch);
        return ok(`Auto-suggested ${list.length} semantic markers for archetype "${arch}": ${list.map((m) => m.name).join(", ")}.`);
      }
      if (action === "remove") {
        const target = st.project.markers.find(
          (m) => m.id === args.name || m.name.toLowerCase() === String(args.name ?? "").toLowerCase(),
        );
        if (!target) return err(`Marker "${String(args.name)}" not found.`);
        st.removeMarker(target.id);
        return ok(`Removed marker "${target.name}".`);
      }

      const name = String(args.name ?? "joint").trim();
      const role = (MARKER_ROLES.includes(args.role as MarkerRole3D) ? args.role : "limb-hinge") as MarkerRole3D;
      let pos: Vec3_3D = asVec3(args.position, [0, 0.5, 0]);
      if (typeof args.screenX === "number" && typeof args.screenY === "number") {
        const hit = pickMeshSurface3D(st.project, args.screenX, args.screenY);
        if (!hit) return err(`Surface raycast at (${args.screenX}, ${args.screenY}) missed the model.`);
        pos = hit.point;
      }

      let parentMarkerId: string | null | undefined;
      if (typeof args.parentMarkerName === "string" && args.parentMarkerName.trim()) {
        const pm = st.project.markers.find(
          (m) => m.id === args.parentMarkerName || m.name.toLowerCase() === String(args.parentMarkerName).toLowerCase(),
        );
        parentMarkerId = pm?.id ?? null;
      }

      const pinned = st.pinMarker({
        name,
        role,
        functionNote: typeof args.functionNote === "string" ? args.functionNote : `${role} landmark`,
        position: pos,
        ...(parentMarkerId !== undefined ? { parentMarkerId } : {}),
        mirrorX: Boolean(args.mirrorX ?? /\.L$/i.test(name)),
        ...(typeof args.chainSegments === "number" ? { chainSegments: args.chainSegments } : {}),
        ...(typeof args.falloffRadius === "number" ? { falloffRadius: args.falloffRadius } : {}),
        ...(typeof args.springiness === "number" ? { springiness: args.springiness } : {}),
      });
      return ok(
        `Pinned semantic marker "${pinned.name}" [${pinned.role}] at [${pinned.position.map((x) => x.toFixed(3)).join(", ")}] (mirrorX=${Boolean(pinned.mirrorX)}, chainSegments=${pinned.chainSegments ?? 1}).`,
      );
    },
  },
  {
    name: "studio3d_build_rig",
    description:
      "Generate a delicate hierarchical 3D armature (Skeleton3D) from the pinned Semantic Landmark Markers (expanding mirrored .L/.R joints and multi-bone chainSegments) and compute volumetric + Laplacian smooth vertex skin weights across all visible meshes.",
    inputSchema: {
      type: "object",
      properties: {
        smoothPasses: { type: "number", minimum: 0, maximum: 8, description: "Laplacian skin weight smoothing passes (default 3)" },
      },
    },
    run: async (args) => {
      const st = useStudio3DStore.getState();
      const summary = st.buildRig(typeof args.smoothPasses === "number" ? args.smoothPasses : 3);
      return ok(summary);
    },
  },
  {
    name: "studio3d_material_shader",
    description:
      "Configure game-engine shaders & textures on a 3D material: shader mode (pbr, toon, matcap-clay, ps1-retro, fresnel-holo, unlit, normal-debug, weight-heatmap), metallic/roughness/emissive/rim/toonSteps/outline, procedural patterns (checker, grid-uv, noise-stone, wood-grain, brushed-metal, scales, neon-circuit), triplanar mapping, or bind the active 2D Oxel sprite canvas directly onto the 3D mesh!",
    inputSchema: {
      type: "object",
      properties: {
        materialIdOrName: { type: "string" },
        assignToMeshIdOrName: { type: "string", description: "Optional mesh to assign this material to" },
        createNewName: { type: "string", description: "Create a new material with this name instead of editing existing" },
        shader: { type: "string", enum: SHADERS },
        baseColorHex: { type: "string" },
        secondaryColorHex: { type: "string" },
        metallic: { type: "number", minimum: 0, maximum: 1 },
        roughness: { type: "number", minimum: 0, maximum: 1 },
        emissiveHex: { type: "string" },
        emissiveIntensity: { type: "number", minimum: 0, maximum: 5 },
        rimColorHex: { type: "string" },
        toonSteps: { type: "number", minimum: 2, maximum: 8 },
        outlineWidth: { type: "number", minimum: 0, maximum: 4 },
        proceduralPattern: { type: "string", enum: PATTERNS },
        triplanar: { type: "boolean" },
        wireframeOverlay: { type: "boolean" },
        uvTiling: { type: "array", items: { type: "number" } },
        useActive2DSpriteTexture: { type: "boolean", description: "Composite the active 2D Oxel sprite and apply as 3D albedo texture" },
      },
    },
    run: async (args) => {
      const st = useStudio3DStore.getState();
      let mat =
        typeof args.createNewName === "string" && args.createNewName.trim()
          ? st.addMaterial(args.createNewName.trim())
          : typeof args.materialIdOrName === "string"
            ? st.project.materials.find(
                (m) => m.id === args.materialIdOrName || m.name.toLowerCase() === String(args.materialIdOrName).toLowerCase(),
              )
            : st.project.materials.find((m) => m.id === st.selectedMaterialId) ?? st.project.materials[0];
      if (!mat) mat = st.addMaterial("Material 1");

      st.updateMaterial(mat.id, {
        ...(SHADERS.includes(args.shader as ShaderMode3D) ? { shader: args.shader as ShaderMode3D } : {}),
        ...(typeof args.baseColorHex === "string" ? { baseColor: parseHexToVec4(args.baseColorHex, mat.baseColor[3]) } : {}),
        ...(typeof args.secondaryColorHex === "string" ? { secondaryPatternColor: parseHexToVec4(args.secondaryColorHex, 1) } : {}),
        ...(typeof args.metallic === "number" ? { metallic: args.metallic } : {}),
        ...(typeof args.roughness === "number" ? { roughness: args.roughness } : {}),
        ...(typeof args.emissiveHex === "string" ? { emissive: parseHexToVec4(args.emissiveHex).slice(0, 3) as Vec3_3D } : {}),
        ...(typeof args.emissiveIntensity === "number" ? { emissiveIntensity: args.emissiveIntensity } : {}),
        ...(typeof args.rimColorHex === "string" ? { rimColor: parseHexToVec4(args.rimColorHex).slice(0, 3) as Vec3_3D } : {}),
        ...(typeof args.toonSteps === "number" ? { toonSteps: args.toonSteps } : {}),
        ...(typeof args.outlineWidth === "number" ? { outlineWidth: args.outlineWidth } : {}),
        ...(PATTERNS.includes(args.proceduralPattern as ProceduralTexturePattern3D)
          ? { proceduralPattern: args.proceduralPattern as ProceduralTexturePattern3D }
          : {}),
        ...(typeof args.triplanar === "boolean" ? { triplanar: args.triplanar } : {}),
        ...(typeof args.wireframeOverlay === "boolean" ? { wireframeOverlay: args.wireframeOverlay } : {}),
        ...(Array.isArray(args.uvTiling) && args.uvTiling.length >= 2
          ? { uvTiling: [Number(args.uvTiling[0]) || 1, Number(args.uvTiling[1]) || 1] }
          : {}),
      });

      if (args.useActive2DSpriteTexture === true) {
        const synced = st.syncActive2DSpriteToMaterial(mat.id);
        if (!synced) return err("No active 2D sprite is open to bind as a 3D texture.");
      }

      if (typeof args.assignToMeshIdOrName === "string") {
        const mesh = st.project.meshes.find(
          (m) => m.id === args.assignToMeshIdOrName || m.name.toLowerCase() === String(args.assignToMeshIdOrName).toLowerCase(),
        );
        if (mesh) st.updateMesh(mesh.id, { materialId: mat.id });
      }
      const updated = useStudio3DStore.getState().project.materials.find((m) => m.id === mat!.id)!;
      return ok(`Configured material "${updated.name}" (shader=${updated.shader}, pattern=${updated.proceduralPattern}).`);
    },
  },
  {
    name: "studio3d_animate_and_pose",
    description:
      "Generate role-driven skeletal animation clips (idle-breathe, walk, run, quadruped-gallop, attack-strike, wave-emote, tail-wing-flow), pose individual bones by Euler degrees, solve multi-bone FABRIK IK to reach a 3D target point, or keyframe the active pose.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["generate-clip", "pose-bone", "solve-ik", "keyframe-pose", "reset-pose"] },
        preset: {
          type: "string",
          enum: ["idle-breathe", "walk", "run", "quadruped-gallop", "attack-strike", "wave-emote", "tail-wing-flow"],
        },
        durationSec: { type: "number", minimum: 0.2, maximum: 10 },
        fps: { type: "number", minimum: 6, maximum: 60 },
        boneNameOrId: { type: "string" },
        eulerDeg: { type: "array", items: { type: "number" }, description: "[rx, ry, rz] degrees" },
        targetWorld: { type: "array", items: { type: "number" }, description: "World [x, y, z] target for FABRIK IK" },
        chainLength: { type: "number", minimum: 1, maximum: 12 },
        timeSec: { type: "number", minimum: 0, maximum: 30 },
      },
      required: ["action"],
    },
    run: async (args) => {
      const st = useStudio3DStore.getState();
      const action = String(args.action);
      if (action === "reset-pose") {
        st.resetPose();
        return ok("Reset all bone pose overrides to rest pose.");
      }
      if (action === "generate-clip") {
        const preset = (args.preset as ProceduralAnimPreset3D) ?? "walk";
        st.generateClip(
          preset,
          typeof args.durationSec === "number" ? args.durationSec : 1.2,
          typeof args.fps === "number" ? args.fps : 24,
        );
        return ok(`Generated procedural animation clip "${preset}" on rig (${useStudio3DStore.getState().project.skeleton?.bones.length ?? 0} bones).`);
      }
      if (!st.project.skeleton) return err("No rig exists yet — call studio3d_build_rig first.");

      if (action === "pose-bone") {
        const bone = st.project.skeleton.bones.find(
          (b) => b.id === args.boneNameOrId || b.name.toLowerCase() === String(args.boneNameOrId ?? "").toLowerCase(),
        );
        if (!bone) return err(`Bone "${String(args.boneNameOrId)}" not found.`);
        const euler = asVec3(args.eulerDeg, [0, 0, 0]);
        st.setBonePoseEuler(bone.id, euler);
        return ok(`Posed bone "${bone.name}" to Euler [${euler.join(", ")}] deg.`);
      }
      if (action === "solve-ik") {
        const target = asVec3(args.targetWorld, [0.4, 1.1, 0.3]);
        st.solveIK(String(args.boneNameOrId ?? ""), target, typeof args.chainLength === "number" ? args.chainLength : 2);
        return ok(`Solved FABRIK IK for "${String(args.boneNameOrId)}" -> [${target.map((x) => x.toFixed(3)).join(", ")}].`);
      }
      if (action === "keyframe-pose") {
        const t = typeof args.timeSec === "number" ? args.timeSec : st.timeSec;
        st.keyframeCurrentPose(t);
        return ok(`Recorded pose keyframe at t=${t.toFixed(2)}s.`);
      }
      return err(`Unknown action "${action}"`);
    },
  },
  {
    name: "studio3d_render_and_export",
    description:
      "Export the 3D project as a standards-compliant binary .glb (with meshes, PBR textures, armature skins, vertex weights, and animation clips!), Wavefront .obj+.mtl, save to Raw Asset Vault, render a high-res PNG, OR bake an animation clip / turntable directly into an Oxel 2D Sprite frames document!",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", enum: ["glb-disk", "glb-vault", "obj-disk", "png-disk", "bake-to-2d-sprite"] },
        outputPath: { type: "string", description: "Absolute output path for *-disk targets" },
        width: { type: "number", minimum: 16, maximum: 1024 },
        height: { type: "number", minimum: 16, maximum: 1024 },
        frameCount: { type: "number", minimum: 1, maximum: 32, description: "Frames to bake when target='bake-to-2d-sprite' (default 8)" },
        clipName: { type: "string", description: "Clip name to bake (or omit for 360 turntable)" },
        yawDeg: { type: "number", minimum: -360, maximum: 360 },
        pitchDeg: { type: "number", minimum: -85, maximum: 85 },
      },
      required: ["target"],
    },
    run: async (args) => {
      try {
        const st = useStudio3DStore.getState();
        const proj = st.project;
        const target = String(args.target);

        if (target === "glb-vault") {
          const glb = exportGlbFromProject3D(proj);
          const fname = `${proj.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "model"}.glb`;
          const meta = await useVaultStore.getState().ingestBytes(fname, glb, ["studio3d", "rigged"]);
          return ok(`Saved rigged .glb "${meta.name}" (${(glb.byteLength / 1024).toFixed(1)} KB) to Raw Asset Vault (id=${meta.id}).`);
        }

        if (target === "glb-disk") {
          if (!native) return err("Writing to disk requires the desktop app.");
          const outPath = String(args.outputPath ?? "");
          if (!outPath) return err("outputPath is required.");
          const glb = exportGlbFromProject3D(proj);
          await writeFile(outPath, glb);
          return ok(`Exported binary .glb (${(glb.byteLength / 1024).toFixed(1)} KB) to ${outPath}`);
        }

        if (target === "obj-disk") {
          if (!native) return err("Writing to disk requires the desktop app.");
          const outPath = String(args.outputPath ?? "");
          if (!outPath) return err("outputPath is required.");
          const { obj, mtl } = exportObjFromProject3D(proj);
          await writeFile(outPath, obj);
          const mtlPath = joinPath(dirname(outPath), `${basename(outPath).replace(/\.obj$/i, "")}.mtl`);
          await writeFile(mtlPath, mtl);
          return ok(`Exported ${outPath} + ${mtlPath}`);
        }

        const W = typeof args.width === "number" ? Math.round(args.width) : target === "bake-to-2d-sprite" ? 64 : 512;
        const H = typeof args.height === "number" ? Math.round(args.height) : target === "bake-to-2d-sprite" ? 64 : 512;
        const cam = {
          ...proj.camera,
          ...(typeof args.yawDeg === "number" ? { yawDeg: args.yawDeg } : {}),
          ...(typeof args.pitchDeg === "number" ? { pitchDeg: args.pitchDeg } : {}),
        };

        if (target === "png-disk") {
          if (!native) return err("Writing to disk requires the desktop app.");
          const outPath = String(args.outputPath ?? "");
          if (!outPath) return err("outputPath is required.");
          const img = renderProject3D(proj, W, H, { cameraOverride: cam, transparentBackground: true, showOverlays: false });
          await writeFile(outPath, encodePng(img));
          return ok(`Rendered ${W}x${H} PNG to ${outPath}`);
        }

        if (target === "bake-to-2d-sprite") {
          const frameCount = typeof args.frameCount === "number" ? Math.max(1, Math.min(32, Math.round(args.frameCount))) : 8;
          const clip =
            typeof args.clipName === "string"
              ? proj.animations.find((a) => a.name === args.clipName) ?? null
              : proj.animations.find((a) => a.id === st.activeClipId) ?? null;

          const ses = newDocument();
          const firstFid = newId("frm");
          ses.dispatch({
            t: "sprite.create",
            width: W,
            height: H,
            colorMode: "rgba",
            palette: [0, 0xffffffff],
            frameId: firstFid,
          });
          const layer = makeLayer(`3D ${proj.name}`, "base");
          ses.dispatch({ t: "layer.add", layer, index: 0 });

          const frameIds = [firstFid];
          for (let i = 1; i < frameCount; i++) {
            const fid = newId("frm");
            frameIds.push(fid);
            ses.dispatch({ t: "frame.add", frame: { id: fid, durationMs: 100 }, index: i });
          }

          for (let i = 0; i < frameCount; i++) {
            const u = i / frameCount;
            const frameCam = clip ? cam : { ...cam, yawDeg: cam.yawDeg + u * 360 };
            const tSec = clip ? u * clip.durationSec : 0;
            const rendered = renderProject3D(proj, W, H, {
              cameraOverride: frameCam,
              clip,
              timeSec: tSec,
              transparentBackground: true,
              showOverlays: false,
            });
            const packed = new Uint32Array(W * H);
            for (let p = 0; p < W * H; p++) {
              const a = rendered.data[p * 4 + 3]!;
              packed[p] =
                a === 0
                  ? 0
                  : (((rendered.data[p * 4]! << 24) |
                      (rendered.data[p * 4 + 1]! << 16) |
                      (rendered.data[p * 4 + 2]! << 8) |
                      a) >>>
                    0);
            }
            ses.dispatch({
              t: "cel.patch",
              layerId: layer.id,
              frameId: frameIds[i]!,
              region: { x: 0, y: 0, w: W, h: H },
              data: encodePixels(packed),
            });
          }

          if (frameCount > 1) {
            ses.dispatch({
              t: "tag.set",
              tag: {
                id: newId("tag"),
                name: clip ? clip.name : "turntable",
                from: 0,
                to: frameCount - 1,
                direction: "forward",
              },
            });
          }

          useStore.getState().set({ zoom: fitZoom(W, H) });
          return ok(`Baked ${frameCount} 3D frame(s) (${W}x${H} RGBA, tag="${clip ? clip.name : "turntable"}") into 2D Sprite Editor!`);
        }

        return err(`Unsupported target "${target}"`);
      } catch (e) {
        return err(`studio3d_render_and_export failed: ${String(e)}`);
      }
    },
  },
];
