import {
  encodeStereoWav,
  renderSampleClip,
  renderSynthPatch,
  DEFAULT_SAMPLE_PARAMS,
  type FilterKind,
  type LfoTarget,
  type StudioPresetId,
  type StudioWave,
} from "@oxel/core";
import {
  Archive,
  Copy,
  Download,
  Play,
  Plus,
  Shuffle,
  Sliders,
  Square,
  Trash2,
  Upload,
  Volume2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { download, native, pickSave, writeFile } from "../../native";
import { useVaultStore } from "../vault/vault-store";
import { decodeAudioBytes, useAudioStudioStore } from "./audio-store";

interface Props {
  open: boolean;
  onClose(): void;
  embedded?: boolean;
}

const PRESETS: Array<{ id: StudioPresetId; label: string }> = [
  { id: "sword-slash", label: "Sword Slash" },
  { id: "magic-cast", label: "Arcane Cast" },
  { id: "coin-pickup", label: "Coin Chime" },
  { id: "explosion-heavy", label: "Explosion" },
  { id: "laser-blaster", label: "Plasma Laser" },
  { id: "footstep-thud", label: "Footstep" },
  { id: "ui-confirm", label: "UI Confirm" },
  { id: "powerup-chord", label: "Powerup" },
];

const WAVES: StudioWave[] = [
  "sine",
  "triangle",
  "sawtooth",
  "square",
  "pulse",
  "white-noise",
  "pink-noise",
  "bit-noise",
];

type InspectorTab = "osc" | "adsr-filter" | "fx" | "master";

export function SfxModal({ open, onClose, embedded }: Props) {
  const {
    project,
    selectedTrackId,
    lastMix,
    loadPreset,
    setProjectName,
    setMasterGain,
    updateMasterFx,
    selectTrack,
    addSynthTrack,
    addSampleTrack,
    duplicateTrack,
    updateTrack,
    updateTrackSynth,
    updateTrackFx,
    updateTrackSampleParams,
    removeTrack,
    exportStereoWavBytes,
  } = useAudioStudioStore();

  const vaultItems = useVaultStore((s) => s.items);
  const vaultLoaded = useVaultStore((s) => s.loaded);

  const [tab, setTab] = useState<InspectorTab>("osc");
  const [notice, setNotice] = useState("");
  const [playing, setPlaying] = useState(false);
  const [arpInput, setArpInput] = useState("");
  const [vaultPickerOpen, setVaultPickerOpen] = useState(false);

  const waveCanvasRef = useRef<HTMLCanvasElement>(null);
  const adsrCanvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeCtxRef = useRef<AudioContext | null>(null);

  const selectedTrack = project.tracks.find((t) => t.id === selectedTrackId) ?? project.tracks[0] ?? null;

  useEffect(() => {
    if (open && !vaultLoaded) {
      void useVaultStore.getState().loadFromDisk();
    }
  }, [open, vaultLoaded]);

  useEffect(() => {
    if (selectedTrack?.synth) {
      setArpInput(selectedTrack.synth.arpeggioSemitones.join(", "));
    }
  }, [selectedTrack?.id, selectedTrack?.synth?.arpeggioSemitones.join(",")]);

  // Stop audio on unmount/close
  useEffect(() => {
    if (!open && activeCtxRef.current) {
      void activeCtxRef.current.close().catch(() => {});
      activeCtxRef.current = null;
      setPlaying(false);
    }
  }, [open]);

  // Draw stereo waveform + track timeline bars
  useEffect(() => {
    if (!open || !waveCanvasRef.current) return;
    const c = waveCanvasRef.current;
    const ctx = c.getContext("2d")!;
    const W = c.width;
    const H = c.height;
    ctx.fillStyle = "#111216";
    ctx.fillRect(0, 0, W, H);

    // Center line & grid
    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.beginPath();
    for (let x = 0; x < W; x += 64) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
    }
    ctx.moveTo(0, H / 2);
    ctx.lineTo(W, H / 2);
    ctx.stroke();

    const L = lastMix.left;
    const R = lastMix.right;
    if (L.length > 0) {
      const step = Math.max(1, Math.floor(L.length / W));
      // Left channel (top half / ember)
      ctx.strokeStyle = "#f2662e";
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      for (let x = 0; x < W; x++) {
        const start = Math.floor((x / W) * L.length);
        let min = 0, max = 0;
        for (let j = 0; j < step && start + j < L.length; j++) {
          const v = (L[start + j]! + R[start + j]!) * 0.5;
          if (v < min) min = v;
          if (v > max) max = v;
        }
        const y1 = H / 2 - max * (H * 0.44);
        const y2 = H / 2 - min * (H * 0.44);
        ctx.moveTo(x, y1);
        ctx.lineTo(x, Math.max(y1 + 1, y2));
      }
      ctx.stroke();
    }

    // Track start markers along bottom 14px
    const totalDur = Math.max(0.1, lastMix.durationSec);
    project.tracks.forEach((trk, idx) => {
      const x0 = Math.round((trk.startTimeSec / totalDur) * W);
      ctx.fillStyle = trk.id === selectedTrack?.id ? "rgba(242,102,46,0.85)" : "rgba(255,255,255,0.22)";
      ctx.fillRect(x0, H - 12 + (idx % 2) * 5, Math.max(16, Math.round(W * 0.12)), 4);
    });
  }, [open, lastMix, project.tracks, selectedTrack?.id]);

  // Draw ADSR envelope preview when on adsr-filter tab
  const effectiveTab: InspectorTab =
    selectedTrack?.kind === "sample" && tab === "adsr-filter" ? "osc" : tab;

  useEffect(() => {
    if (!open || effectiveTab !== "adsr-filter" || !adsrCanvasRef.current || !selectedTrack?.synth) return;
    const c = adsrCanvasRef.current;
    const ctx = c.getContext("2d")!;
    const W = c.width;
    const H = c.height;
    ctx.fillStyle = "#131419";
    ctx.fillRect(0, 0, W, H);
    const { attack, hold, decay, sustainLevel, sustainHold, release } = selectedTrack.synth.adsr;
    const total = Math.max(0.05, attack + hold + decay + sustainHold + release);
    const xOf = (t: number) => 8 + ((W - 16) * t) / total;
    const yOf = (lvl: number) => H - 8 - (H - 16) * lvl;

    ctx.strokeStyle = "#f2662e";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(xOf(0), yOf(0));
    ctx.lineTo(xOf(attack), yOf(1));
    ctx.lineTo(xOf(attack + hold), yOf(1));
    ctx.lineTo(xOf(attack + hold + decay), yOf(sustainLevel));
    ctx.lineTo(xOf(attack + hold + decay + sustainHold), yOf(sustainLevel));
    ctx.lineTo(xOf(total), yOf(0));
    ctx.stroke();
  }, [open, effectiveTab, selectedTrack]);

  if (!open && !embedded) return null;

  const stopPlayback = () => {
    if (activeCtxRef.current) {
      void activeCtxRef.current.close().catch(() => {});
      activeCtxRef.current = null;
    }
    setPlaying(false);
  };

  const playBuffers = (left: Float32Array, right: Float32Array, sampleRate: number) => {
    stopPlayback();
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx({ sampleRate });
      activeCtxRef.current = ctx;
      const buf = ctx.createBuffer(2, left.length, sampleRate);
      buf.getChannelData(0).set(left);
      buf.getChannelData(1).set(right);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      setPlaying(true);
      src.onended = () => {
        if (activeCtxRef.current === ctx) {
          activeCtxRef.current = null;
          setPlaying(false);
        }
        void ctx.close().catch(() => {});
      };
      src.start();
    } catch (e) {
      setNotice(`Playback error: ${String(e)}`);
      setPlaying(false);
    }
  };

  const playMix = () => playBuffers(lastMix.left, lastMix.right, lastMix.sampleRate);

  const playSelectedTrack = () => {
    if (!selectedTrack) return;
    const sr = project.sampleRate || 44100;
    if (selectedTrack.kind === "synth" && selectedTrack.synth) {
      const mono = renderSynthPatch(selectedTrack.synth, sr);
      playBuffers(mono, mono, sr);
    } else if (selectedTrack.kind === "sample" && selectedTrack.sample) {
      const clip = renderSampleClip(selectedTrack.sample, selectedTrack.sampleParams ?? DEFAULT_SAMPLE_PARAMS, sr);
      playBuffers(clip.left, clip.right, sr);
    }
  };

  const randomizeSelectedSynth = () => {
    if (!selectedTrack?.synth) return;
    const waveA = WAVES[Math.floor(Math.random() * 5)]!;
    const waveB = WAVES[Math.floor(Math.random() * WAVES.length)]!;
    updateTrackSynth(selectedTrack.id, {
      oscAWave: waveA,
      oscBWave: waveB,
      oscBMix: Number((Math.random() * 0.6).toFixed(2)),
      fmAmount: Math.random() < 0.4 ? Math.round(Math.random() * 500) : 0,
      freqHz: Math.round(90 + Math.random() * 1100),
      endFreqHz: Math.random() < 0.5 ? Math.round(50 + Math.random() * 900) : 0,
      adsr: {
        ...selectedTrack.synth.adsr,
        attack: Number((Math.random() * 0.04).toFixed(3)),
        decay: Number((0.06 + Math.random() * 0.32).toFixed(2)),
        release: Number((0.06 + Math.random() * 0.3).toFixed(2)),
      },
      filter: {
        ...selectedTrack.synth.filter,
        cutoffHz: Math.round(500 + Math.random() * 6500),
        q: Number((0.8 + Math.random() * 4).toFixed(1)),
      },
    });
  };

  const handleFileUpload = async (files: FileList | null) => {
    if (!files?.length) return;
    for (const f of Array.from(files)) {
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const sample = await decodeAudioBytes(bytes, f.name);
        addSampleTrack(sample);
        setNotice(`Added sample track "${f.name}" (${sample.durationSec.toFixed(2)}s).`);
      } catch (e) {
        setNotice(`Could not decode ${f.name}: ${String(e)}`);
      }
    }
  };

  const handleAddFromVault = async (vaultId: string) => {
    try {
      const vs = useVaultStore.getState();
      const item = vs.items.find((x) => x.id === vaultId);
      if (!item) return;
      const bytes = await vs.readBytes(vaultId);
      const sample = await decodeAudioBytes(bytes, item.name, item.id);
      addSampleTrack(sample);
      setVaultPickerOpen(false);
      setNotice(`Mixed vault audio "${item.name}" onto timeline.`);
    } catch (e) {
      setNotice(`Vault audio error: ${String(e)}`);
    }
  };

  const handleSaveToVault = async () => {
    const wav = exportStereoWavBytes();
    const fname = `${project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "sfx-mix"}.wav`;
    const meta = await useVaultStore.getState().ingestBytes(fname, wav, ["sfx-studio"]);
    setNotice(`Saved "${meta.name}" to Raw Asset Vault (${meta.summary}).`);
  };

  const handleExportWav = async () => {
    const wav = exportStereoWavBytes();
    const fname = `${project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "sfx-mix"}.wav`;
    if (native) {
      const p = await pickSave(fname, [{ name: "Stereo WAV (44.1kHz 16-bit)", extensions: ["wav"] }]);
      if (!p) return;
      const out = /\.wav$/i.test(p) ? p : `${p}.wav`;
      await writeFile(out, wav);
      setNotice(`Exported ${out}`);
    } else {
      download(fname, wav, "audio/wav");
      setNotice(`Downloaded ${fname}`);
    }
  };

  void encodeStereoWav;
  const audioVaultItems = vaultItems.filter((it) => it.category === "audio");
  const peakDb = (20 * Math.log10(Math.max(1e-4, Math.max(lastMix.peakL, lastMix.peakR)))).toFixed(1);

  return (
    <div className={embedded ? "tab-studio-wrap" : "scrim"} onMouseDown={(e) => !embedded && e.target === e.currentTarget && onClose()}>
      <div
        className={`modal${embedded ? " embedded-studio" : ""}`}
        style={{ width: embedded ? "min(1180px, 100%)" : "min(980px, calc(100vw - 32px))", maxHeight: embedded ? "100%" : "calc(100vh - 36px)", display: "flex", flexDirection: "column" }}
      >
        <header>
          <Volume2 size={15} strokeWidth={1.5} />
          <h2>Audio &amp; SFX Studio</h2>
          <input
            className="field sm"
            style={{ width: 156 }}
            value={project.name}
            onChange={(e) => setProjectName(e.target.value)}
            aria-label="Audio project name"
          />
          <span className="mono muted" style={{ fontSize: 11, whiteSpace: "nowrap" }}>
            {lastMix.durationSec.toFixed(2)}s · {lastMix.sampleRate / 1000}kHz Stereo · Peak {peakDb} dB
          </span>
          <span className="grow" />
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            {playing ? (
              <button className="btn sm danger" onClick={stopPlayback}>
                <Square size={12} /> Stop
              </button>
            ) : (
              <button className="btn sm primary" onClick={playMix}>
                <Play size={12} /> Play Mix
              </button>
            )}
            <button className="btn sm" onClick={() => void handleSaveToVault()} title="Save rendered WAV into Raw Asset Vault">
              <Archive size={13} /> To Vault
            </button>
            <button className="btn sm" onClick={() => void handleExportWav()}>
              <Download size={13} /> Export .wav
            </button>
            <button className="icon-btn" onClick={onClose} aria-label="Close Audio Studio">
              <X size={15} />
            </button>
          </div>
        </header>

        <div style={{ padding: "12px 16px", overflowY: "auto", display: "flex", flexDirection: "column", gap: 10 }}>
          {/* Preset Strip */}
          <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
            <span className="muted" style={{ fontSize: 11, marginRight: 4 }}>Presets:</span>
            {PRESETS.map((p) => (
              <button
                key={p.id}
                className="btn sm ghost"
                onClick={() => {
                  loadPreset(p.id);
                  setTimeout(() => {
                    const m = useAudioStudioStore.getState().lastMix;
                    playBuffers(m.left, m.right, m.sampleRate);
                  }, 10);
                }}
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* Master Stereo Oscilloscope & Timeline Canvas */}
          <div style={{ border: "1px solid var(--line)", borderRadius: 8, overflow: "hidden", background: "#111216" }}>
            <canvas
              ref={waveCanvasRef}
              width={880}
              height={92}
              style={{ width: "100%", height: 92, display: "block", cursor: "pointer" }}
              title="Click to audition full stereo mix"
              onClick={playMix}
            />
          </div>

          {/* Main 2-Column DAW Body: Left = Multi-Track Mixer, Right = Deep Track/Master Inspector */}
          <div style={{ display: "grid", gridTemplateColumns: "356px minmax(0, 1fr)", gap: 12, alignItems: "start" }}>
            {/* Left: Multi-Track Mixer Rack */}
            <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 10, background: "var(--bg)", display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 4 }}>
                <span className="mono muted" style={{ fontSize: 11 }}>TRACKS ({project.tracks.length}/16)</span>
                <div className="row" style={{ gap: 4 }}>
                  <button className="btn sm" onClick={() => addSynthTrack(`Synth ${project.tracks.length + 1}`)}>
                    <Plus size={12} /> Synth
                  </button>
                  <button className="btn sm" onClick={() => fileInputRef.current?.click()} title="Import .wav / .ogg / .mp3">
                    <Upload size={12} /> Audio
                  </button>
                  <button
                    className="btn sm ghost"
                    onClick={() => setVaultPickerOpen((v) => !v)}
                    title="Load audio sample from Raw Asset Vault"
                  >
                    <Archive size={12} /> Vault ({audioVaultItems.length})
                  </button>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="audio/*,.wav,.ogg,.mp3,.flac"
                  multiple
                  style={{ display: "none" }}
                  onChange={(e) => void handleFileUpload(e.target.files)}
                />
              </div>

              {vaultPickerOpen && (
                <div style={{ border: "1px solid var(--line)", borderRadius: 6, padding: 6, maxHeight: 110, overflowY: "auto", fontSize: 11 }}>
                  {audioVaultItems.length === 0 ? (
                    <span className="muted">No audio files in Raw Vault yet. Drop .wav/.ogg/.mp3 into Vault or click Audio above.</span>
                  ) : (
                    audioVaultItems.map((it) => (
                      <div key={it.id} className="row" style={{ justifyContent: "space-between", padding: "3px 4px" }}>
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{it.name}</span>
                        <button className="btn sm primary" onClick={() => void handleAddFromVault(it.id)}>Add</button>
                      </div>
                    ))
                  )}
                </div>
              )}

              <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 310, overflowY: "auto" }}>
                {project.tracks.map((trk) => {
                  const active = trk.id === selectedTrack?.id;
                  return (
                    <div
                      key={trk.id}
                      onClick={() => selectTrack(trk.id)}
                      style={{
                        border: `1px solid ${active ? "var(--accent)" : "var(--line)"}`,
                        borderRadius: 6,
                        padding: 8,
                        background: active ? "rgba(242,102,46,0.08)" : "var(--card)",
                        cursor: "pointer",
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                        minWidth: 0,
                      }}
                    >
                      <div className="row" style={{ gap: 5 }}>
                        <span className="mono" style={{ fontSize: 10, padding: "1px 5px", borderRadius: 4, background: "var(--raised)" }}>
                          {trk.kind === "synth" ? "SYN" : "SMP"}
                        </span>
                        <input
                          className="field sm"
                          style={{ flex: 1, minWidth: 0, height: 22, fontSize: 12 }}
                          value={trk.name}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => updateTrack(trk.id, { name: e.target.value })}
                        />
                        <button
                          className={`btn sm ${trk.mute ? "danger" : "ghost"}`}
                          style={{ padding: "0 6px", height: 22 }}
                          title="Mute track"
                          onClick={(e) => {
                            e.stopPropagation();
                            updateTrack(trk.id, { mute: !trk.mute });
                          }}
                        >
                          M
                        </button>
                        <button
                          className={`btn sm ${trk.solo ? "primary" : "ghost"}`}
                          style={{ padding: "0 6px", height: 22 }}
                          title="Solo track"
                          onClick={(e) => {
                            e.stopPropagation();
                            updateTrack(trk.id, { solo: !trk.solo });
                          }}
                        >
                          S
                        </button>
                        <button
                          className="icon-btn"
                          style={{ width: 22, height: 22 }}
                          title="Duplicate track"
                          onClick={(e) => {
                            e.stopPropagation();
                            duplicateTrack(trk.id);
                          }}
                        >
                          <Copy size={12} />
                        </button>
                        <button
                          className="icon-btn"
                          style={{ width: 22, height: 22 }}
                          title="Delete track"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeTrack(trk.id);
                          }}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>

                      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr)", gap: 8, fontSize: 10 }} onClick={(e) => e.stopPropagation()}>
                        <label style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                          <span className="muted">Vol {Math.round(trk.gain * 100)}%</span>
                          <input
                            type="range"
                            min={0}
                            max={1.4}
                            step={0.02}
                            value={trk.gain}
                            onChange={(e) => updateTrack(trk.id, { gain: Number(e.target.value) })}
                          />
                        </label>
                        <label style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                          <span className="muted">Pan {trk.pan === 0 ? "C" : trk.pan < 0 ? `L${Math.round(-trk.pan * 100)}` : `R${Math.round(trk.pan * 100)}`}</span>
                          <input
                            type="range"
                            min={-1}
                            max={1}
                            step={0.05}
                            value={trk.pan}
                            onChange={(e) => updateTrack(trk.id, { pan: Number(e.target.value) })}
                          />
                        </label>
                        <label style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                          <span className="muted">Offset {trk.startTimeSec.toFixed(2)}s</span>
                          <input
                            type="range"
                            min={0}
                            max={2.5}
                            step={0.01}
                            value={trk.startTimeSec}
                            onChange={(e) => updateTrack(trk.id, { startTimeSec: Number(e.target.value) })}
                          />
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right: Deep Parameter Inspector */}
            <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 12, background: "var(--bg)", display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, borderBottom: "1px solid var(--line)", paddingBottom: 8, flexWrap: "wrap" }}>
                <Sliders size={13} />
                <div className="seg">
                  <button className={effectiveTab === "osc" ? "on" : ""} onClick={() => setTab("osc")}>
                    {selectedTrack?.kind === "sample" ? "Sample Clip" : "Osc & Pitch"}
                  </button>
                  {selectedTrack?.kind === "synth" && (
                    <button className={effectiveTab === "adsr-filter" ? "on" : ""} onClick={() => setTab("adsr-filter")}>
                      ADSR &amp; Filter
                    </button>
                  )}
                  <button className={effectiveTab === "fx" ? "on" : ""} onClick={() => setTab("fx")}>
                    Track FX &amp; EQ
                  </button>
                  <button className={effectiveTab === "master" ? "on" : ""} onClick={() => setTab("master")}>
                    Master Bus
                  </button>
                </div>

                {selectedTrack && (
                  <div style={{ display: "flex", alignItems: "center", marginLeft: "auto", gap: 4 }}>
                    {selectedTrack.kind === "synth" && (
                      <button className="btn sm ghost" onClick={randomizeSelectedSynth} title="Randomize selected synth layer">
                        <Shuffle size={12} /> Dice
                      </button>
                    )}
                    <button className="btn sm" onClick={playSelectedTrack} title="Audition selected track alone">
                      <Play size={12} /> Solo Play
                    </button>
                  </div>
                )}
              </div>

              {!selectedTrack && effectiveTab !== "master" ? (
                <p className="muted" style={{ margin: 0, fontSize: 12 }}>Add or select a track on the left to sculpt its sound.</p>
              ) : effectiveTab === "master" ? (
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, fontSize: 12 }}>
                  <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span>Master Gain ({Math.round(project.masterGain * 100)}%)</span>
                    <input type="range" min={0.1} max={1.5} step={0.02} value={project.masterGain} onChange={(e) => setMasterGain(Number(e.target.value))} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span>Master Reverb Wet ({Math.round(project.masterFx.reverbWet * 100)}%)</span>
                    <input type="range" min={0} max={0.8} step={0.02} value={project.masterFx.reverbWet} onChange={(e) => updateMasterFx({ reverbWet: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span>Master Low EQ ({project.masterFx.lowDb} dB)</span>
                    <input type="range" min={-15} max={15} step={1} value={project.masterFx.lowDb} onChange={(e) => updateMasterFx({ lowDb: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span>Master High EQ ({project.masterFx.highDb} dB)</span>
                    <input type="range" min={-15} max={15} step={1} value={project.masterFx.highDb} onChange={(e) => updateMasterFx({ highDb: Number(e.target.value) })} />
                  </label>
                </div>
              ) : effectiveTab === "osc" && selectedTrack?.kind === "sample" && selectedTrack.sample && selectedTrack.sampleParams ? (
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, fontSize: 12 }}>
                  <div style={{ gridColumn: "1 / -1", fontSize: 11 }} className="mono muted">
                    Source: {selectedTrack.sample.name} · {selectedTrack.sample.durationSec.toFixed(2)}s · {selectedTrack.sample.sampleRate} Hz
                  </div>
                  <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <span>Pitch Shift ({selectedTrack.sampleParams.pitchSemitones} st)</span>
                    <input type="range" min={-24} max={24} step={0.5} value={selectedTrack.sampleParams.pitchSemitones} onChange={(e) => updateTrackSampleParams(selectedTrack.id, { pitchSemitones: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <span>Trim Start ({selectedTrack.sampleParams.trimStartSec.toFixed(2)}s)</span>
                    <input type="range" min={0} max={Math.max(0.05, selectedTrack.sample.durationSec - 0.02)} step={0.01} value={selectedTrack.sampleParams.trimStartSec} onChange={(e) => updateTrackSampleParams(selectedTrack.id, { trimStartSec: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <span>Trim End ({selectedTrack.sampleParams.trimEndSec > 0 ? selectedTrack.sampleParams.trimEndSec.toFixed(2) : selectedTrack.sample.durationSec.toFixed(2)}s)</span>
                    <input type="range" min={0} max={selectedTrack.sample.durationSec} step={0.01} value={selectedTrack.sampleParams.trimEndSec} onChange={(e) => updateTrackSampleParams(selectedTrack.id, { trimEndSec: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <span>Fade Out ({selectedTrack.sampleParams.fadeOutSec.toFixed(2)}s)</span>
                    <input type="range" min={0} max={0.5} step={0.01} value={selectedTrack.sampleParams.fadeOutSec} onChange={(e) => updateTrackSampleParams(selectedTrack.id, { fadeOutSec: Number(e.target.value) })} />
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={selectedTrack.sampleParams.reverse} onChange={(e) => updateTrackSampleParams(selectedTrack.id, { reverse: e.target.checked })} />
                    Reverse Sample Playback
                  </label>
                </div>
              ) : effectiveTab === "osc" && selectedTrack?.synth ? (
                <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 10, fontSize: 12 }}>
                  <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span>Osc A</span>
                    <select className="field sm" style={{ width: 132 }} value={selectedTrack.synth.oscAWave} onChange={(e) => updateTrackSynth(selectedTrack.id, { oscAWave: e.target.value as StudioWave })}>
                      {WAVES.map((w) => <option key={w} value={w}>{w}</option>)}
                    </select>
                  </label>
                  <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span>Osc B</span>
                    <select className="field sm" style={{ width: 132 }} value={selectedTrack.synth.oscBWave} onChange={(e) => updateTrackSynth(selectedTrack.id, { oscBWave: e.target.value as StudioWave })}>
                      {WAVES.map((w) => <option key={w} value={w}>{w}</option>)}
                    </select>
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <span>Base Freq ({Math.round(selectedTrack.synth.freqHz)} Hz)</span>
                    <input type="range" min={30} max={2400} value={selectedTrack.synth.freqHz} onChange={(e) => updateTrackSynth(selectedTrack.id, { freqHz: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <span>Pitch Target ({Math.round(selectedTrack.synth.endFreqHz)} Hz)</span>
                    <input type="range" min={0} max={2400} value={selectedTrack.synth.endFreqHz} onChange={(e) => updateTrackSynth(selectedTrack.id, { endFreqHz: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <span>Osc B Mix ({Math.round(selectedTrack.synth.oscBMix * 100)}%)</span>
                    <input type="range" min={0} max={1} step={0.02} value={selectedTrack.synth.oscBMix} onChange={(e) => updateTrackSynth(selectedTrack.id, { oscBMix: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <span>FM Mod ({Math.round(selectedTrack.synth.fmAmount)} Hz)</span>
                    <input type="range" min={0} max={1000} step={5} value={selectedTrack.synth.fmAmount} onChange={(e) => updateTrackSynth(selectedTrack.id, { fmAmount: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <span>Osc B Detune ({selectedTrack.synth.oscBDetuneCents} ct)</span>
                    <input type="range" min={-1200} max={2400} step={5} value={selectedTrack.synth.oscBDetuneCents} onChange={(e) => updateTrackSynth(selectedTrack.id, { oscBDetuneCents: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <span>Pitch Slide ({selectedTrack.synth.slideHzPerSec} Hz/s)</span>
                    <input type="range" min={-2000} max={2000} step={10} value={selectedTrack.synth.slideHzPerSec} onChange={(e) => updateTrackSynth(selectedTrack.id, { slideHzPerSec: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <span>Arp Semitones (comma-sep, e.g. 0,4,7,12)</span>
                    <input
                      className="field sm mono"
                      placeholder="0, 4, 7, 12"
                      value={arpInput}
                      onChange={(e) => {
                        setArpInput(e.target.value);
                        const nums = e.target.value
                          .split(",")
                          .map((s) => Number(s.trim()))
                          .filter((n) => Number.isFinite(n));
                        updateTrackSynth(selectedTrack.id, { arpeggioSemitones: nums });
                      }}
                    />
                  </label>
                  <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span>LFO Target</span>
                    <select
                      className="field sm"
                      style={{ width: 140 }}
                      value={selectedTrack.synth.lfo.target}
                      onChange={(e) => updateTrackSynth(selectedTrack.id, { lfo: { ...selectedTrack.synth!.lfo, target: e.target.value as LfoTarget } })}
                    >
                      <option value="none">off</option>
                      <option value="pitch">pitch (vibrato)</option>
                      <option value="filter">filter (wobble)</option>
                      <option value="amp">amp (tremolo)</option>
                    </select>
                  </label>
                </div>
              ) : effectiveTab === "adsr-filter" && selectedTrack?.synth ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 10, fontSize: 12 }}>
                  <canvas ref={adsrCanvasRef} width={480} height={62} style={{ width: "100%", height: 62, borderRadius: 6, border: "1px solid var(--line)" }} />
                  <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr)", gap: 8 }}>
                    <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      <span>Attack ({selectedTrack.synth.adsr.attack.toFixed(3)}s)</span>
                      <input type="range" min={0} max={0.5} step={0.002} value={selectedTrack.synth.adsr.attack} onChange={(e) => updateTrackSynth(selectedTrack.id, { adsr: { ...selectedTrack.synth!.adsr, attack: Number(e.target.value) } })} />
                    </label>
                    <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      <span>Decay ({selectedTrack.synth.adsr.decay.toFixed(2)}s)</span>
                      <input type="range" min={0.01} max={1.2} step={0.01} value={selectedTrack.synth.adsr.decay} onChange={(e) => updateTrackSynth(selectedTrack.id, { adsr: { ...selectedTrack.synth!.adsr, decay: Number(e.target.value) } })} />
                    </label>
                    <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      <span>Sustain ({Math.round(selectedTrack.synth.adsr.sustainLevel * 100)}%)</span>
                      <input type="range" min={0} max={1} step={0.02} value={selectedTrack.synth.adsr.sustainLevel} onChange={(e) => updateTrackSynth(selectedTrack.id, { adsr: { ...selectedTrack.synth!.adsr, sustainLevel: Number(e.target.value) } })} />
                    </label>
                    <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      <span>Hold Sus ({selectedTrack.synth.adsr.sustainHold.toFixed(2)}s)</span>
                      <input type="range" min={0} max={1.5} step={0.01} value={selectedTrack.synth.adsr.sustainHold} onChange={(e) => updateTrackSynth(selectedTrack.id, { adsr: { ...selectedTrack.synth!.adsr, sustainHold: Number(e.target.value) } })} />
                    </label>
                    <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      <span>Release ({selectedTrack.synth.adsr.release.toFixed(2)}s)</span>
                      <input type="range" min={0.01} max={1.5} step={0.01} value={selectedTrack.synth.adsr.release} onChange={(e) => updateTrackSynth(selectedTrack.id, { adsr: { ...selectedTrack.synth!.adsr, release: Number(e.target.value) } })} />
                    </label>
                    <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      <span>Filter</span>
                      <select
                        className="field sm"
                        value={selectedTrack.synth.filter.type}
                        onChange={(e) => updateTrackSynth(selectedTrack.id, { filter: { ...selectedTrack.synth!.filter, type: e.target.value as FilterKind } })}
                      >
                        <option value="off">Off</option>
                        <option value="lowpass">Lowpass</option>
                        <option value="highpass">Highpass</option>
                        <option value="bandpass">Bandpass</option>
                        <option value="notch">Notch</option>
                      </select>
                    </label>
                    <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      <span>Cutoff ({Math.round(selectedTrack.synth.filter.cutoffHz)} Hz)</span>
                      <input type="range" min={40} max={12000} step={20} value={selectedTrack.synth.filter.cutoffHz} onChange={(e) => updateTrackSynth(selectedTrack.id, { filter: { ...selectedTrack.synth!.filter, cutoffHz: Number(e.target.value) } })} />
                    </label>
                    <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      <span>Resonance Q ({selectedTrack.synth.filter.q.toFixed(1)})</span>
                      <input type="range" min={0.5} max={10} step={0.1} value={selectedTrack.synth.filter.q} onChange={(e) => updateTrackSynth(selectedTrack.id, { filter: { ...selectedTrack.synth!.filter, q: Number(e.target.value) } })} />
                    </label>
                    <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      <span>Filter Env ({Math.round(selectedTrack.synth.filter.envAmountHz)} Hz)</span>
                      <input type="range" min={-5000} max={6000} step={50} value={selectedTrack.synth.filter.envAmountHz} onChange={(e) => updateTrackSynth(selectedTrack.id, { filter: { ...selectedTrack.synth!.filter, envAmountHz: Number(e.target.value) } })} />
                    </label>
                  </div>
                </div>
              ) : selectedTrack ? (
                <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr)", gap: 10, fontSize: 12 }}>
                  <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <span>Saturation Drive ({Math.round(selectedTrack.fx.drive * 100)}%)</span>
                    <input type="range" min={0} max={1} step={0.02} value={selectedTrack.fx.drive} onChange={(e) => updateTrackFx(selectedTrack.id, { drive: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <span>Bitcrusher ({selectedTrack.fx.bitDepth}-bit)</span>
                    <input type="range" min={2} max={16} step={1} value={selectedTrack.fx.bitDepth} onChange={(e) => updateTrackFx(selectedTrack.id, { bitDepth: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <span>Downsample ({selectedTrack.fx.downsample}×)</span>
                    <input type="range" min={1} max={24} step={1} value={selectedTrack.fx.downsample} onChange={(e) => updateTrackFx(selectedTrack.id, { downsample: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <span>Stereo Delay Mix ({Math.round(selectedTrack.fx.delayMix * 100)}%)</span>
                    <input type="range" min={0} max={0.8} step={0.02} value={selectedTrack.fx.delayMix} onChange={(e) => updateTrackFx(selectedTrack.id, { delayMix: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <span>Delay Time ({selectedTrack.fx.delaySec.toFixed(2)}s)</span>
                    <input type="range" min={0.03} max={0.6} step={0.01} value={selectedTrack.fx.delaySec} onChange={(e) => updateTrackFx(selectedTrack.id, { delaySec: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <span>Reverb Wet ({Math.round(selectedTrack.fx.reverbWet * 100)}%)</span>
                    <input type="range" min={0} max={0.8} step={0.02} value={selectedTrack.fx.reverbWet} onChange={(e) => updateTrackFx(selectedTrack.id, { reverbWet: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <span>Low EQ ({selectedTrack.fx.lowDb} dB)</span>
                    <input type="range" min={-15} max={15} step={1} value={selectedTrack.fx.lowDb} onChange={(e) => updateTrackFx(selectedTrack.id, { lowDb: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <span>Mid EQ ({selectedTrack.fx.midDb} dB)</span>
                    <input type="range" min={-15} max={15} step={1} value={selectedTrack.fx.midDb} onChange={(e) => updateTrackFx(selectedTrack.id, { midDb: Number(e.target.value) })} />
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <span>High EQ ({selectedTrack.fx.highDb} dB)</span>
                    <input type="range" min={-15} max={15} step={1} value={selectedTrack.fx.highDb} onChange={(e) => updateTrackFx(selectedTrack.id, { highDb: Number(e.target.value) })} />
                  </label>
                </div>
              ) : null}
            </div>
          </div>

          {notice && <p className="muted" style={{ fontSize: 12, margin: 0 }}>{notice}</p>}
        </div>
      </div>
    </div>
  );
}
