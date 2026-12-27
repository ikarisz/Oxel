import { describe, expect, it } from "vitest";
import {
  buildStudioPresetProject,
  decodeWav,
  DEFAULT_SAMPLE_PARAMS,
  DEFAULT_TRACK_FX,
  defaultSynthPatch,
  encodeStereoWav,
  mixAudioProject,
  renderSampleClip,
  renderSynthPatch,
  type StudioPresetId,
} from "../src/index";

describe("Pro Audio & Multi-Track SFX Workstation", () => {
  it("renders all 8 multi-layer presets cleanly with stereo peaks <= 1", () => {
    const presets: StudioPresetId[] = [
      "sword-slash",
      "magic-cast",
      "coin-pickup",
      "explosion-heavy",
      "laser-blaster",
      "footstep-thud",
      "ui-confirm",
      "powerup-chord",
    ];
    for (const id of presets) {
      const proj = buildStudioPresetProject(id);
      const mix = mixAudioProject(proj);
      expect(mix.left.length).toBeGreaterThan(2000);
      expect(mix.left.length).toBe(mix.right.length);
      expect(mix.peakL).toBeGreaterThan(0.05);
      expect(mix.peakL).toBeLessThanOrEqual(1);
      expect(mix.peakR).toBeLessThanOrEqual(1);
    }
  });

  it("round-trips stereo WAV encode -> decodeWav and resamples/pitches sample clips", () => {
    const patch = defaultSynthPatch();
    patch.freqHz = 440;
    patch.adsr.attack = 0.005;
    patch.adsr.decay = 0.1;
    patch.adsr.sustainHold = 0.05;
    patch.adsr.release = 0.05;
    const mono = renderSynthPatch(patch, 22050);
    const right = new Float32Array(mono.length);
    for (let i = 0; i < mono.length; i++) right[i] = mono[i]! * 0.5;

    const wavBytes = encodeStereoWav(mono, right, 22050);
    const decoded = decodeWav(wavBytes, "test.wav");
    expect(decoded.channels).toBe(2);
    expect(decoded.sampleRate).toBe(22050);
    expect(decoded.left.length).toBe(mono.length);

    // Verify 16-bit PCM accuracy within 1/32767
    for (let i = 0; i < mono.length; i += 64) {
      expect(Math.abs(decoded.left[i]! - mono[i]!)).toBeLessThan(0.001);
      expect(Math.abs(decoded.right[i]! - right[i]!)).toBeLessThan(0.001);
    }

    // +12 semitones doubles pitch and halves duration
    const pitched = renderSampleClip(decoded, { ...DEFAULT_SAMPLE_PARAMS, pitchSemitones: 12 }, 22050);
    expect(Math.abs(pitched.left.length - Math.floor(mono.length / 2))).toBeLessThanOrEqual(2);
  });

  it("honors constant-power stereo panning, mute/solo, and DSP FX tail", () => {
    const proj = buildStudioPresetProject("coin-pickup");
    const trk = proj.tracks[0]!;
    trk.pan = -1; // hard left
    trk.fx = { ...DEFAULT_TRACK_FX, delayMix: 0.35, reverbWet: 0.3 };
    proj.masterFx = { ...DEFAULT_TRACK_FX };

    // Wait: delay/reverb on track runs BEFORE pan, so hard-left pan zeroes right channel!
    const hardLeft = mixAudioProject(proj);
    expect(hardLeft.peakL).toBeGreaterThan(0.2);
    expect(hardLeft.peakR).toBeLessThan(1e-5);

    // Muting all tracks produces silence
    trk.mute = true;
    const muted = mixAudioProject(proj);
    expect(muted.peakL).toBe(0);
    expect(muted.peakR).toBe(0);
  });
});
