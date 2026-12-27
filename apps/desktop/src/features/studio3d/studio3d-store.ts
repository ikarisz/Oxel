import {
  autoSuggestMarkers3D,
  buildRigFromMarkers3D,
  composite,
  computeMeshesBounds3D,
  createDefaultMaterial3D,
  createEmptyProject3D,
  createPrimitive3D,
  createStarterProject3D,
  decimateLowPoly3D,
  deformMesh3D,
  extrudeFaces3D,
  generateProceduralClip3D,
  importAuto3D,
  mergeMeshes3D,
  newId,
  quatFromEulerDeg3D,
  sculptMesh3D,
  solveChainFABRIK3D,
  subdivideMesh3D,
  unwrapMeshUV3D,
  type MarkerRole3D,
  type MaterialShader3D,
  type MeshObject3D,
  type PrimitiveKind3D,
  type PrimitiveOptions3D,
  type ProceduralAnimPreset3D,
  type Project3D,
  type RigArchetype3D,
  type SculptBrushKind3D,
  type SculptStroke3D,
  type SemanticMarker3D,
  type StarterTemplate3D,
  type Vec3_3D,
} from "@oxel/core";
import { create } from "zustand";
import { useStore } from "../../store";

export type Studio3DSubMode = "model" | "sculpt" | "rig" | "material" | "animate" | "render";

function cloneProject3D(p: Project3D): Project3D {
  return {
    ...p,
    meshes: p.meshes.map((m) => ({
      ...m,
      positions: new Float32Array(m.positions),
      normals: new Float32Array(m.normals),
      uvs: new Float32Array(m.uvs),
      ...(m.colors ? { colors: new Float32Array(m.colors) } : {}),
      indices: new Uint32Array(m.indices),
      ...(m.joints ? { joints: new Uint16Array(m.joints) } : {}),
      ...(m.weights ? { weights: new Float32Array(m.weights) } : {}),
      transform: {
        translation: [...m.transform.translation],
        rotation: [...m.transform.rotation],
        scale: [...m.transform.scale],
      },
    })),
    materials: p.materials.map((mat) => ({
      ...mat,
      baseColor: [...mat.baseColor],
      emissive: [...mat.emissive],
      rimColor: [...mat.rimColor],
      outlineColor: [...mat.outlineColor],
      uvTiling: [...mat.uvTiling],
      uvOffset: [...mat.uvOffset],
      secondaryPatternColor: [...mat.secondaryPatternColor],
    })),
    markers: p.markers.map((mk) => ({
      ...mk,
      position: [...mk.position],
      ...(mk.bendAxis ? { bendAxis: [...mk.bendAxis] } : {}),
    })),
    skeleton: p.skeleton
      ? {
          name: p.skeleton.name,
          bones: p.skeleton.bones.map((b) => ({
            ...b,
            head: [...b.head],
            tail: [...b.tail],
            restLocal: {
              translation: [...b.restLocal.translation],
              rotation: [...b.restLocal.rotation],
              scale: [...b.restLocal.scale],
            },
            inverseBindMatrix: new Float32Array(b.inverseBindMatrix),
          })),
        }
      : null,
    animations: p.animations.map((a) => ({
      ...a,
      tracks: a.tracks.map((t) => ({
        ...t,
        keyframes: t.keyframes.map((k) => ({
          ...k,
          ...(k.translation ? { translation: [...k.translation] } : {}),
          ...(k.rotationQuat ? { rotationQuat: [...k.rotationQuat] } : {}),
          ...(k.scale ? { scale: [...k.scale] } : {}),
        })),
      })),
    })),
    poseEulerDeg: Object.fromEntries(Object.entries(p.poseEulerDeg).map(([k, v]) => [k, [...v] as Vec3_3D])),
    poseTranslation: Object.fromEntries(Object.entries(p.poseTranslation).map(([k, v]) => [k, [...v] as Vec3_3D])),
    camera: { ...p.camera, target: [...p.camera.target] },
    environment: {
      ...p.environment,
      keyLightColor: [...p.environment.keyLightColor],
      skyAmbientColor: [...p.environment.skyAmbientColor],
      groundAmbientColor: [...p.environment.groundAmbientColor],
      backgroundColor: [...p.environment.backgroundColor],
    },
  };
}

export interface Studio3DState {
  project: Project3D;
  undoStack: Project3D[];
  redoStack: Project3D[];
  subMode: Studio3DSubMode;
  selectedMeshId: string | null;
  selectedMaterialId: string | null;
  selectedMarkerId: string | null;
  selectedBoneId: string | null;
  activeClipId: string | null;
  timeSec: number;
  playing: boolean;
  sculptBrush: SculptBrushKind3D;
  sculptRadius: number;
  sculptStrength: number;
  sculptFalloff: "smooth" | "sharp" | "constant";
  sculptSymmetryX: boolean;
  markerDraftRole: MarkerRole3D;
  markerDraftName: string;
  markerDraftNote: string;
  markerDraftMirrorX: boolean;
  markerDraftSegments: number;

  setUi(patch: Partial<Pick<
    Studio3DState,
    | "subMode"
    | "selectedMeshId"
    | "selectedMaterialId"
    | "selectedMarkerId"
    | "selectedBoneId"
    | "activeClipId"
    | "timeSec"
    | "playing"
    | "sculptBrush"
    | "sculptRadius"
    | "sculptStrength"
    | "sculptFalloff"
    | "sculptSymmetryX"
    | "markerDraftRole"
    | "markerDraftName"
    | "markerDraftNote"
    | "markerDraftMirrorX"
    | "markerDraftSegments"
  >>): void;

  mutateProject(fn: (proj: Project3D) => Project3D, recordUndo?: boolean): void;
  undo(): void;
  redo(): void;

  newEmptyScene(name?: string): void;
  loadStarter(template: StarterTemplate3D): void;
  importModelBytes(bytes: Uint8Array, filename: string, mtlText?: string): void;
  fitCamera(): void;

  addPrimitive(kind: PrimitiveKind3D, opts?: PrimitiveOptions3D): MeshObject3D;
  removeMesh(meshId: string): void;
  updateMesh(meshId: string, patch: Partial<MeshObject3D>): void;
  setMeshTransform(meshId: string, translation?: Vec3_3D, eulerDeg?: Vec3_3D, scale?: Vec3_3D): void;
  subdivideMesh(meshId: string, iterations?: number): void;
  decimateMesh(meshId: string, cellSize?: number): void;
  extrudeMeshFaces(meshId: string, faceIndices: number[], distance: number, insetScale?: number): void;
  deformMesh(meshId: string, op: Parameters<typeof deformMesh3D>[1]): void;
  mergeAllVisibleMeshes(name?: string): void;
  sculptStroke(meshId: string, stroke: SculptStroke3D, recordUndo?: boolean): void;
  unwrapUV(meshId: string, mode: "box" | "spherical" | "cylindrical" | "planar"): void;

  addMaterial(name?: string): MaterialShader3D;
  updateMaterial(matId: string, patch: Partial<MaterialShader3D>): void;
  syncActive2DSpriteToMaterial(matId: string): boolean;

  pinMarker(marker: Omit<SemanticMarker3D, "id"> & { id?: string }): SemanticMarker3D;
  updateMarker(markerId: string, patch: Partial<SemanticMarker3D>): void;
  removeMarker(markerId: string): void;
  clearMarkers(): void;
  suggestMarkers(archetype: RigArchetype3D): SemanticMarker3D[];
  buildRig(smoothPasses?: number): string;

  setBonePoseEuler(boneId: string, eulerDeg: Vec3_3D): void;
  solveIK(endBoneNameOrId: string, targetWorld: Vec3_3D, chainLength?: number): void;
  resetPose(): void;
  keyframeCurrentPose(timeSec?: number): void;
  generateClip(preset: ProceduralAnimPreset3D, durationSec?: number, fps?: number): void;
  removeClip(clipId: string): void;
}

const initialProject = createStarterProject3D("humanoid-hero");

export const useStudio3DStore = create<Studio3DState>((set, get) => ({
  project: initialProject,
  undoStack: [],
  redoStack: [],
  subMode: "model",
  selectedMeshId: initialProject.meshes[0]?.id ?? null,
  selectedMaterialId: initialProject.materials[0]?.id ?? null,
  selectedMarkerId: initialProject.markers[0]?.id ?? null,
  selectedBoneId: initialProject.skeleton?.bones[0]?.id ?? null,
  activeClipId: initialProject.animations[0]?.id ?? null,
  timeSec: 0,
  playing: false,
  sculptBrush: "draw",
  sculptRadius: 0.22,
  sculptStrength: 0.45,
  sculptFalloff: "smooth",
  sculptSymmetryX: true,
  markerDraftRole: "limb-hinge",
  markerDraftName: "joint.L",
  markerDraftNote: "Hinge joint bending along primary axis",
  markerDraftMirrorX: true,
  markerDraftSegments: 1,

  setUi(patch) {
    set((s) => {
      const nextBoneIdx =
        patch.selectedBoneId !== undefined && s.project.skeleton
          ? s.project.skeleton.bones.findIndex((b) => b.id === patch.selectedBoneId)
          : s.project.environment.activeBoneIndex;
      return {
        ...patch,
        ...(patch.selectedBoneId !== undefined
          ? {
              project: {
                ...s.project,
                environment: { ...s.project.environment, activeBoneIndex: nextBoneIdx },
              },
            }
          : {}),
      };
    });
  },

  mutateProject(fn, recordUndo = true) {
    set((s) => {
      const snapshot = recordUndo ? cloneProject3D(s.project) : null;
      const next = fn(cloneProject3D(s.project));
      return {
        project: next,
        undoStack: snapshot ? [...s.undoStack.slice(-19), snapshot] : s.undoStack,
        redoStack: recordUndo ? [] : s.redoStack,
      };
    });
  },

  undo() {
    set((s) => {
      if (s.undoStack.length === 0) return s;
      const prev = s.undoStack[s.undoStack.length - 1]!;
      return {
        project: prev,
        undoStack: s.undoStack.slice(0, -1),
        redoStack: [...s.redoStack, cloneProject3D(s.project)],
      };
    });
  },

  redo() {
    set((s) => {
      if (s.redoStack.length === 0) return s;
      const next = s.redoStack[s.redoStack.length - 1]!;
      return {
        project: next,
        undoStack: [...s.undoStack, cloneProject3D(s.project)],
        redoStack: s.redoStack.slice(0, -1),
      };
    });
  },

  newEmptyScene(name = "Untitled 3D") {
    const p = createEmptyProject3D(name);
    const box = createPrimitive3D("box", { name: "Base Block", materialId: p.materials[0]!.id, position: [0, 0.5, 0] });
    p.meshes.push(box);
    set({
      project: p,
      undoStack: [],
      redoStack: [],
      selectedMeshId: box.id,
      selectedMaterialId: p.materials[0]?.id ?? null,
      selectedMarkerId: null,
      selectedBoneId: null,
      activeClipId: null,
      timeSec: 0,
      playing: false,
    });
  },

  loadStarter(template) {
    const p = createStarterProject3D(template);
    set({
      project: p,
      undoStack: [],
      redoStack: [],
      selectedMeshId: p.meshes[0]?.id ?? null,
      selectedMaterialId: p.materials[0]?.id ?? null,
      selectedMarkerId: p.markers[0]?.id ?? null,
      selectedBoneId: p.skeleton?.bones[0]?.id ?? null,
      activeClipId: p.animations[0]?.id ?? null,
      timeSec: 0,
      playing: p.animations.length > 0,
    });
  },

  importModelBytes(bytes, filename, mtlText) {
    const p = importAuto3D(bytes, filename, mtlText);
    set({
      project: p,
      undoStack: [],
      redoStack: [],
      selectedMeshId: p.meshes[0]?.id ?? null,
      selectedMaterialId: p.materials[0]?.id ?? null,
      selectedMarkerId: p.markers[0]?.id ?? null,
      selectedBoneId: p.skeleton?.bones[0]?.id ?? null,
      activeClipId: p.animations[0]?.id ?? null,
      timeSec: 0,
      playing: p.animations.length > 0,
    });
  },

  fitCamera() {
    get().mutateProject((p) => {
      const b = computeMeshesBounds3D(p.meshes);
      p.camera.target = [...b.center];
      p.camera.distance = Math.max(0.9, b.radius * 2.5);
      p.camera.orthoScale = Math.max(0.3, Math.max(b.size[0], b.size[1], b.size[2]) * 0.68);
      return p;
    }, false);
  },

  addPrimitive(kind, opts = {}) {
    const st = get();
    const matId = opts.materialId ?? st.selectedMaterialId ?? st.project.materials[0]?.id ?? "default";
    const mesh = createPrimitive3D(kind, {
      ...opts,
      materialId: matId,
      position: opts.position ?? [0, 0.5, 0],
    });
    st.mutateProject((p) => {
      p.meshes.push(mesh);
      return p;
    });
    set({ selectedMeshId: mesh.id });
    return mesh;
  },

  removeMesh(meshId) {
    get().mutateProject((p) => {
      p.meshes = p.meshes.filter((m) => m.id !== meshId);
      return p;
    });
    const rem = get().project.meshes[0]?.id ?? null;
    if (get().selectedMeshId === meshId) set({ selectedMeshId: rem });
  },

  updateMesh(meshId, patch) {
    get().mutateProject((p) => {
      p.meshes = p.meshes.map((m) => (m.id === meshId ? { ...m, ...patch } : m));
      return p;
    });
  },

  setMeshTransform(meshId, translation, eulerDeg, scale) {
    get().mutateProject((p) => {
      p.meshes = p.meshes.map((m) => {
        if (m.id !== meshId) return m;
        return {
          ...m,
          transform: {
            translation: translation ?? m.transform.translation,
            rotation: eulerDeg ? quatFromEulerDeg3D(eulerDeg) : m.transform.rotation,
            scale: scale ?? m.transform.scale,
          },
        };
      });
      return p;
    });
  },

  subdivideMesh(meshId, iterations = 1) {
    get().mutateProject((p) => {
      p.meshes = p.meshes.map((m) => (m.id === meshId ? subdivideMesh3D(m, iterations) : m));
      return p;
    });
  },

  decimateMesh(meshId, cellSize = 0.08) {
    get().mutateProject((p) => {
      p.meshes = p.meshes.map((m) => (m.id === meshId ? decimateLowPoly3D(m, cellSize) : m));
      return p;
    });
  },

  extrudeMeshFaces(meshId, faceIndices, distance, insetScale = 0.85) {
    get().mutateProject((p) => {
      p.meshes = p.meshes.map((m) => (m.id === meshId ? extrudeFaces3D(m, faceIndices, distance, insetScale) : m));
      return p;
    });
  },

  deformMesh(meshId, op) {
    get().mutateProject((p) => {
      p.meshes = p.meshes.map((m) => (m.id === meshId ? deformMesh3D(m, op) : m));
      return p;
    });
  },

  mergeAllVisibleMeshes(name = "Merged Model") {
    get().mutateProject((p) => {
      const vis = p.meshes.filter((m) => m.visible);
      if (vis.length < 2) return p;
      const merged = mergeMeshes3D(vis, name);
      const hidden = p.meshes.filter((m) => !m.visible);
      p.meshes = [merged, ...hidden];
      return p;
    });
    set({ selectedMeshId: get().project.meshes[0]?.id ?? null });
  },

  sculptStroke(meshId, stroke, recordUndo = true) {
    get().mutateProject((p) => {
      p.meshes = p.meshes.map((m) => (m.id === meshId ? sculptMesh3D(m, stroke) : m));
      return p;
    }, recordUndo);
  },

  unwrapUV(meshId, mode) {
    get().mutateProject((p) => {
      p.meshes = p.meshes.map((m) => (m.id === meshId ? unwrapMeshUV3D(m, mode) : m));
      return p;
    });
  },

  addMaterial(name) {
    const m = createDefaultMaterial3D(name ?? `Material ${get().project.materials.length + 1}`);
    get().mutateProject((p) => {
      p.materials.push(m);
      return p;
    });
    set({ selectedMaterialId: m.id });
    return m;
  },

  updateMaterial(matId, patch) {
    get().mutateProject((p) => {
      p.materials = p.materials.map((m) => (m.id === matId ? { ...m, ...patch } : m));
      return p;
    });
  },

  syncActive2DSpriteToMaterial(matId) {
    const st2d = useStore.getState();
    const sp = st2d.session?.doc.sprite;
    const f = sp?.frames[st2d.frame] ?? sp?.frames[0];
    if (!sp || !f) return false;
    const img = composite(sp, f.id, { includeNonExportable: false });
    get().updateMaterial(matId, { albedoTexture: img, proceduralPattern: "none" });
    return true;
  },

  pinMarker(marker) {
    const id = marker.id ?? newId("mrk");
    const full: SemanticMarker3D = { ...marker, id };
    get().mutateProject((p) => {
      const existingIdx = p.markers.findIndex((x) => x.id === id || x.name.toLowerCase() === full.name.toLowerCase());
      if (existingIdx >= 0) {
        full.id = p.markers[existingIdx]!.id;
        p.markers[existingIdx] = full;
      } else {
        p.markers.push(full);
      }
      return p;
    });
    set({ selectedMarkerId: full.id });
    return full;
  },

  updateMarker(markerId, patch) {
    get().mutateProject((p) => {
      p.markers = p.markers.map((m) => (m.id === markerId ? { ...m, ...patch } : m));
      return p;
    });
  },

  removeMarker(markerId) {
    get().mutateProject((p) => {
      p.markers = p.markers.filter((m) => m.id !== markerId);
      return p;
    });
  },

  clearMarkers() {
    get().mutateProject((p) => {
      p.markers = [];
      return p;
    });
    set({ selectedMarkerId: null });
  },

  suggestMarkers(archetype) {
    let suggested: SemanticMarker3D[] = [];
    get().mutateProject((p) => {
      suggested = autoSuggestMarkers3D(p, archetype);
      p.markers = suggested;
      return p;
    });
    set({ selectedMarkerId: suggested[0]?.id ?? null });
    return suggested;
  },

  buildRig(smoothPasses = 3) {
    let summary = "";
    get().mutateProject((p) => {
      const built = buildRigFromMarkers3D(p, { smoothSkinPasses: smoothPasses });
      p.skeleton = built.skeleton;
      p.meshes = built.skinnedMeshes;
      p.poseEulerDeg = {};
      p.poseTranslation = {};
      summary = built.summary;
      return p;
    });
    const skel = get().project.skeleton;
    set({ selectedBoneId: skel?.bones[0]?.id ?? null });
    return summary;
  },

  setBonePoseEuler(boneId, eulerDeg) {
    get().mutateProject((p) => {
      p.poseEulerDeg[boneId] = eulerDeg;
      return p;
    }, false);
  },

  solveIK(endBoneNameOrId, targetWorld, chainLength = 2) {
    get().mutateProject((p) => {
      p.poseEulerDeg = solveChainFABRIK3D(p, endBoneNameOrId, targetWorld, chainLength);
      return p;
    });
  },

  resetPose() {
    get().mutateProject((p) => {
      p.poseEulerDeg = {};
      p.poseTranslation = {};
      return p;
    });
  },

  keyframeCurrentPose(atTimeSec) {
    const t = atTimeSec ?? get().timeSec;
    get().mutateProject((p) => {
      if (!p.skeleton) return p;
      let clip = p.animations.find((a) => a.id === get().activeClipId) ?? p.animations[0];
      if (!clip) {
        clip = {
          id: newId("clp"),
          name: "custom-pose",
          durationSec: Math.max(1.0, t + 0.5),
          fps: 24,
          loop: true,
          tracks: [],
        };
        p.animations.push(clip);
      }
      if (t > clip.durationSec) clip.durationSec = t;

      for (const [boneId, euler] of Object.entries(p.poseEulerDeg)) {
        const bone = p.skeleton.bones.find((b) => b.id === boneId);
        if (!bone) continue;
        let trk = clip.tracks.find((tr) => tr.boneId === boneId);
        if (!trk) {
          trk = { boneId, boneName: bone.name, keyframes: [] };
          clip.tracks.push(trk);
        }
        const q = quatFromEulerDeg3D(euler);
        const trans = p.poseTranslation[boneId];
        const existing = trk.keyframes.find((k) => Math.abs(k.time - t) < 0.01);
        if (existing) {
          existing.rotationQuat = q;
          if (trans) existing.translation = trans;
        } else {
          trk.keyframes.push({ time: t, rotationQuat: q, ...(trans ? { translation: trans } : {}) });
          trk.keyframes.sort((a, b) => a.time - b.time);
        }
      }
      return p;
    });
    if (!get().activeClipId) {
      set({ activeClipId: get().project.animations[0]?.id ?? null });
    }
  },

  generateClip(preset, durationSec = 1.2, fps = 24) {
    let newClipId: string | null = null;
    get().mutateProject((p) => {
      if (!p.skeleton) {
        const built = buildRigFromMarkers3D(p);
        p.skeleton = built.skeleton;
        p.meshes = built.skinnedMeshes;
      }
      const clip = generateProceduralClip3D(p.skeleton!, preset, durationSec, fps);
      const existingIdx = p.animations.findIndex((a) => a.name === clip.name);
      if (existingIdx >= 0) p.animations[existingIdx] = clip;
      else p.animations.push(clip);
      newClipId = clip.id;
      return p;
    });
    if (newClipId) set({ activeClipId: newClipId, timeSec: 0, playing: true });
  },

  removeClip(clipId) {
    get().mutateProject((p) => {
      p.animations = p.animations.filter((a) => a.id !== clipId);
      return p;
    });
    if (get().activeClipId === clipId) {
      set({ activeClipId: get().project.animations[0]?.id ?? null, playing: false });
    }
  },
}));
