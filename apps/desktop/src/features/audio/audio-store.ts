import {
  buildStudioPresetProject,
  decodeWav,
  DEFAULT_SAMPLE_PARAMS,
  DEFAULT_TRACK_FX,
  defaultSynthPatch,
  encodeStereoWav,
  mixAudioProject,
  newId,
  type AudioProject,
  type AudioTrack,
  type DecodedAudioSample,
  type MixedAudioResult,
  type SampleClipParams,
  type StudioPresetId,
  type SynthPatch,
  type TrackFx,
} from "@oxel/core";
import { create } from "zustand";

export interface AudioStudioState {
  project: AudioProject;
  selectedTrackId: string | null;
  lastMix: MixedAudioResult;
  loadPreset(preset: StudioPresetId): void;
  setProjectName(name: string): void;
  setMasterGain(gain: number): void;
  updateMasterFx(patch: Partial<TrackFx>): void;
  selectTrack(id: string | null): void;
  addSynthTrack(name?: string, synth?: Partial<SynthPatch>, trackOver?: Partial<AudioTrack>): AudioTrack;
  addSampleTrack(sample: DecodedAudioSample, name?: string, params?: Partial<SampleClipParams>, trackOver?: Partial<AudioTrack>): AudioTrack;
  duplicateTrack(id: string): AudioTrack | null;
  updateTrack(id: string, patch: Partial<Omit<AudioTrack, "id" | "synth" | "fx" | "sampleParams">>): void;
  updateTrackSynth(id: string, patch: Partial<SynthPatch>): void;
  updateTrackFx(id: string, patch: Partial<TrackFx>): void;
  updateTrackSampleParams(id: string, patch: Partial<SampleClipParams>): void;
  removeTrack(id: string): boolean;
  exportStereoWavBytes(): Uint8Array;
}

const initialProject = buildStudioPresetProject("sword-slash");
const initialMix = mixAudioProject(initialProject);

function commitProject(set: (partial: Partial<AudioStudioState>) => void, project: AudioProject, selectedTrackId?: string | null) {
  const lastMix = mixAudioProject(project);
  set({
    project,
    lastMix,
    ...(selectedTrackId !== undefined ? { selectedTrackId } : {}),
  });
}

export const useAudioStudioStore = create<AudioStudioState>((set, get) => ({
  project: initialProject,
  selectedTrackId: initialProject.tracks[0]?.id ?? null,
  lastMix: initialMix,

  loadPreset(preset) {
    const p = buildStudioPresetProject(preset);
    commitProject(set, p, p.tracks[0]?.id ?? null);
  },

  setProjectName(name) {
    commitProject(set, { ...get().project, name });
  },

  setMasterGain(masterGain) {
    commitProject(set, { ...get().project, masterGain });
  },

  updateMasterFx(patch) {
    const cur = get().project;
    commitProject(set, { ...cur, masterFx: { ...cur.masterFx, ...patch } });
  },

  selectTrack(id) {
    set({ selectedTrackId: id });
  },

  addSynthTrack(name = "Synth Layer", synthOver = {}, trackOver = {}) {
    const def = defaultSynthPatch();
    const synth: SynthPatch = {
      ...def,
      ...synthOver,
      adsr: { ...def.adsr, ...(synthOver.adsr ?? {}) },
      filter: { ...def.filter, ...(synthOver.filter ?? {}) },
      lfo: { ...def.lfo, ...(synthOver.lfo ?? {}) },
    };
    const track: AudioTrack = {
      id: newId("trk"),
      name,
      kind: "synth",
      startTimeSec: trackOver.startTimeSec ?? 0,
      gain: trackOver.gain ?? 0.75,
      pan: trackOver.pan ?? 0,
      mute: Boolean(trackOver.mute),
      solo: Boolean(trackOver.solo),
      fx: { ...DEFAULT_TRACK_FX, ...(trackOver.fx ?? {}) },
      synth,
    };
    const cur = get().project;
    const nextTracks = [...cur.tracks.slice(0, 15), track];
    commitProject(set, { ...cur, tracks: nextTracks }, track.id);
    return track;
  },

  addSampleTrack(sample, name, paramsOver = {}, trackOver = {}) {
    const track: AudioTrack = {
      id: newId("trk"),
      name: name ?? sample.name.replace(/\.[^.]+$/, ""),
      kind: "sample",
      startTimeSec: trackOver.startTimeSec ?? 0,
      gain: trackOver.gain ?? 0.85,
      pan: trackOver.pan ?? 0,
      mute: Boolean(trackOver.mute),
      solo: Boolean(trackOver.solo),
      fx: { ...DEFAULT_TRACK_FX, ...(trackOver.fx ?? {}) },
      sample,
      sampleParams: { ...DEFAULT_SAMPLE_PARAMS, ...paramsOver },
    };
    const cur = get().project;
    const nextTracks = [...cur.tracks.slice(0, 15), track];
    commitProject(set, { ...cur, tracks: nextTracks }, track.id);
    return track;
  },

  duplicateTrack(id) {
    const cur = get().project;
    const src = cur.tracks.find((t) => t.id === id);
    if (!src || cur.tracks.length >= 16) return null;
    const copy: AudioTrack = {
      ...src,
      id: newId("trk"),
      name: `${src.name} Copy`,
      fx: { ...src.fx },
      synth: src.synth
        ? {
            ...src.synth,
            arpeggioSemitones: [...src.synth.arpeggioSemitones],
            adsr: { ...src.synth.adsr },
            filter: { ...src.synth.filter },
            lfo: { ...src.synth.lfo },
          }
        : undefined,
      sampleParams: src.sampleParams ? { ...src.sampleParams } : undefined,
    };
    commitProject(set, { ...cur, tracks: [...cur.tracks, copy] }, copy.id);
    return copy;
  },

  updateTrack(id, patch) {
    const cur = get().project;
    const tracks = cur.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t));
    commitProject(set, { ...cur, tracks });
  },

  updateTrackSynth(id, patch) {
    const cur = get().project;
    const tracks = cur.tracks.map((t) => {
      if (t.id !== id || !t.synth) return t;
      return {
        ...t,
        synth: {
          ...t.synth,
          ...patch,
          adsr: patch.adsr ? { ...t.synth.adsr, ...patch.adsr } : t.synth.adsr,
          filter: patch.filter ? { ...t.synth.filter, ...patch.filter } : t.synth.filter,
          lfo: patch.lfo ? { ...t.synth.lfo, ...patch.lfo } : t.synth.lfo,
        },
      };
    });
    commitProject(set, { ...cur, tracks });
  },

  updateTrackFx(id, patch) {
    const cur = get().project;
    const tracks = cur.tracks.map((t) => (t.id === id ? { ...t, fx: { ...t.fx, ...patch } } : t));
    commitProject(set, { ...cur, tracks });
  },

  updateTrackSampleParams(id, patch) {
    const cur = get().project;
    const tracks = cur.tracks.map((t) =>
      t.id === id && t.sampleParams ? { ...t, sampleParams: { ...t.sampleParams, ...patch } } : t,
    );
    commitProject(set, { ...cur, tracks });
  },

  removeTrack(id) {
    const cur = get().project;
    if (!cur.tracks.some((t) => t.id === id)) return false;
    const tracks = cur.tracks.filter((t) => t.id !== id);
    const nextSel = get().selectedTrackId === id ? (tracks[0]?.id ?? null) : get().selectedTrackId;
    commitProject(set, { ...cur, tracks }, nextSel);
    return true;
  },

  exportStereoWavBytes() {
    const mix = get().lastMix;
    return encodeStereoWav(mix.left, mix.right, mix.sampleRate);
  },
}));

/** Decode any WAV or WebAudio-supported audio bytes into DecodedAudioSample. */
export async function decodeAudioBytes(bytes: Uint8Array, name: string, vaultId?: string): Promise<DecodedAudioSample> {
  // Fast deterministic pure-JS WAV path first (works in Node/Vitest & browser!)
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  ) {
    const d = decodeWav(bytes, name);
    return { ...d, ...(vaultId ? { vaultId } : {}) };
  }

  // Fallback to WebAudio decodeAudioData for OGG / MP3 / FLAC in browser/Tauri
  if (typeof window !== "undefined" && (window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)) {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    try {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const audioBuf = await ctx.decodeAudioData(copy.buffer);
      const left = new Float32Array(audioBuf.getChannelData(0));
      const right = audioBuf.numberOfChannels >= 2 ? new Float32Array(audioBuf.getChannelData(1)) : new Float32Array(left);
      return {
        name,
        sampleRate: audioBuf.sampleRate,
        channels: audioBuf.numberOfChannels,
        left,
        right,
        durationSec: audioBuf.duration,
        ...(vaultId ? { vaultId } : {}),
      };
    } finally {
      await ctx.close().catch(() => {});
    }
  }

  throw new Error(`Cannot decode audio "${name}" without WebAudio support (use 16-bit PCM .wav in headless mode).`);
}
