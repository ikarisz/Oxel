export type StudioWave =
  | "sine"
  | "triangle"
  | "sawtooth"
  | "square"
  | "pulse"
  | "white-noise"
  | "pink-noise"
  | "bit-noise";

export type FilterKind = "off" | "lowpass" | "highpass" | "bandpass" | "notch";
export type LfoTarget = "none" | "pitch" | "filter" | "amp";

export interface TrackAdsr {
  attack: number;       // 0..2s
  hold: number;         // 0..1s
  decay: number;        // 0.005..2s
  sustainLevel: number; // 0..1
  release: number;      // 0.005..2s
  sustainHold: number;  // 0..3s duration held at sustain before release
  curve: number;        // 0.3..3 (1 = linear, >1 exponential punch)
}

export interface TrackFilter {
  type: FilterKind;
  cutoffHz: number;     // 40..18000
  q: number;            // 0.5..12
  envAmountHz: number;  // -8000..8000
  envDecay: number;     // 0.01..2s
}

export interface TrackLfo {
  target: LfoTarget;
  waveform: "sine" | "triangle" | "square";
  rateHz: number;       // 0.2..40
  depth: number;        // 0..1
}

export interface TrackFx {
  drive: number;         // 0..1 (soft-clip saturation)
  bitDepth: number;      // 2..16 (16 = clean)
  downsample: number;    // 1..32 (1 = clean)
  delaySec: number;      // 0..0.8s
  delayFeedback: number; // 0..0.85
  delayMix: number;      // 0..0.8
  reverbRoom: number;    // 0..0.95
  reverbWet: number;     // 0..0.8
  lowDb: number;         // -18..18
  midDb: number;         // -18..18
  highDb: number;        // -18..18
}

export interface SynthPatch {
  oscAWave: StudioWave;
  oscADuty: number;      // 0.1..0.9 (for pulse/square)
  oscBWave: StudioWave;
  oscBMix: number;       // 0..1
  oscBDetuneCents: number; // -2400..2400
  fmAmount: number;      // 0..1000 Hz FM modulation from Osc B -> Osc A
  freqHz: number;        // 30..4000
  endFreqHz: number;     // 0 = disabled, >0 exponential/linear target freq
  pitchEnvDecay: number; // 0.01..1.5s
  slideHzPerSec: number; // -3000..3000
  arpeggioSemitones: number[]; // e.g. [0, 4, 7, 12]
  arpeggioRateHz: number; // 4..60
  adsr: TrackAdsr;
  filter: TrackFilter;
  lfo: TrackLfo;
}

export interface DecodedAudioSample {
  name: string;
  sampleRate: number;
  channels: number;
  left: Float32Array;
  right: Float32Array;
  durationSec: number;
  vaultId?: string;
}

export interface SampleClipParams {
  trimStartSec: number;
  trimEndSec: number;    // 0 = full sample end
  pitchSemitones: number; // -24..24
  reverse: boolean;
  fadeInSec: number;
  fadeOutSec: number;
}

export interface AudioTrack {
  id: string;
  name: string;
  kind: "synth" | "sample";
  startTimeSec: number;  // 0..10s timeline offset
  gain: number;          // 0..1.5
  pan: number;           // -1 (L) .. +1 (R)
  mute: boolean;
  solo: boolean;
  fx: TrackFx;
  synth?: SynthPatch;
  sample?: DecodedAudioSample;
  sampleParams?: SampleClipParams;
}

export interface AudioProject {
  name: string;
  sampleRate: number;    // default 44100
  masterGain: number;    // 0..1.5
  masterFx: TrackFx;
  tracks: AudioTrack[];
}

export interface MixedAudioResult {
  sampleRate: number;
  left: Float32Array;
  right: Float32Array;
  durationSec: number;
  peakL: number;
  peakR: number;
}

export const DEFAULT_TRACK_FX: TrackFx = {
  drive: 0,
  bitDepth: 16,
  downsample: 1,
  delaySec: 0.16,
  delayFeedback: 0.3,
  delayMix: 0,
  reverbRoom: 0.55,
  reverbWet: 0,
  lowDb: 0,
  midDb: 0,
  highDb: 0,
};

export const DEFAULT_SAMPLE_PARAMS: SampleClipParams = {
  trimStartSec: 0,
  trimEndSec: 0,
  pitchSemitones: 0,
  reverse: false,
  fadeInSec: 0.005,
  fadeOutSec: 0.01,
};

export function defaultSynthPatch(): SynthPatch {
  return {
    oscAWave: "sawtooth",
    oscADuty: 0.5,
    oscBWave: "square",
    oscBMix: 0.25,
    oscBDetuneCents: 7,
    fmAmount: 0,
    freqHz: 440,
    endFreqHz: 0,
    pitchEnvDecay: 0.18,
    slideHzPerSec: 0,
    arpeggioSemitones: [],
    arpeggioRateHz: 18,
    adsr: {
      attack: 0.006,
      hold: 0.02,
      decay: 0.14,
      sustainLevel: 0.45,
      sustainHold: 0.08,
      release: 0.16,
      curve: 1.4,
    },
    filter: {
      type: "lowpass",
      cutoffHz: 3800,
      q: 1.4,
      envAmountHz: 2400,
      envDecay: 0.16,
    },
    lfo: {
      target: "none",
      waveform: "sine",
      rateHz: 6,
      depth: 0.15,
    },
  };
}

export type StudioPresetId =
  | "sword-slash"
  | "magic-cast"
  | "coin-pickup"
  | "explosion-heavy"
  | "laser-blaster"
  | "footstep-thud"
  | "ui-confirm"
  | "powerup-chord";

/** Rich multi-layer DAW presets demonstrating real game sound design layering. */
export function buildStudioPresetProject(preset: StudioPresetId): AudioProject {
  const base = (name: string, tracks: AudioTrack[]): AudioProject => ({
    name,
    sampleRate: 44100,
    masterGain: 0.9,
    masterFx: { ...DEFAULT_TRACK_FX },
    tracks,
  });

  const mkSynth = (
    id: string,
    name: string,
    over: Partial<SynthPatch>,
    trackOver: Partial<Omit<AudioTrack, "synth" | "fx">> = {},
    fxOver: Partial<TrackFx> = {},
  ): AudioTrack => {
    const def = defaultSynthPatch();
    return {
      id,
      name,
      kind: "synth",
      startTimeSec: 0,
      gain: 0.75,
      pan: 0,
      mute: false,
      solo: false,
      ...trackOver,
      fx: { ...DEFAULT_TRACK_FX, ...fxOver },
      synth: {
        ...def,
        ...over,
        adsr: { ...def.adsr, ...(over.adsr ?? {}) },
        filter: { ...def.filter, ...(over.filter ?? {}) },
        lfo: { ...def.lfo, ...(over.lfo ?? {}) },
      },
    };
  };

  switch (preset) {
    case "sword-slash":
      return base("Sword Slash + Metallic Ring", [
        mkSynth(
          "trk_whoosh",
          "Air Whoosh",
          {
            oscAWave: "pink-noise",
            oscBMix: 0,
            freqHz: 600,
            adsr: { attack: 0.015, hold: 0.02, decay: 0.14, sustainLevel: 0.1, sustainHold: 0.02, release: 0.12, curve: 1.5 },
            filter: { type: "bandpass", cutoffHz: 1400, q: 2.8, envAmountHz: 2600, envDecay: 0.14 },
          },
          { gain: 0.85, pan: -0.15 },
          { drive: 0.2, reverbRoom: 0.4, reverbWet: 0.18 },
        ),
        mkSynth(
          "trk_blade",
          "Steel Shing (FM)",
          {
            oscAWave: "sine",
            oscBWave: "sine",
            oscBMix: 0.35,
            oscBDetuneCents: 1902,
            fmAmount: 820,
            freqHz: 1680,
            endFreqHz: 1320,
            pitchEnvDecay: 0.08,
            adsr: { attack: 0.002, hold: 0.01, decay: 0.22, sustainLevel: 0.08, sustainHold: 0.02, release: 0.28, curve: 2.0 },
            filter: { type: "highpass", cutoffHz: 950, q: 1.2, envAmountHz: 0, envDecay: 0.1 },
          },
          { startTimeSec: 0.03, gain: 0.5, pan: 0.2 },
          { reverbRoom: 0.65, reverbWet: 0.28 },
        ),
      ]);

    case "magic-cast":
      return base("Arcane Spell Cast", [
        mkSynth(
          "trk_shimmer",
          "Crystal Arp",
          {
            oscAWave: "triangle",
            oscBWave: "sine",
            oscBMix: 0.5,
            oscBDetuneCents: 1205,
            fmAmount: 180,
            freqHz: 523.25,
            arpeggioSemitones: [0, 4, 7, 11, 14, 19],
            arpeggioRateHz: 22,
            adsr: { attack: 0.01, hold: 0.05, decay: 0.25, sustainLevel: 0.45, sustainHold: 0.18, release: 0.35, curve: 1.3 },
            filter: { type: "lowpass", cutoffHz: 5200, q: 1.8, envAmountHz: 3000, envDecay: 0.3 },
            lfo: { target: "pitch", waveform: "sine", rateHz: 7, depth: 0.08 },
          },
          { gain: 0.7, pan: -0.2 },
          { delaySec: 0.14, delayFeedback: 0.42, delayMix: 0.32, reverbRoom: 0.75, reverbWet: 0.35 },
        ),
        mkSynth(
          "trk_swell",
          "Sub Mana Swell",
          {
            oscAWave: "sawtooth",
            oscBWave: "pulse",
            oscADuty: 0.35,
            oscBMix: 0.4,
            oscBDetuneCents: -12,
            freqHz: 130.8,
            slideHzPerSec: 90,
            adsr: { attack: 0.08, hold: 0.08, decay: 0.2, sustainLevel: 0.35, sustainHold: 0.1, release: 0.3, curve: 1.2 },
            filter: { type: "lowpass", cutoffHz: 480, q: 2.4, envAmountHz: 1400, envDecay: 0.35 },
          },
          { gain: 0.6, pan: 0.15 },
          { drive: 0.15, reverbRoom: 0.6, reverbWet: 0.25 },
        ),
      ]);

    case "explosion-heavy":
      return base("Cinematic Explosion", [
        mkSynth(
          "trk_boom",
          "Sub Impact Drop",
          {
            oscAWave: "sine",
            oscBWave: "triangle",
            oscBMix: 0.35,
            freqHz: 155,
            endFreqHz: 34,
            pitchEnvDecay: 0.26,
            adsr: { attack: 0.002, hold: 0.04, decay: 0.38, sustainLevel: 0.05, sustainHold: 0.02, release: 0.25, curve: 1.8 },
            filter: { type: "lowpass", cutoffHz: 320, q: 1.4, envAmountHz: 400, envDecay: 0.12 },
          },
          { gain: 0.95 },
          { drive: 0.45, lowDb: 4 },
        ),
        mkSynth(
          "trk_blast",
          "Debris Roar",
          {
            oscAWave: "pink-noise",
            oscBWave: "bit-noise",
            oscBMix: 0.4,
            freqHz: 240,
            slideHzPerSec: -140,
            adsr: { attack: 0.004, hold: 0.06, decay: 0.48, sustainLevel: 0.15, sustainHold: 0.08, release: 0.45, curve: 1.6 },
            filter: { type: "lowpass", cutoffHz: 1600, q: 1.6, envAmountHz: 3200, envDecay: 0.24 },
          },
          { gain: 0.8 },
          { drive: 0.35, bitDepth: 11, reverbRoom: 0.8, reverbWet: 0.35 },
        ),
      ]);

    case "coin-pickup":
      return base("Crisp Coin Chime", [
        mkSynth(
          "trk_coin",
          "Gold Bell",
          {
            oscAWave: "square",
            oscADuty: 0.5,
            oscBWave: "sine",
            oscBMix: 0.45,
            oscBDetuneCents: 1200,
            fmAmount: 140,
            freqHz: 987.77, // B5
            arpeggioSemitones: [0, 5], // B5 -> E6
            arpeggioRateHz: 16,
            adsr: { attack: 0.002, hold: 0.04, decay: 0.22, sustainLevel: 0.1, sustainHold: 0.04, release: 0.22, curve: 1.8 },
            filter: { type: "lowpass", cutoffHz: 7500, q: 1.1, envAmountHz: 2000, envDecay: 0.15 },
          },
          { gain: 0.75 },
          { reverbRoom: 0.45, reverbWet: 0.2 },
        ),
      ]);

    case "laser-blaster":
      return base("Plasma Blaster", [
        mkSynth(
          "trk_zap",
          "Plasma Zap",
          {
            oscAWave: "sawtooth",
            oscBWave: "pulse",
            oscADuty: 0.25,
            oscBMix: 0.4,
            fmAmount: 320,
            freqHz: 1420,
            endFreqHz: 140,
            pitchEnvDecay: 0.16,
            adsr: { attack: 0.002, hold: 0.02, decay: 0.16, sustainLevel: 0.05, sustainHold: 0.01, release: 0.1, curve: 1.9 },
            filter: { type: "bandpass", cutoffHz: 2100, q: 2.5, envAmountHz: 3400, envDecay: 0.12 },
          },
          { gain: 0.8 },
          { drive: 0.3, delaySec: 0.07, delayFeedback: 0.25, delayMix: 0.2 },
        ),
      ]);

    case "footstep-thud":
      return base("Stone Footstep", [
        mkSynth(
          "trk_heel",
          "Heel Thud",
          {
            oscAWave: "triangle",
            oscBWave: "pink-noise",
            oscBMix: 0.65,
            freqHz: 135,
            endFreqHz: 55,
            pitchEnvDecay: 0.045,
            adsr: { attack: 0.001, hold: 0.01, decay: 0.065, sustainLevel: 0, sustainHold: 0, release: 0.04, curve: 2.2 },
            filter: { type: "lowpass", cutoffHz: 920, q: 1.3, envAmountHz: 1100, envDecay: 0.04 },
          },
          { gain: 0.85 },
          { drive: 0.18, reverbRoom: 0.3, reverbWet: 0.12 },
        ),
      ]);

    case "ui-confirm":
      return base("UI Glossy Confirm", [
        mkSynth(
          "trk_ui1",
          "UI Pop",
          {
            oscAWave: "sine",
            oscBWave: "triangle",
            oscBMix: 0.35,
            oscBDetuneCents: 1200,
            freqHz: 659.25,
            arpeggioSemitones: [0, 7],
            arpeggioRateHz: 24,
            adsr: { attack: 0.003, hold: 0.02, decay: 0.12, sustainLevel: 0.08, sustainHold: 0.02, release: 0.14, curve: 1.7 },
            filter: { type: "lowpass", cutoffHz: 6200, q: 0.9, envAmountHz: 1500, envDecay: 0.1 },
          },
          { gain: 0.7 },
          { reverbRoom: 0.35, reverbWet: 0.16 },
        ),
      ]);

    case "powerup-chord":
      return base("Powerup Fanfare", [
        mkSynth(
          "trk_lead",
          "Heroic Arp",
          {
            oscAWave: "sawtooth",
            oscBWave: "square",
            oscBMix: 0.35,
            oscBDetuneCents: 8,
            freqHz: 440,
            arpeggioSemitones: [0, 4, 7, 12, 16, 19, 24],
            arpeggioRateHz: 20,
            adsr: { attack: 0.008, hold: 0.04, decay: 0.24, sustainLevel: 0.6, sustainHold: 0.22, release: 0.28, curve: 1.4 },
            filter: { type: "lowpass", cutoffHz: 4400, q: 1.5, envAmountHz: 2800, envDecay: 0.32 },
          },
          { gain: 0.72 },
          { delaySec: 0.12, delayFeedback: 0.3, delayMix: 0.22, reverbRoom: 0.55, reverbWet: 0.24 },
        ),
      ]);
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function evalOsc(wave: StudioWave, phase: number, duty: number, pinkState: Float32Array, rngObj: { s: number; hold: number; lastPhase: number }): number {
  const p = ((phase % 1) + 1) % 1;
  switch (wave) {
    case "sine":
      return Math.sin(2 * Math.PI * p);
    case "triangle":
      return 1 - 4 * Math.abs(Math.round(p - 0.25) - (p - 0.25));
    case "sawtooth":
      return 2 * p - 1;
    case "square":
      return p < 0.5 ? 1 : -1;
    case "pulse":
      return p < clamp(duty, 0.05, 0.95) ? 1 : -1;
    case "white-noise": {
      rngObj.s ^= rngObj.s << 13;
      rngObj.s ^= rngObj.s >>> 17;
      rngObj.s ^= rngObj.s << 5;
      return ((rngObj.s >>> 0) / 0xffffffff) * 2 - 1;
    }
    case "pink-noise": {
      rngObj.s ^= rngObj.s << 13;
      rngObj.s ^= rngObj.s >>> 17;
      rngObj.s ^= rngObj.s << 5;
      const white = ((rngObj.s >>> 0) / 0xffffffff) * 2 - 1;
      // Paul Kellet's 3-pole pink filter
      pinkState[0] = 0.99765 * pinkState[0]! + white * 0.099046;
      pinkState[1] = 0.96300 * pinkState[1]! + white * 0.2965164;
      pinkState[2] = 0.57000 * pinkState[2]! + white * 1.0526913;
      return clamp((pinkState[0]! + pinkState[1]! + pinkState[2]! + white * 0.1848) * 0.22, -1, 1);
    }
    case "bit-noise": {
      if (p < rngObj.lastPhase) {
        rngObj.s ^= rngObj.s << 13;
        rngObj.s ^= rngObj.s >>> 17;
        rngObj.s ^= rngObj.s << 5;
        rngObj.hold = (rngObj.s & 1) ? 0.9 : -0.9;
      }
      rngObj.lastPhase = p;
      return rngObj.hold;
    }
  }
}

/** Synthesize a single SynthPatch into a mono Float32Array at `sampleRate`. */
export function renderSynthPatch(patch: SynthPatch, sampleRate = 44100, seed = 2026): Float32Array {
  const { adsr, filter, lfo } = patch;
  const attack = Math.max(0, adsr.attack);
  const hold = Math.max(0, adsr.hold);
  const decay = Math.max(0.002, adsr.decay);
  const sustainHold = Math.max(0, adsr.sustainHold);
  const release = Math.max(0.003, adsr.release);
  const sustainLvl = clamp(adsr.sustainLevel, 0, 1);
  const curve = clamp(adsr.curve || 1, 0.25, 4);

  const totalSec = clamp(attack + hold + decay + sustainHold + release, 0.02, 12);
  const n = Math.max(1, Math.round(totalSec * sampleRate));
  const out = new Float32Array(n);

  let phaseA = 0;
  let phaseB = 0;
  const pinkA = new Float32Array(3);
  const pinkB = new Float32Array(3);
  const rngA = { s: (seed >>> 0) || 1, hold: 0.5, lastPhase: 0 };
  const rngB = { s: ((seed * 1664525 + 1013904223) >>> 0) || 7, hold: -0.5, lastPhase: 0 };

  // State-variable multimode filter (stable under fast cutoff modulation!)
  let ic1eq = 0;
  let ic2eq = 0;

  const detuneRatio = Math.pow(2, patch.oscBDetuneCents / 1200);
  const nyquistSafe = sampleRate * 0.44;

  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;

    // LFO value in [-1, 1]
    let lfoVal = 0;
    if (lfo.target !== "none" && lfo.depth > 0) {
      const lp = (t * lfo.rateHz) % 1;
      if (lfo.waveform === "sine") lfoVal = Math.sin(2 * Math.PI * lp);
      else if (lfo.waveform === "triangle") lfoVal = 1 - 4 * Math.abs(Math.round(lp - 0.25) - (lp - 0.25));
      else lfoVal = lp < 0.5 ? 1 : -1;
    }

    // Base frequency + exponential pitch env + slide + arpeggio + LFO
    let f = patch.freqHz;
    if (patch.endFreqHz > 0 && patch.pitchEnvDecay > 0) {
      const k = Math.exp(-t / Math.max(0.004, patch.pitchEnvDecay));
      f = patch.endFreqHz + (patch.freqHz - patch.endFreqHz) * k;
    }
    f += patch.slideHzPerSec * t;

    if (patch.arpeggioSemitones.length > 0 && patch.arpeggioRateHz > 0) {
      const stepIdx = Math.floor(t * patch.arpeggioRateHz) % patch.arpeggioSemitones.length;
      f *= Math.pow(2, (patch.arpeggioSemitones[stepIdx] ?? 0) / 12);
    }
    if (lfo.target === "pitch") {
      f *= Math.pow(2, (lfoVal * lfo.depth * 12) / 12);
    }
    f = clamp(f, 20, nyquistSafe);

    // Osc B (for mix + FM)
    const fb = clamp(f * detuneRatio, 20, nyquistSafe);
    phaseB = (phaseB + fb / sampleRate) % 1;
    const sigB = evalOsc(patch.oscBWave, phaseB, 0.5, pinkB, rngB);

    // Osc A (with optional FM from Osc B)
    const fa = clamp(f + sigB * patch.fmAmount, 15, nyquistSafe);
    phaseA = (phaseA + fa / sampleRate) % 1;
    const sigA = evalOsc(patch.oscAWave, phaseA, patch.oscADuty, pinkA, rngA);

    const mixB = clamp(patch.oscBMix, 0, 1);
    let sig = sigA * (1 - mixB * 0.5) + sigB * mixB;

    // Multimode SVF filter (Cytomic trapezoidal SVF)
    if (filter.type !== "off") {
      const fEnv = filter.envAmountHz * Math.exp(-t / Math.max(0.005, filter.envDecay));
      const lfoHz = lfo.target === "filter" ? lfoVal * lfo.depth * 2400 : 0;
      const cutoff = clamp(filter.cutoffHz + fEnv + lfoHz, 35, nyquistSafe);
      const g = Math.tan((Math.PI * cutoff) / sampleRate);
      const k = 1 / clamp(filter.q, 0.5, 14);
      const a1 = 1 / (1 + g * (g + k));
      const a2 = g * a1;
      const a3 = g * a2;
      const v3 = sig - ic2eq;
      const v1 = a1 * ic1eq + a2 * v3;
      const v2 = ic2eq + a2 * ic1eq + a3 * v3;
      ic1eq = 2 * v1 - ic1eq;
      ic2eq = 2 * v2 - ic2eq;
      if (filter.type === "lowpass") sig = v2;
      else if (filter.type === "bandpass") sig = v1;
      else if (filter.type === "highpass") sig = sig - k * v1 - v2;
      else if (filter.type === "notch") sig = sig - k * v1;
    }

    // ADSR Amplitude Envelope
    let env = 0;
    if (t < attack && attack > 0) {
      env = Math.pow(t / attack, 1 / curve);
    } else if (t < attack + hold) {
      env = 1;
    } else if (t < attack + hold + decay) {
      const u = (t - (attack + hold)) / decay;
      env = sustainLvl + (1 - sustainLvl) * Math.pow(1 - u, curve);
    } else if (t < attack + hold + decay + sustainHold) {
      env = sustainLvl;
    } else {
      const u = clamp((t - (attack + hold + decay + sustainHold)) / release, 0, 1);
      // If sustainLvl is 0, fade from whatever value decay ended at (0)
      const relStart = sustainHold > 0 || sustainLvl > 0 ? sustainLvl : 0;
      env = relStart * Math.pow(1 - u, curve);
    }

    if (lfo.target === "amp") {
      env *= 1 - clamp(lfo.depth, 0, 1) * 0.5 * (1 - lfoVal);
    }
    out[i] = sig * env;
  }
  return out;
}

/** Render a Sample track with trim, pitch-shift resampling, reverse, and fades into stereo L/R buffers. */
export function renderSampleClip(
  sample: DecodedAudioSample,
  params: SampleClipParams,
  targetRate = 44100,
): { left: Float32Array; right: Float32Array } {
  const srcLen = sample.left.length;
  if (srcLen === 0) return { left: new Float32Array(0), right: new Float32Array(0) };

  const startIdx = clamp(Math.floor(params.trimStartSec * sample.sampleRate), 0, srcLen - 1);
  const rawEnd = params.trimEndSec > params.trimStartSec
    ? Math.floor(params.trimEndSec * sample.sampleRate)
    : srcLen;
  const endIdx = clamp(rawEnd, startIdx + 1, srcLen);
  const sliceLen = endIdx - startIdx;

  const pitchRatio = Math.pow(2, clamp(params.pitchSemitones, -24, 24) / 12);
  const rateRatio = (sample.sampleRate / targetRate) * pitchRatio;
  const outLen = Math.max(1, Math.floor(sliceLen / rateRatio));

  const left = new Float32Array(outLen);
  const right = new Float32Array(outLen);
  const fadeInSamples = Math.max(0, Math.round(params.fadeInSec * targetRate));
  const fadeOutSamples = Math.max(0, Math.round(params.fadeOutSec * targetRate));

  for (let i = 0; i < outLen; i++) {
    const srcPos = params.reverse
      ? endIdx - 1 - i * rateRatio
      : startIdx + i * rateRatio;
    const i0 = clamp(Math.floor(srcPos), startIdx, endIdx - 1);
    const i1 = clamp(i0 + 1, startIdx, endIdx - 1);
    const frac = clamp(srcPos - Math.floor(srcPos), 0, 1);

    let l = sample.left[i0]! * (1 - frac) + sample.left[i1]! * frac;
    let r = sample.right[i0]! * (1 - frac) + sample.right[i1]! * frac;

    let gain = 1;
    if (fadeInSamples > 0 && i < fadeInSamples) gain *= i / fadeInSamples;
    if (fadeOutSamples > 0 && i >= outLen - fadeOutSamples) gain *= (outLen - 1 - i) / fadeOutSamples;

    left[i] = l * gain;
    right[i] = r * gain;
  }
  return { left, right };
}

/** Apply Drive, Bitcrush, 3-Band EQ, Stereo Delay, and Schroeder Reverb in-place/out. */
export function applyStereoFx(
  inL: Float32Array,
  inR: Float32Array,
  fx: TrackFx,
  sampleRate: number,
): { left: Float32Array; right: Float32Array } {
  const hasTail = fx.delayMix > 0.005 || fx.reverbWet > 0.005;
  const tailSamples = hasTail
    ? Math.round((fx.delayMix > 0.005 ? Math.min(1.5, fx.delaySec * 4) : 0) * sampleRate + (fx.reverbWet > 0.005 ? 0.9 * sampleRate : 0))
    : 0;
  const len = inL.length + tailSamples;
  const L = new Float32Array(len);
  const R = new Float32Array(len);
  L.set(inL);
  R.set(inR);

  // 1. Drive & Bitcrusher
  const drive = clamp(fx.drive, 0, 1);
  const bits = Math.round(clamp(fx.bitDepth || 16, 2, 16));
  const ds = Math.round(clamp(fx.downsample || 1, 1, 32));
  if (drive > 0.001 || bits < 16 || ds > 1) {
    const driveGain = 1 + drive * 8;
    const norm = Math.tanh(driveGain);
    const levels = Math.pow(2, bits - 1);
    let holdL = 0;
    let holdR = 0;
    for (let i = 0; i < len; i++) {
      let l = L[i]!;
      let r = R[i]!;
      if (drive > 0.001) {
        l = Math.tanh(l * driveGain) / norm;
        r = Math.tanh(r * driveGain) / norm;
      }
      if (i % ds === 0) {
        holdL = bits < 16 ? Math.round(l * levels) / levels : l;
        holdR = bits < 16 ? Math.round(r * levels) / levels : r;
      }
      L[i] = holdL;
      R[i] = holdR;
    }
  }

  // 2. 3-Band EQ (crossover 260 Hz & 3600 Hz)
  if (Math.abs(fx.lowDb) > 0.1 || Math.abs(fx.midDb) > 0.1 || Math.abs(fx.highDb) > 0.1) {
    const gLow = Math.pow(10, clamp(fx.lowDb, -18, 18) / 20);
    const gMid = Math.pow(10, clamp(fx.midDb, -18, 18) / 20);
    const gHigh = Math.pow(10, clamp(fx.highDb, -18, 18) / 20);
    const aLow = 1 - Math.exp((-2 * Math.PI * 260) / sampleRate);
    const aHigh = 1 - Math.exp((-2 * Math.PI * 3600) / sampleRate);
    let lpL = 0, lpR = 0, hpLpL = 0, hpLpR = 0;
    for (let i = 0; i < len; i++) {
      const xl = L[i]!, xr = R[i]!;
      lpL += aLow * (xl - lpL);
      lpR += aLow * (xr - lpR);
      hpLpL += aHigh * (xl - hpLpL);
      hpLpR += aHigh * (xr - hpLpR);
      const lowL = lpL, highL = xl - hpLpL, midL = hpLpL - lpL;
      const lowR = lpR, highR = xr - hpLpR, midR = hpLpR - lpR;
      L[i] = lowL * gLow + midL * gMid + highL * gHigh;
      R[i] = lowR * gLow + midR * gMid + highR * gHigh;
    }
  }

  // 3. Stereo Ping-Pong / Offset Delay
  if (fx.delayMix > 0.005 && fx.delaySec > 0.005) {
    const dSamplesL = Math.max(1, Math.round(fx.delaySec * sampleRate));
    const dSamplesR = Math.max(1, Math.round(fx.delaySec * 1.12 * sampleRate));
    const fb = clamp(fx.delayFeedback, 0, 0.88);
    const mix = clamp(fx.delayMix, 0, 0.9);
    const bufL = new Float32Array(dSamplesL);
    const bufR = new Float32Array(dSamplesR);
    let pL = 0, pR = 0;
    for (let i = 0; i < len; i++) {
      const dl = bufL[pL]!;
      const dr = bufR[pR]!;
      bufL[pL] = L[i]! + dr * fb;
      bufR[pR] = R[i]! + dl * fb;
      pL = (pL + 1) % dSamplesL;
      pR = (pR + 1) % dSamplesR;
      L[i] = L[i]! * (1 - mix * 0.4) + dl * mix;
      R[i] = R[i]! * (1 - mix * 0.4) + dr * mix;
    }
  }

  // 4. Schroeder Stereo Reverb (4 parallel comb filters + 2 series allpass)
  if (fx.reverbWet > 0.005) {
    const wet = clamp(fx.reverbWet, 0, 0.9);
    const room = 0.7 + clamp(fx.reverbRoom, 0, 0.98) * 0.26;
    const scale = sampleRate / 44100;
    const combTimes = [1116, 1188, 1277, 1356].map((n) => Math.max(16, Math.round(n * scale)));
    const apTimes = [556, 441].map((n) => Math.max(16, Math.round(n * scale)));
    const combsL = combTimes.map((n) => new Float32Array(n));
    const combsR = combTimes.map((n) => new Float32Array(n + Math.round(23 * scale)));
    const cPosL = [0, 0, 0, 0];
    const cPosR = [0, 0, 0, 0];
    const apL = apTimes.map((n) => new Float32Array(n));
    const apR = apTimes.map((n) => new Float32Array(n + Math.round(19 * scale)));
    const aPosL = [0, 0];
    const aPosR = [0, 0];

    for (let i = 0; i < len; i++) {
      const inMono = (L[i]! + R[i]!) * 0.25;
      let sumL = 0, sumR = 0;
      for (let c = 0; c < 4; c++) {
        const bl = combsL[c]!, br = combsR[c]!;
        const pl = cPosL[c]!, pr = cPosR[c]!;
        const ol = bl[pl]!, or = br[pr]!;
        bl[pl] = inMono + ol * room;
        br[pr] = inMono + or * room;
        cPosL[c] = (pl + 1) % bl.length;
        cPosR[c] = (pr + 1) % br.length;
        sumL += ol;
        sumR += or;
      }
      for (let a = 0; a < 2; a++) {
        const al = apL[a]!, ar = apR[a]!;
        const pl = aPosL[a]!, pr = aPosR[a]!;
        const bl = al[pl]!, br = ar[pr]!;
        al[pl] = sumL + bl * 0.5;
        ar[pr] = sumR + br * 0.5;
        sumL = bl - sumL * 0.5;
        sumR = br - sumR * 0.5;
        aPosL[a] = (pl + 1) % al.length;
        aPosR[a] = (pr + 1) % ar.length;
      }
      L[i] = L[i]! * (1 - wet * 0.35) + sumL * wet * 0.35;
      R[i] = R[i]! * (1 - wet * 0.35) + sumR * wet * 0.35;
    }
  }

  return { left: L, right: R };
}

/** Mix an entire multi-track AudioProject into stereo Float32Arrays with constant-power panning & soft limiter. */
export function mixAudioProject(project: AudioProject): MixedAudioResult {
  const sr = Math.max(8000, Math.min(96000, Math.round(project.sampleRate || 44100)));
  const anySolo = project.tracks.some((t) => t.solo);
  const activeTracks = project.tracks.filter((t) => (anySolo ? t.solo : !t.mute));

  const rendered: Array<{ offset: number; left: Float32Array; right: Float32Array }> = [];
  let maxEnd = Math.round(0.1 * sr);

  for (let ti = 0; ti < activeTracks.length; ti++) {
    const trk = activeTracks[ti]!;
    let rawL: Float32Array;
    let rawR: Float32Array;
    if (trk.kind === "synth" && trk.synth) {
      const mono = renderSynthPatch(trk.synth, sr, 2026 + ti * 97);
      rawL = mono;
      rawR = new Float32Array(mono);
    } else if (trk.kind === "sample" && trk.sample) {
      const clip = renderSampleClip(trk.sample, trk.sampleParams ?? DEFAULT_SAMPLE_PARAMS, sr);
      rawL = clip.left;
      rawR = clip.right;
    } else {
      continue;
    }

    const withFx = applyStereoFx(rawL, rawR, trk.fx, sr);
    const pan = clamp(trk.pan, -1, 1);
    const angle = ((pan + 1) * Math.PI) / 4; // [0, pi/2] constant-power pan
    const gainL = Math.cos(angle) * trk.gain;
    const gainR = Math.sin(angle) * trk.gain;
    for (let i = 0; i < withFx.left.length; i++) {
      withFx.left[i] = withFx.left[i]! * gainL;
      withFx.right[i] = withFx.right[i]! * gainR;
    }

    const offset = Math.max(0, Math.round(trk.startTimeSec * sr));
    maxEnd = Math.max(maxEnd, offset + withFx.left.length);
    rendered.push({ offset, left: withFx.left, right: withFx.right });
  }

  const mixL = new Float32Array(maxEnd);
  const mixR = new Float32Array(maxEnd);
  for (const r of rendered) {
    for (let i = 0; i < r.left.length; i++) {
      mixL[r.offset + i] = mixL[r.offset + i]! + r.left[i]!;
      mixR[r.offset + i] = mixR[r.offset + i]! + r.right[i]!;
    }
  }

  const master = applyStereoFx(mixL, mixR, project.masterFx, sr);
  const mg = clamp(project.masterGain, 0, 2);
  let peakL = 0;
  let peakR = 0;

  // Transparent soft-knee limiter preventing digital harsh clipping above 0.96
  const softLimit = (x: number): number => {
    const ax = Math.abs(x);
    if (ax <= 0.9) return x;
    return Math.sign(x) * (0.9 + 0.095 * Math.tanh((ax - 0.9) / 0.095));
  };

  for (let i = 0; i < master.left.length; i++) {
    const l = softLimit(master.left[i]! * mg);
    const r = softLimit(master.right[i]! * mg);
    master.left[i] = l;
    master.right[i] = r;
    if (Math.abs(l) > peakL) peakL = Math.abs(l);
    if (Math.abs(r) > peakR) peakR = Math.abs(r);
  }

  return {
    sampleRate: sr,
    left: master.left,
    right: master.right,
    durationSec: master.left.length / sr,
    peakL,
    peakR,
  };
}

/** Encode stereo Float32Arrays into a standard 16-bit stereo PCM RIFF/WAVE (.wav) file. */
export function encodeStereoWav(left: Float32Array, right: Float32Array, sampleRate = 44100): Uint8Array {
  const frames = Math.min(left.length, right.length);
  const channels = 2;
  const dataBytes = frames * channels * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const dv = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  dv.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, channels, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * channels * 2, true);
  dv.setUint16(32, channels * 2, true);
  dv.setUint16(34, 16, true);
  writeStr(36, "data");
  dv.setUint32(40, dataBytes, true);

  let off = 44;
  for (let i = 0; i < frames; i++) {
    const sl = clamp(left[i]!, -1, 1);
    const sr = clamp(right[i]!, -1, 1);
    dv.setInt16(off, sl < 0 ? Math.round(sl * 0x8000) : Math.round(sl * 0x7fff), true);
    dv.setInt16(off + 2, sr < 0 ? Math.round(sr * 0x8000) : Math.round(sr * 0x7fff), true);
    off += 4;
  }
  return new Uint8Array(buf);
}

/** Pure RIFF/WAVE decoder supporting 8/16/24/32-bit PCM & 32-bit IEEE Float mono/stereo WAV files. */
export function decodeWav(bytes: Uint8Array, name = "sample.wav"): DecodedAudioSample {
  if (bytes.byteLength < 44) throw new Error("Invalid WAV: file shorter than 44 bytes");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) =>
    String.fromCharCode(bytes[o]!, bytes[o + 1]!, bytes[o + 2]!, bytes[o + 3]!);

  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") {
    throw new Error("Invalid WAV: missing RIFF/WAVE header");
  }

  let audioFormat = 1;
  let channels = 1;
  let sampleRate = 44100;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;

  let pos = 12;
  while (pos + 8 <= bytes.byteLength) {
    const id = tag(pos);
    const sz = dv.getUint32(pos + 4, true);
    const body = pos + 8;
    if (id === "fmt " && sz >= 16 && body + 16 <= bytes.byteLength) {
      audioFormat = dv.getUint16(body, true);
      channels = Math.max(1, dv.getUint16(body + 2, true));
      sampleRate = Math.max(1000, dv.getUint32(body + 4, true));
      bitsPerSample = dv.getUint16(body + 14, true);
    } else if (id === "data") {
      dataOffset = body;
      dataSize = Math.min(sz, bytes.byteLength - body);
      break;
    }
    pos = body + sz + (sz & 1);
  }

  if (dataOffset < 0) throw new Error("Invalid WAV: missing data chunk");
  const bytesPerSample = Math.max(1, bitsPerSample >> 3);
  const frameSize = bytesPerSample * channels;
  const frames = Math.floor(dataSize / frameSize);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);

  const readSample = (bytePos: number): number => {
    if (audioFormat === 3 && bitsPerSample === 32) {
      return clamp(dv.getFloat32(bytePos, true), -1, 1);
    }
    if (bitsPerSample === 8) {
      return (bytes[bytePos]! - 128) / 128;
    }
    if (bitsPerSample === 16) {
      return dv.getInt16(bytePos, true) / 32768;
    }
    if (bitsPerSample === 24) {
      const b0 = bytes[bytePos]!;
      const b1 = bytes[bytePos + 1]!;
      const b2 = bytes[bytePos + 2]!;
      let v = b0 | (b1 << 8) | (b2 << 16);
      if (v & 0x800000) v |= ~0xffffff;
      return v / 8388608;
    }
    if (bitsPerSample === 32) {
      return dv.getInt32(bytePos, true) / 2147483648;
    }
    throw new Error(`Unsupported WAV bit depth: ${bitsPerSample} (format ${audioFormat})`);
  };

  for (let i = 0; i < frames; i++) {
    const base = dataOffset + i * frameSize;
    const l = readSample(base);
    const r = channels >= 2 ? readSample(base + bytesPerSample) : l;
    left[i] = l;
    right[i] = r;
  }

  return {
    name,
    sampleRate,
    channels,
    left,
    right,
    durationSec: frames / sampleRate,
  };
}
