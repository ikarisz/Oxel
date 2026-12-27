import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  autoSuggestMarkers3D,
  buildRigFromMarkers3D,
  createEmptyProject3D,
  createPrimitive3D,
  createStarterProject3D,
  decimateLowPoly3D,
  deformMesh3D,
  encodePng,
  evaluateSkeletonPose3D,
  exportGlbFromProject3D,
  exportObjFromProject3D,
  extrudeFaces3D,
  generateProceduralClip3D,
  importGlbToProject3D,
  importObjToProject3D,
  mergeMeshes3D,
  pickMeshSurface3D,
  renderAiInspectionSheet3D,
  renderProject3D,
  sculptMesh3D,
  solveChainFABRIK3D,
  subdivideMesh3D,
  unwrapMeshUV3D,
  type ShaderMode3D,
} from "../src/index";

const SAMPLES_DIR = path.resolve(__dirname, "../../../examples/local-3d-samples");

describe("3D Modeling, Sculpting, Semantic Auto-Rigging, Shaders & Real Local Assets", () => {
  it("models primitives -> low-poly -> high-poly subdivision & sculpting -> UV & game-engine shaders", () => {
    const proj = createEmptyProject3D("AI Sculpt Creature");
    const mat = proj.materials[0]!;
    const head = createPrimitive3D("icosphere", {
      name: "CreatureHead",
      materialId: mat.id,
      radius: 0.55,
      subdivisions: 2,
      position: [0, 1.0, 0],
    });
    const hornL = createPrimitive3D("tube", {
      name: "Horn.L",
      materialId: mat.id,
      path: [
        { pos: [0.22, 1.25, 0.05], radius: 0.1 },
        { pos: [0.42, 1.48, 0.12], radius: 0.06 },
        { pos: [0.35, 1.72, 0.25], radius: 0.015 },
      ],
    });
    const horns = deformMesh3D(hornL, { kind: "mirror-x" });
    const extruded = extrudeFaces3D(head, [0, 1], 0.12, 0.75);
    const highPoly = subdivideMesh3D(extruded, 1, 0.85);
    expect(highPoly.indices.length).toBe(extruded.indices.length * 4);

    // Symmetric sculpt brushes: draw brow ridge + crease + smooth
    const sculpted1 = sculptMesh3D(highPoly, {
      brush: "draw",
      center: [0.18, 1.15, 0.45],
      normal: [0, 0.2, 1],
      radius: 0.28,
      strength: 0.65,
      falloff: "smooth",
      symmetryX: true,
    });
    const sculpted2 = sculptMesh3D(sculpted1, {
      brush: "crease",
      center: [0, 0.92, 0.52],
      normal: [0, 0, 1],
      radius: 0.2,
      strength: 0.5,
      falloff: "sharp",
      symmetryX: false,
    });
    const merged = unwrapMeshUV3D(mergeMeshes3D([sculpted2, horns], "SculptedBust"), "box");
    proj.meshes.push(merged);

    // Low-poly decimation check
    const lowPoly = decimateLowPoly3D(merged, 0.12);
    expect(lowPoly.positions.length).toBeLessThan(merged.positions.length);

    // Verify all 8 game-engine shader modes render non-empty pixels without NaN
    const shaders: ShaderMode3D[] = [
      "pbr",
      "toon",
      "matcap-clay",
      "ps1-retro",
      "fresnel-holo",
      "unlit",
      "normal-debug",
      "weight-heatmap",
    ];
    mat.proceduralPattern = "scales";
    for (const sh of shaders) {
      mat.shader = sh;
      const img = renderProject3D(proj, 96, 96);
      let nonBg = 0;
      for (let i = 0; i < img.width * img.height; i++) {
        if (img.data[i * 4]! > 35 || img.data[i * 4 + 1]! > 35 || img.data[i * 4 + 2]! > 45) nonBg++;
      }
      expect(nonBg).toBeGreaterThan(200);
    }

    // Verify surface raycast hits center of model
    proj.camera.target = [0, 1.1, 0];
    proj.camera.distance = 2.4;
    const hit = pickMeshSurface3D(proj, 0.5, 0.55);
    expect(hit).not.toBeNull();
  });

  it("pins delicate semantic markers, auto-rigs, animates, solves IK, and round-trips .glb on real local PC assets", () => {
    // 1. Test starter templates & AI 4-panel inspection sheet
    const wyrm = createStarterProject3D("dragon-wyrm");
    expect(wyrm.skeleton).not.toBeNull();
    expect(wyrm.skeleton!.bones.length).toBeGreaterThanOrEqual(14);
    const { sheet: wyrmSheet, diagnostics: wyrmDiag } = renderAiInspectionSheet3D(wyrm, 160, wyrm.animations[0], 0.35);
    expect(wyrmSheet.width).toBe(322);
    expect(wyrmDiag.unskinnedMeshCount).toBe(0);
    expect(wyrmDiag.warnings).toEqual([]);

    if (!fs.existsSync(SAMPLES_DIR)) return;
    fs.writeFileSync(path.join(SAMPLES_DIR, "ai-inspect-dragon-wyrm.png"), encodePng(wyrmSheet));

    // 2. Load real local unrigged astronaut_explorer.glb -> pin semantic landmarks (incl. 3-bone fingers) -> build rig -> animate -> IK -> export .glb!
    const astroPath = path.join(SAMPLES_DIR, "astronaut_explorer.glb");
    if (fs.existsSync(astroPath)) {
      const astroProj = importGlbToProject3D(new Uint8Array(fs.readFileSync(astroPath)), "astronaut_explorer.glb");
      expect(astroProj.meshes.length).toBeGreaterThanOrEqual(6);

      // AI suggests biped markers + upgrades fingers.L to 3 delicate phalanx bones!
      astroProj.markers = autoSuggestMarkers3D(astroProj, "biped").map((m) =>
        m.name === "fingers.L" ? { ...m, chainSegments: 3, falloffRadius: 0.4 } : m,
      );
      const built = buildRigFromMarkers3D(astroProj, { smoothSkinPasses: 3 });
      astroProj.skeleton = built.skeleton;
      astroProj.meshes = built.skinnedMeshes;

      // Expect 20+ bones (pelvis, 2 spine, neck, head, jaw, L+R shoulder/elbow/wrist + 3x2 finger bones + L+R hip/knee/ankle/toe!)
      expect(built.skeleton.bones.length).toBeGreaterThanOrEqual(22);

      // Verify smooth vertex weights sum to 1.0 on every vertex
      for (const m of astroProj.meshes) {
        expect(m.weights).toBeDefined();
        const vc = m.positions.length / 3;
        for (let v = 0; v < vc; v++) {
          const s = m.weights![v * 4]! + m.weights![v * 4 + 1]! + m.weights![v * 4 + 2]! + m.weights![v * 4 + 3]!;
          expect(s).toBeCloseTo(1.0, 4);
        }
      }

      // Generate walk & wave clips + test FABRIK IK on wrist.L
      const walkClip = generateProceduralClip3D(built.skeleton, "walk", 1.1, 24);
      const waveClip = generateProceduralClip3D(built.skeleton, "wave-emote", 1.4, 24);
      astroProj.animations.push(walkClip, waveClip);

      // Test FABRIK IK separately, then clear pose override so clean waveClip pose renders in AI inspection sheet
      const solvedPose = solveChainFABRIK3D(astroProj, "wrist.L", [0.45, 1.35, 0.35], 2);
      expect(Object.keys(solvedPose).length).toBeGreaterThan(0);
      astroProj.poseEulerDeg = {};
      const posedEval = evaluateSkeletonPose3D(astroProj, walkClip, 0.25);
      expect(posedEval).not.toBeNull();

      // Switch shader to game-engine Toon with outline and render AI inspection sheet
      for (const mat of astroProj.materials) {
        mat.shader = "toon";
        mat.toonSteps = 4;
        mat.outlineWidth = 1.5;
      }
      const { sheet: astroSheet, diagnostics: astroDiag } = renderAiInspectionSheet3D(astroProj, 180, waveClip, 0.35);
      expect(astroDiag.boneCount).toBe(built.skeleton.bones.length);
      expect(astroDiag.unskinnedMeshCount).toBe(0);
      fs.writeFileSync(path.join(SAMPLES_DIR, "ai-inspect-astronaut-rigged.png"), encodePng(astroSheet));

      // Export binary .glb with full skins + weights + animations and re-import to verify round-trip!
      const glbOut = exportGlbFromProject3D(astroProj);
      fs.writeFileSync(path.join(SAMPLES_DIR, "astronaut-oxel-rigged.glb"), glbOut);
      const reimported = importGlbToProject3D(glbOut, "astronaut-oxel-rigged.glb");
      expect(reimported.meshes.length).toBe(astroProj.meshes.length);
      expect(reimported.skeleton?.bones.length).toBe(astroProj.skeleton.bones.length);
      expect(reimported.animations.length).toBe(2);
    }

    // 3. Load real Blender-rigged MegicDonk h-cat.glb & b-dragon.glb + Modular Village OBJ+MTL
    const catPath = path.join(SAMPLES_DIR, "h-cat.glb");
    if (fs.existsSync(catPath)) {
      const catProj = importGlbToProject3D(new Uint8Array(fs.readFileSync(catPath)), "h-cat.glb");
      expect(catProj.meshes.length).toBeGreaterThanOrEqual(1);
      expect(catProj.skeleton?.bones.length).toBeGreaterThanOrEqual(8);
      expect(catProj.animations.length).toBeGreaterThanOrEqual(5);
      const runClip = catProj.animations.find((a) => /run/i.test(a.name)) ?? catProj.animations[0]!;
      const { sheet } = renderAiInspectionSheet3D(catProj, 160, runClip, 0.2);
      fs.writeFileSync(path.join(SAMPLES_DIR, "ai-inspect-megicdonk-hcat.png"), encodePng(sheet));
    }

    const canopyObjPath = path.join(SAMPLES_DIR, "Canopy_Full.obj");
    const canopyMtlPath = path.join(SAMPLES_DIR, "Materials_Modular_Village.mtl");
    if (fs.existsSync(canopyObjPath)) {
      const objText = fs.readFileSync(canopyObjPath, "utf-8");
      const mtlText = fs.existsSync(canopyMtlPath) ? fs.readFileSync(canopyMtlPath, "utf-8") : undefined;
      const villageProj = importObjToProject3D(objText, "Canopy_Full.obj", mtlText);
      expect(villageProj.meshes.length).toBeGreaterThanOrEqual(1);
      const exportedObj = exportObjFromProject3D(villageProj);
      expect(exportedObj.obj).toContain("v ");
      expect(exportedObj.mtl).toContain("newmtl ");
    }
  });
});
