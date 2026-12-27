import {
  applyCommand,
  emptyDocument,
  encodePng,
  encodePxl,
  encodeStereoWav,
  makeLayer,
} from "@oxel/core";
import { describe, expect, it } from "vitest";
import { audioMcpTools } from "../audio/mcp-tools";
import { createBrushOxcel, encodeOxcel } from "../brushes/oxcel-format";
import { DEFAULT_BRUSHES } from "../brushes/default-brushes";
import { pipelineMcpTools } from "../pipeline/mcp-tools";
import { vaultMcpTools } from "./mcp-tools";
import { classifyRawAsset, useVaultStore } from "./vault-store";

function makeTinyPxlBytes(): Uint8Array {
  const doc = emptyDocument("doc_vlt");
  const pal = [0, 0xff0000ff, 0x00ff00ff];
  applyCommand(doc, { t: "sprite.create", width: 8, height: 8, colorMode: "indexed", palette: pal, frameId: "f0" });
  const lyr = makeLayer("base");
  applyCommand(doc, { t: "layer.add", layer: lyr, index: 0 });
  return encodePxl(doc);
}

describe("Raw Asset Vault Classifier & AI MCP Integration", () => {
  it("classifies .pxl, PNG, WAV, OBJ, .oxcel, Tiled .tmj, WOFF2, shader, and raw files accurately", () => {
    const pxl = classifyRawAsset("hero.pxl", makeTinyPxlBytes());
    expect(pxl.category).toBe("sprite-pxl");
    expect(pxl.width).toBe(8);

    const pngBytes = encodePng({ width: 4, height: 4, data: new Uint8ClampedArray(4 * 4 * 4).fill(255) });
    const png = classifyRawAsset("icon.png", pngBytes);
    expect(png.category).toBe("image");
    expect(png.width).toBe(4);

    const wavBytes = encodeStereoWav(new Float32Array(2205), new Float32Array(2205), 22050);
    const wav = classifyRawAsset("hit.wav", wavBytes);
    expect(wav.category).toBe("audio");
    expect(wav.channels).toBe(2);
    expect(wav.durationSec).toBeCloseTo(0.1, 2);

    const objText = "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";
    const obj = classifyRawAsset("mesh.obj", new TextEncoder().encode(objText));
    expect(obj.category).toBe("model-3d");
    expect(obj.triangleCount).toBe(1);

    const oxcelBytes = encodeOxcel(createBrushOxcel(DEFAULT_BRUSHES[0]!));
    const ox = classifyRawAsset("pen.oxcel", oxcelBytes);
    expect(ox.category).toBe("brush-plugin");

    const tmj = classifyRawAsset("level1.tmj", new TextEncoder().encode('{"tiledversion":"1.10"}'));
    expect(tmj.category).toBe("tilemap-data");

    const woff2 = classifyRawAsset("pixel.woff2", new TextEncoder().encode("wOF2xxxx"));
    expect(woff2.category).toBe("font");

    const shader = classifyRawAsset("crt.wgsl", new TextEncoder().encode("@fragment fn main() {}"));
    expect(shader.category).toBe("shader-script");

    const other = classifyRawAsset("notes.unknown", new Uint8Array([1, 2, 3, 4]));
    expect(other.category).toBe("other");
  });

  it("lets AI list vault items, mix vault audio with synth layers, and pack vault sprites into an atlas via MCP", async () => {
    const vs = useVaultStore.getState();
    const wavBytes = encodeStereoWav(new Float32Array(4410).fill(0.25), new Float32Array(4410).fill(0.25), 44100);
    const vAudio = await vs.ingestBytes("impact-raw.wav", wavBytes, ["combat"]);
    const vSprite1 = await vs.ingestBytes("slime.pxl", makeTinyPxlBytes());
    const vSprite2 = await vs.ingestBytes("gem.png", encodePng({ width: 6, height: 6, data: new Uint8ClampedArray(6 * 6 * 4).fill(200) }));

    // 1. AI queries vault_list
    const listTool = vaultMcpTools.find((t) => t.name === "vault_list")!;
    const listRes = await listTool.run({ category: "audio" });
    expect(listRes.isError).toBeFalsy();
    expect((listRes.content[0] as { text: string }).text).toContain("impact-raw.wav");

    // 2. AI mixes vault sample + custom FM synth layer and renders WAV back to vault
    const addSample = audioMcpTools.find((t) => t.name === "audio_add_sample_track")!;
    const addSynth = audioMcpTools.find((t) => t.name === "audio_add_synth_track")!;
    const renderWav = audioMcpTools.find((t) => t.name === "audio_render_wav")!;

    const sRes = await addSample.run({ vaultId: vAudio.id, pitchSemitones: -4, gain: 0.9 });
    expect(sRes.isError).toBeFalsy();
    const synRes = await addSynth.run({ name: "Sub Boom", oscAWave: "sine", freqHz: 110, endFreqHz: 38, reverbWet: 0.25 });
    expect(synRes.isError).toBeFalsy();
    const wRes = await renderWav.run({ saveToVault: true, vaultName: "layered-boss-hit.wav" });
    expect(wRes.isError).toBeFalsy();
    expect(useVaultStore.getState().items.some((i) => i.name === "layered-boss-hit.wav")).toBe(true);

    // 3. AI packs multiple vault sprites into a Phaser atlas
    const packTool = pipelineMcpTools.find((t) => t.name === "atlas_pack")!;
    const pRes = await packTool.run({
      includeOpenSprite: false,
      vaultIds: [vSprite1.id, vSprite2.id],
      engine: "phaser",
      saveToVault: true,
    });
    expect(pRes.isError).toBeFalsy();
    expect((pRes.content[0] as { text: string }).text).toContain("Packed 2 frame(s)");
  });
});
