export type SfxWaveform = "square" | "sawtooth" | "sine" | "noise";
export type SfxPresetName = "jump" | "hit" | "coin" | "laser" | "explosion" | "powerup" | "blip";

export interface SfxParams {
  waveform: SfxWaveform;
  /** Base frequency in Hz (60..2000). */
  freq: number;
  /** Linear frequency slide per second in Hz/s (-2000..2000). */
  slide: number;
  /** Attack duration in seconds (0..0.3). */
  attack: number;
  /** Sustain duration in seconds (0.01..0.8). */
  sustain: number;
  /** Decay duration in seconds (0.01..0.8). */
  decay: number;
  /** Duty cycle for square wave (0.1..0.9). */
  duty: number;
  /** Vibrato depth in Hz (0..200). */
  vibratoDepth: number;
  /** Vibrato speed in Hz (0..40). */
  vibratoRate: number;
  /** Master gain in [0.1, 1]. */
  volume: number;
}

export const SFX_PRESETS: Record<SfxPresetName, SfxParams> = {
  jump: {
    waveform: "square",
    freq: 280,
    slide: 620,
    attack: 0.005,
    sustain: 0.09,
    decay: 0.14,
    duty: 0.5,
    vibratoDepth: 0,
    vibratoRate: 0,
    volume: 0.65,
  },
  hit: {
    waveform: "noise",
    freq: 240,
    slide: -420,
    attack: 0.002,
    sustain: 0.04,
    decay: 0.12,
    duty: 0.5,
    vibratoDepth: 0,
    vibratoRate: 0,
    volume: 0.75,
  },
  coin: {
    waveform: "square",
    freq: 780,
    slide: 480,
    attack: 0.004,
    sustain: 0.08,
    decay: 0.18,
    duty: 0.5,
    vibratoDepth: 0,
    vibratoRate: 0,
    volume: 0.6,
  },
  laser: {
    waveform: "sawtooth",
    freq: 920,
    slide: -1350,
    attack: 0.004,
    sustain: 0.06,
    decay: 0.15,
    duty: 0.5,
    vibratoDepth: 0,
    vibratoRate: 0,
    volume: 0.65,
  },
  explosion: {
    waveform: "noise",
    freq: 140,
    slide: -110,
    attack: 0.005,
    sustain: 0.15,
    decay: 0.38,
    duty: 0.5,
    vibratoDepth: 25,
    vibratoRate: 14,
    volume: 0.8,
  },
  powerup: {
    waveform: "square",
    freq: 380,
    slide: 780,
    attack: 0.01,
    sustain: 0.16,
    decay: 0.22,
    duty: 0.35,
    vibratoDepth: 35,
    vibratoRate: 16,
    volume: 0.65,
  },
  blip: {
    waveform: "sine",
    freq: 560,
    slide: 120,
    attack: 0.003,
    sustain: 0.03,
    decay: 0.06,
    duty: 0.5,
    vibratoDepth: 0,
    vibratoRate: 0,
    volume: 0.55,
  },
};

/** Pure deterministic retro SFX synthesizer returning mono Float32Array samples in [-1, 1]. */
export function synthesizeSfx(params: SfxParams, sampleRate = 22050, seed = 1337): Float32Array {
  const totalSec = Math.max(0.03, params.attack + params.sustain + params.decay);
  const len = Math.max(1, Math.round(totalSec * sampleRate));
  const out = new Float32Array(len);

  let phase = 0;
  let rng = seed >>> 0 || 1;
  let noiseHold = 0;
  let lastPhase = 0;

  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    const vib = params.vibratoDepth > 0 ? Math.sin(2 * Math.PI * params.vibratoRate * t) * params.vibratoDepth : 0;
    const f = Math.max(25, Math.min(sampleRate * 0.45, params.freq + params.slide * t + vib));
    phase = (phase + f / sampleRate) % 1;

    let sample = 0;
    if (params.waveform === "sine") {
      sample = Math.sin(2 * Math.PI * phase);
    } else if (params.waveform === "square") {
      sample = phase < params.duty ? 1 : -1;
    } else if (params.waveform === "sawtooth") {
      sample = 2 * phase - 1;
    } else {
      // Sample-and-hold noise stepped at oscillator phase wrap for retro crunch
      if (phase < lastPhase || i === 0) {
        rng ^= rng << 13;
        rng ^= rng >>> 17;
        rng ^= rng << 5;
        noiseHold = ((rng >>> 0) / 0xffffffff) * 2 - 1;
      }
      sample = noiseHold;
    }
    lastPhase = phase;

    // Envelope
    let env = 1;
    if (t < params.attack && params.attack > 0) {
      env = t / params.attack;
    } else if (t > params.attack + params.sustain) {
      const decT = t - (params.attack + params.sustain);
      env = Math.max(0, 1 - decT / Math.max(1e-4, params.decay));
    }
    out[i] = Math.max(-1, Math.min(1, sample * env * params.volume));
  }
  return out;
}

/** Encode mono Float32Array samples into a standard 16-bit PCM RIFF/WAVE (.wav) file. */
export function encodeWav(samples: Float32Array, sampleRate = 22050): Uint8Array {
  const dataBytes = samples.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const dv = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  dv.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  dv.setUint32(16, 16, true); // PCM chunk size
  dv.setUint16(20, 1, true); // PCM format
  dv.setUint16(22, 1, true); // Mono
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2, true); // byte rate
  dv.setUint16(32, 2, true); // block align
  dv.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  dv.setUint32(40, dataBytes, true);

  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    dv.setInt16(44 + i * 2, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
  }
  return new Uint8Array(buf);
}
