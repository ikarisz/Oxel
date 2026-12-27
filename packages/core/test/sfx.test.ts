import { describe, expect, it } from "vitest";
import { encodeWav, SFX_PRESETS, synthesizeSfx, type SfxPresetName } from "../src/index";

describe("Retro SFX Synthesizer & WAV Encoder", () => {
  it("synthesizes all 7 presets within [-1, 1] without NaN", () => {
    const names = Object.keys(SFX_PRESETS) as SfxPresetName[];
    expect(names).toHaveLength(7);
    for (const name of names) {
      const samples = synthesizeSfx(SFX_PRESETS[name], 22050);
      expect(samples.length).toBeGreaterThan(500);
      for (let i = 0; i < samples.length; i++) {
        expect(Number.isFinite(samples[i]!)).toBe(true);
        expect(samples[i]!).toBeGreaterThanOrEqual(-1);
        expect(samples[i]!).toBeLessThanOrEqual(1);
      }
    }
  });

  it("encodes a valid 16-bit mono RIFF/WAVE header and payload", () => {
    const samples = synthesizeSfx(SFX_PRESETS.coin, 22050);
    const wav = encodeWav(samples, 22050);
    expect(wav.byteLength).toBe(44 + samples.length * 2);
    const tag = String.fromCharCode(wav[0]!, wav[1]!, wav[2]!, wav[3]!);
    const fmt = String.fromCharCode(wav[8]!, wav[9]!, wav[10]!, wav[11]!);
    expect(tag).toBe("RIFF");
    expect(fmt).toBe("WAVE");
  });
});
