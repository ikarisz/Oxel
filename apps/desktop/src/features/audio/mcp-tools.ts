import type { McpExtraTool } from "@oxel/agent-runner";
import type { ToolResult } from "@oxel/agent-tools";
import type { FilterKind, LfoTarget, StudioPresetId, StudioWave } from "@oxel/core";
import { basename, native, readFile, writeFile } from "../../native";
import { useVaultStore } from "../vault/vault-store";
import { decodeAudioBytes, useAudioStudioStore } from "./audio-store";

const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const err = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

const WAVES: StudioWave[] = [
  "sine", "triangle", "sawtooth", "square", "pulse", "white-noise", "pink-noise", "bit-noise",
];
const PRESETS: StudioPresetId[] = [
  "sword-slash", "magic-cast", "coin-pickup", "explosion-heavy",
  "laser-blaster", "footstep-thud", "ui-confirm", "powerup-chord",
];

export const audioMcpTools: McpExtraTool[] = [
  {
    name: "audio_get_project",
    description:
      "Inspect the current multi-track Pro Audio & SFX Workstation project: tracks (synth & sample layers), start offsets, gain/pan, ADSR, filters, FX, total duration, and stereo peak levels.",
    inputSchema: { type: "object", properties: {} },
    run: async () => {
      const { project, lastMix } = useAudioStudioStore.getState();
      const summary = {
        name: project.name,
        sampleRate: lastMix.sampleRate,
        durationSec: Number(lastMix.durationSec.toFixed(3)),
        peakL: Number(lastMix.peakL.toFixed(3)),
        peakR: Number(lastMix.peakR.toFixed(3)),
        masterGain: project.masterGain,
        masterFx: project.masterFx,
        tracks: project.tracks.map((t) => ({
          id: t.id,
          name: t.name,
          kind: t.kind,
          startTimeSec: t.startTimeSec,
          gain: t.gain,
          pan: t.pan,
          mute: t.mute,
          solo: t.solo,
          fx: t.fx,
          ...(t.synth ? { synth: t.synth } : {}),
          ...(t.sample ? { sampleName: t.sample.name, sampleDurationSec: Number(t.sample.durationSec.toFixed(3)), sampleParams: t.sampleParams } : {}),
        })),
      };
      return ok(JSON.stringify(summary, null, 2));
    },
  },
  {
    name: "audio_load_preset",
    description: `Load a multi-layered game sound preset into the Audio Workstation (${PRESETS.join(", ")}) or clear all tracks to start designing from scratch.`,
    inputSchema: {
      type: "object",
      properties: {
        preset: { type: "string", enum: [...PRESETS, "empty"] },
        name: { type: "string", description: "Optional project name" },
      },
      required: ["preset"],
    },
    run: async (args) => {
      const p = String(args.preset);
      const st = useAudioStudioStore.getState();
      if (p === "empty") {
        st.loadPreset("ui-confirm");
        for (const t of [...useAudioStudioStore.getState().project.tracks]) st.removeTrack(t.id);
        if (typeof args.name === "string") st.setProjectName(args.name);
        return ok("Cleared audio project (0 tracks). Ready to add synth/sample layers.");
      }
      if (!PRESETS.includes(p as StudioPresetId)) return err(`Unknown preset "${p}"`);
      st.loadPreset(p as StudioPresetId);
      if (typeof args.name === "string") st.setProjectName(args.name);
      const after = useAudioStudioStore.getState();
      return ok(`Loaded preset "${after.project.name}" (${after.project.tracks.length} track(s), ${after.lastMix.durationSec.toFixed(2)}s).`);
    },
  },
  {
    name: "audio_add_synth_track",
    description:
      "Add a detailed dual-oscillator + FM + multimode filter + ADSR + FX synthesizer track onto the multi-track audio mixer timeline.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        startTimeSec: { type: "number", minimum: 0, maximum: 10 },
        gain: { type: "number", minimum: 0, maximum: 1.5 },
        pan: { type: "number", minimum: -1, maximum: 1 },
        oscAWave: { type: "string", enum: WAVES },
        oscADuty: { type: "number", minimum: 0.05, maximum: 0.95 },
        oscBWave: { type: "string", enum: WAVES },
        oscBMix: { type: "number", minimum: 0, maximum: 1 },
        oscBDetuneCents: { type: "number", minimum: -2400, maximum: 2400 },
        fmAmount: { type: "number", minimum: 0, maximum: 1200 },
        freqHz: { type: "number", minimum: 20, maximum: 6000 },
        endFreqHz: { type: "number", minimum: 0, maximum: 6000 },
        pitchEnvDecay: { type: "number", minimum: 0.005, maximum: 2 },
        slideHzPerSec: { type: "number", minimum: -4000, maximum: 4000 },
        arpeggioSemitones: { type: "array", items: { type: "number" } },
        arpeggioRateHz: { type: "number", minimum: 2, maximum: 60 },
        attack: { type: "number", minimum: 0, maximum: 2 },
        hold: { type: "number", minimum: 0, maximum: 1 },
        decay: { type: "number", minimum: 0.005, maximum: 2 },
        sustainLevel: { type: "number", minimum: 0, maximum: 1 },
        sustainHold: { type: "number", minimum: 0, maximum: 3 },
        release: { type: "number", minimum: 0.005, maximum: 2 },
        filterType: { type: "string", enum: ["off", "lowpass", "highpass", "bandpass", "notch"] },
        cutoffHz: { type: "number", minimum: 35, maximum: 18000 },
        q: { type: "number", minimum: 0.5, maximum: 12 },
        filterEnvAmountHz: { type: "number", minimum: -8000, maximum: 8000 },
        filterEnvDecay: { type: "number", minimum: 0.01, maximum: 2 },
        lfoTarget: { type: "string", enum: ["none", "pitch", "filter", "amp"] },
        lfoRateHz: { type: "number", minimum: 0.2, maximum: 40 },
        lfoDepth: { type: "number", minimum: 0, maximum: 1 },
        drive: { type: "number", minimum: 0, maximum: 1 },
        bitDepth: { type: "number", minimum: 2, maximum: 16 },
        downsample: { type: "number", minimum: 1, maximum: 32 },
        delaySec: { type: "number", minimum: 0, maximum: 0.8 },
        delayFeedback: { type: "number", minimum: 0, maximum: 0.85 },
        delayMix: { type: "number", minimum: 0, maximum: 0.8 },
        reverbRoom: { type: "number", minimum: 0, maximum: 0.95 },
        reverbWet: { type: "number", minimum: 0, maximum: 0.8 },
        lowDb: { type: "number", minimum: -18, maximum: 18 },
        midDb: { type: "number", minimum: -18, maximum: 18 },
        highDb: { type: "number", minimum: -18, maximum: 18 },
      },
    },
    run: async (a) => {
      const st = useAudioStudioStore.getState();
      const num = (k: string) => (typeof a[k] === "number" ? (a[k] as number) : undefined);
      const trk = st.addSynthTrack(
        typeof a.name === "string" ? a.name : "AI Synth Layer",
        {
          ...(typeof a.oscAWave === "string" ? { oscAWave: a.oscAWave as StudioWave } : {}),
          ...(num("oscADuty") !== undefined ? { oscADuty: num("oscADuty")! } : {}),
          ...(typeof a.oscBWave === "string" ? { oscBWave: a.oscBWave as StudioWave } : {}),
          ...(num("oscBMix") !== undefined ? { oscBMix: num("oscBMix")! } : {}),
          ...(num("oscBDetuneCents") !== undefined ? { oscBDetuneCents: num("oscBDetuneCents")! } : {}),
          ...(num("fmAmount") !== undefined ? { fmAmount: num("fmAmount")! } : {}),
          ...(num("freqHz") !== undefined ? { freqHz: num("freqHz")! } : {}),
          ...(num("endFreqHz") !== undefined ? { endFreqHz: num("endFreqHz")! } : {}),
          ...(num("pitchEnvDecay") !== undefined ? { pitchEnvDecay: num("pitchEnvDecay")! } : {}),
          ...(num("slideHzPerSec") !== undefined ? { slideHzPerSec: num("slideHzPerSec")! } : {}),
          ...(Array.isArray(a.arpeggioSemitones) ? { arpeggioSemitones: a.arpeggioSemitones.map(Number) } : {}),
          ...(num("arpeggioRateHz") !== undefined ? { arpeggioRateHz: num("arpeggioRateHz")! } : {}),
          adsr: {
            attack: num("attack") ?? 0.005,
            hold: num("hold") ?? 0.02,
            decay: num("decay") ?? 0.16,
            sustainLevel: num("sustainLevel") ?? 0.35,
            sustainHold: num("sustainHold") ?? 0.06,
            release: num("release") ?? 0.16,
            curve: 1.5,
          },
          filter: {
            type: (typeof a.filterType === "string" ? a.filterType : "lowpass") as FilterKind,
            cutoffHz: num("cutoffHz") ?? 4200,
            q: num("q") ?? 1.4,
            envAmountHz: num("filterEnvAmountHz") ?? 1800,
            envDecay: num("filterEnvDecay") ?? 0.15,
          },
          lfo: {
            target: (typeof a.lfoTarget === "string" ? a.lfoTarget : "none") as LfoTarget,
            waveform: "sine",
            rateHz: num("lfoRateHz") ?? 6,
            depth: num("lfoDepth") ?? 0.15,
          },
        },
        {
          startTimeSec: num("startTimeSec") ?? 0,
          gain: num("gain") ?? 0.75,
          pan: num("pan") ?? 0,
          fx: {
            drive: num("drive") ?? 0,
            bitDepth: num("bitDepth") ?? 16,
            downsample: num("downsample") ?? 1,
            delaySec: num("delaySec") ?? 0.14,
            delayFeedback: num("delayFeedback") ?? 0.3,
            delayMix: num("delayMix") ?? 0,
            reverbRoom: num("reverbRoom") ?? 0.55,
            reverbWet: num("reverbWet") ?? 0,
            lowDb: num("lowDb") ?? 0,
            midDb: num("midDb") ?? 0,
            highDb: num("highDb") ?? 0,
          },
        },
      );
      const mix = useAudioStudioStore.getState().lastMix;
      return ok(`Added synth track "${trk.name}" (id: ${trk.id}) at ${trk.startTimeSec}s. Mix duration: ${mix.durationSec.toFixed(2)}s.`);
    },
  },
  {
    name: "audio_add_sample_track",
    description:
      "Load a raw audio file from the Raw Asset Vault (vaultId) or from disk (path) onto the multi-track mixer timeline with trim, pitch-shift semitones, reverse, fades, pan, gain, and FX.",
    inputSchema: {
      type: "object",
      properties: {
        vaultId: { type: "string", description: "Asset ID from vault_list (category: 'audio')" },
        path: { type: "string", description: "Absolute file path to a .wav/.ogg/.mp3 file" },
        name: { type: "string" },
        startTimeSec: { type: "number", minimum: 0, maximum: 10 },
        gain: { type: "number", minimum: 0, maximum: 1.5 },
        pan: { type: "number", minimum: -1, maximum: 1 },
        trimStartSec: { type: "number", minimum: 0 },
        trimEndSec: { type: "number", minimum: 0 },
        pitchSemitones: { type: "number", minimum: -24, maximum: 24 },
        reverse: { type: "boolean" },
        reverbWet: { type: "number", minimum: 0, maximum: 0.8 },
        drive: { type: "number", minimum: 0, maximum: 1 },
      },
    },
    run: async (a) => {
      try {
        let bytes: Uint8Array;
        let sampleName = "sample.wav";
        let vId: string | undefined;
        if (typeof a.vaultId === "string" && a.vaultId) {
          const vs = useVaultStore.getState();
          if (!vs.loaded) await vs.loadFromDisk();
          const meta = vs.items.find((x) => x.id === a.vaultId || x.name === a.vaultId);
          if (!meta) return err(`Vault item "${a.vaultId}" not found.`);
          bytes = await vs.readBytes(meta.id);
          sampleName = meta.name;
          vId = meta.id;
        } else if (typeof a.path === "string" && a.path) {
          if (!native) return err("Reading disk paths requires Oxel desktop app (or ingest into Raw Vault first).");
          bytes = await readFile(a.path);
          sampleName = basename(a.path);
        } else {
          return err('Provide either "vaultId" or "path".');
        }

        const decoded = await decodeAudioBytes(bytes, sampleName, vId);
        const st = useAudioStudioStore.getState();
        const trk = st.addSampleTrack(
          decoded,
          typeof a.name === "string" ? a.name : undefined,
          {
            trimStartSec: typeof a.trimStartSec === "number" ? a.trimStartSec : 0,
            trimEndSec: typeof a.trimEndSec === "number" ? a.trimEndSec : 0,
            pitchSemitones: typeof a.pitchSemitones === "number" ? a.pitchSemitones : 0,
            reverse: Boolean(a.reverse),
          },
          {
            startTimeSec: typeof a.startTimeSec === "number" ? a.startTimeSec : 0,
            gain: typeof a.gain === "number" ? a.gain : 0.85,
            pan: typeof a.pan === "number" ? a.pan : 0,
            fx: {
              drive: typeof a.drive === "number" ? a.drive : 0,
              bitDepth: 16,
              downsample: 1,
              delaySec: 0.14,
              delayFeedback: 0.3,
              delayMix: 0,
              reverbRoom: 0.55,
              reverbWet: typeof a.reverbWet === "number" ? a.reverbWet : 0,
              lowDb: 0,
              midDb: 0,
              highDb: 0,
            },
          },
        );
        return ok(`Added sample track "${trk.name}" (id: ${trk.id}, ${decoded.durationSec.toFixed(2)}s @ ${decoded.sampleRate} Hz).`);
      } catch (e) {
        return err(e instanceof Error ? e.message : String(e));
      }
    },
  },
  {
    name: "audio_update_track",
    description: "Modify mixer gain, pan, startTimeSec, mute/solo, FX, or remove a track by id.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        remove: { type: "boolean" },
        name: { type: "string" },
        startTimeSec: { type: "number", minimum: 0, maximum: 10 },
        gain: { type: "number", minimum: 0, maximum: 1.5 },
        pan: { type: "number", minimum: -1, maximum: 1 },
        mute: { type: "boolean" },
        solo: { type: "boolean" },
        reverbWet: { type: "number", minimum: 0, maximum: 0.8 },
        delayMix: { type: "number", minimum: 0, maximum: 0.8 },
        drive: { type: "number", minimum: 0, maximum: 1 },
        lowDb: { type: "number", minimum: -18, maximum: 18 },
        midDb: { type: "number", minimum: -18, maximum: 18 },
        highDb: { type: "number", minimum: -18, maximum: 18 },
      },
      required: ["id"],
    },
    run: async (a) => {
      const id = String(a.id);
      const st = useAudioStudioStore.getState();
      if (a.remove === true) {
        return st.removeTrack(id) ? ok(`Removed track ${id}.`) : err(`Track "${id}" not found.`);
      }
      if (!st.project.tracks.some((t) => t.id === id)) return err(`Track "${id}" not found.`);
      st.updateTrack(id, {
        ...(typeof a.name === "string" ? { name: a.name } : {}),
        ...(typeof a.startTimeSec === "number" ? { startTimeSec: a.startTimeSec } : {}),
        ...(typeof a.gain === "number" ? { gain: a.gain } : {}),
        ...(typeof a.pan === "number" ? { pan: a.pan } : {}),
        ...(typeof a.mute === "boolean" ? { mute: a.mute } : {}),
        ...(typeof a.solo === "boolean" ? { solo: a.solo } : {}),
      });
      st.updateTrackFx(id, {
        ...(typeof a.reverbWet === "number" ? { reverbWet: a.reverbWet } : {}),
        ...(typeof a.delayMix === "number" ? { delayMix: a.delayMix } : {}),
        ...(typeof a.drive === "number" ? { drive: a.drive } : {}),
        ...(typeof a.lowDb === "number" ? { lowDb: a.lowDb } : {}),
        ...(typeof a.midDb === "number" ? { midDb: a.midDb } : {}),
        ...(typeof a.highDb === "number" ? { highDb: a.highDb } : {}),
      });
      return ok(`Updated track ${id}.`);
    },
  },
  {
    name: "audio_render_wav",
    description:
      "Render and export the mixed stereo 44.1kHz 16-bit .wav file to disk (and/or save a copy directly into the Raw Asset Vault).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Optional absolute output .wav file path" },
        saveToVault: { type: "boolean", description: "Save rendered .wav into Raw Asset Vault (default true when path omitted)" },
        vaultName: { type: "string", description: "Filename when saving into Raw Vault, e.g. 'boss-roar.wav'" },
      },
    },
    run: async (a) => {
      try {
        const st = useAudioStudioStore.getState();
        const wav = st.exportStereoWavBytes();
        const notes: string[] = [];

        if (typeof a.path === "string" && a.path) {
          if (!native) return err("Writing to disk path requires Oxel desktop app (use saveToVault: true in browser).");
          const outPath = /\.wav$/i.test(a.path) ? a.path : `${a.path}.wav`;
          await writeFile(outPath, wav);
          notes.push(`wrote ${outPath}`);
        }

        const saveVault = typeof a.saveToVault === "boolean" ? a.saveToVault : !a.path;
        if (saveVault) {
          const vName = typeof a.vaultName === "string" && a.vaultName
            ? (/\.wav$/i.test(a.vaultName) ? a.vaultName : `${a.vaultName}.wav`)
            : `${st.project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "mix"}.wav`;
          const meta = await useVaultStore.getState().ingestBytes(vName, wav, ["rendered-mix"]);
          notes.push(`saved to Raw Vault as "${meta.name}" (id: ${meta.id})`);
        }

        return ok(`Rendered stereo WAV (${st.lastMix.durationSec.toFixed(2)}s, ${(wav.byteLength / 1024).toFixed(1)} KB): ${notes.join(", ")}.`);
      } catch (e) {
        return err(e instanceof Error ? e.message : String(e));
      }
    },
  },
];
