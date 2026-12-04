import React, { useEffect, useRef, useState } from 'react';
import { Sparkles, Wand2 } from 'lucide-react';
import type { EqBandParams, TrackEffectsParams } from '../../shared/projectTypes';
import { VOCAL_PRESETS } from '../../shared/vocalPresets';
import type { EngineTelemetryPayload } from '../../shared/ipcTypes';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';
import { telemetryStore } from '../stores/telemetryStore';

function evalBiquadMagDb(
  type: 'hpf' | 'lowShelf' | 'peak' | 'highShelf',
  freqHz: number,
  gainDb: number,
  q: number,
  testFreq: number,
  sr = 48000
): number {
  const w0 = (2 * Math.PI * Math.min(sr * 0.48, Math.max(15, freqHz))) / sr;
  const w = (2 * Math.PI * testFreq) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * Math.max(0.1, q));
  const A = Math.pow(10, gainDb / 40);

  let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
  if (type === 'hpf') {
    b0 = (1 + cosW0) / 2; b1 = -(1 + cosW0); b2 = (1 + cosW0) / 2;
    a0 = 1 + alpha; a1 = -2 * cosW0; a2 = 1 - alpha;
  } else if (type === 'peak') {
    b0 = 1 + alpha * A; b1 = -2 * cosW0; b2 = 1 - alpha * A;
    a0 = 1 + alpha / A; a1 = -2 * cosW0; a2 = 1 - alpha / A;
  } else if (type === 'lowShelf') {
    const s = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 - (A - 1) * cosW0 + s);
    b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
    b2 = A * (A + 1 - (A - 1) * cosW0 - s);
    a0 = A + 1 + (A - 1) * cosW0 + s;
    a1 = -2 * (A - 1 + (A + 1) * cosW0);
    a2 = A + 1 + (A - 1) * cosW0 - s;
  } else {
    const s = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 + (A - 1) * cosW0 + s);
    b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
    b2 = A * (A + 1 + (A - 1) * cosW0 - s);
    a0 = A + 1 - (A - 1) * cosW0 + s;
    a1 = 2 * (A - 1 - (A + 1) * cosW0);
    a2 = A + 1 - (A - 1) * cosW0 - s;
  }

  const cos1 = Math.cos(-w);
  const sin1 = Math.sin(-w);
  const cos2 = Math.cos(-2 * w);
  const sin2 = Math.sin(-2 * w);
  const numRe = (b0 + b1 * cos1 + b2 * cos2) / a0;
  const numIm = (b1 * sin1 + b2 * sin2) / a0;
  const denRe = (a0 + a1 * cos1 + a2 * cos2) / a0;
  const denIm = (a1 * sin1 + a2 * sin2) / a0;
  const mag = Math.sqrt((numRe * numRe + numIm * numIm) / Math.max(1e-12, denRe * denRe + denIm * denIm));
  return 20 * Math.log10(Math.max(1e-5, mag));
}

export const EffectsRackWidget: React.FC<WidgetProps> = ({ complexity }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());
  const [denoiseStatus, setDenoiseStatus] = useState<string | null>(null);
  const [denoiseBusy, setDenoiseBusy] = useState(false);
  const eqCanvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);
  useEffect(() => telemetryStore.subscribe(setTelemetry), []);

  const track =
    projSnap.project.tracks.find((t) => t.id === projSnap.selectedTrackId) ??
    projSnap.project.tracks[0];

  const fx = track?.effects;
  const meter = telemetry.trackMeters.find((m) => m.trackId === track?.id);
  const grDb = meter?.gainReductionDb ?? 0;

  useEffect(() => {
    const canvas = eqCanvasRef.current;
    if (!canvas || !fx) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const css = getComputedStyle(document.documentElement);
    const grid = css.getPropertyValue('--vb-timeline-grid').trim() || 'rgba(128,108,184,0.2)';
    const accent = css.getPropertyValue('--vb-accent-primary').trim() || '#A66BE8';

    // 0 dB line
    ctx.strokeStyle = grid;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    ctx.strokeStyle = fx.eq.enabled && !fx.bypassAll ? accent : grid;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let px = 0; px < w; px++) {
      const freq = 20 * Math.pow(1000, px / Math.max(1, w - 1));
      let db = 0;
      if (fx.eq.enabled && !fx.bypassAll) {
        if (fx.eq.hpf.enabled) db += evalBiquadMagDb('hpf', fx.eq.hpf.freqHz, 0, fx.eq.hpf.q, freq);
        if (fx.eq.lowShelf.enabled) db += evalBiquadMagDb('lowShelf', fx.eq.lowShelf.freqHz, fx.eq.lowShelf.gainDb, fx.eq.lowShelf.q, freq);
        if (fx.eq.mid1.enabled) db += evalBiquadMagDb('peak', fx.eq.mid1.freqHz, fx.eq.mid1.gainDb, fx.eq.mid1.q, freq);
        if (fx.eq.mid2.enabled) db += evalBiquadMagDb('peak', fx.eq.mid2.freqHz, fx.eq.mid2.gainDb, fx.eq.mid2.q, freq);
        if (fx.eq.highShelf.enabled) db += evalBiquadMagDb('highShelf', fx.eq.highShelf.freqHz, fx.eq.highShelf.gainDb, fx.eq.highShelf.q, freq);
      }
      const clamped = Math.max(-18, Math.min(18, db));
      const y = h / 2 - (clamped / 18) * (h * 0.44);
      if (px === 0) ctx.moveTo(px, y);
      else ctx.lineTo(px, y);
    }
    ctx.stroke();
  }, [fx]);

  if (!track || !fx) {
    return <div style={{ fontSize: 12 }}>Select a track to edit vocal effects.</div>;
  }

  const updateFx = (next: TrackEffectsParams) => {
    projectStore.updateTrackEffects(track.id, next, true);
  };

  const applyPreset = (presetId: string) => {
    const p = VOCAL_PRESETS.find((v) => v.id === presetId);
    if (p) updateFx(structuredClone(p.effects));
  };

  const runNonDestructiveDenoise = async () => {
    if (!window.vbApi) return;
    const clip =
      track.clips.find((c) => c.id === projSnap.selectedClipId) ?? track.clips[0];
    if (!clip) {
      setDenoiseStatus('Select or place an audio clip on this track first.');
      return;
    }
    const asset = projSnap.project.assets[clip.sourceId];
    if (!asset) return;

    setDenoiseBusy(true);
    setDenoiseStatus(null);
    try {
      const target = await window.vbApi.prepareRecordingPath(projSnap.projectDir, `${track.name}_denoised`);
      const res = (await window.vbApi.engineCall('audio.denoiseWav', {
        inputPath: asset.absolutePath,
        outputPath: target.filePath,
        noiseStartSample: 0,
        noiseEndSample: Math.min(asset.frameCount, Math.round(asset.sampleRate * 0.5)),
        strength: 0.72,
        floorDb: -28
      })) as { outputPath: string; frameCount: number; snrImprovementDb: number };

      await window.vbApi.engineCall('audio.loadSource', {
        sourceId: target.sourceId,
        filePath: res.outputPath
      });

      projectStore.addAssetAndClip(
        track.id,
        {
          sourceId: target.sourceId,
          name: `${clip.name} (Cleaned)`,
          relativePath: target.relativePath,
          absolutePath: res.outputPath,
          sampleRate: projSnap.project.sampleRate,
          originalSampleRate: asset.sampleRate,
          frameCount: res.frameCount,
          isOriginalRecording: false,
          createdAt: new Date().toISOString()
        },
        clip.timelineStartSamples
      );
      setDenoiseStatus(
        `Created cleaned clip (original untouched) · Est. SNR gain +${res.snrImprovementDb.toFixed(1)} dB`
      );
    } catch (e) {
      setDenoiseStatus(e instanceof Error ? e.message : 'Denoise failed.');
    } finally {
      setDenoiseBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <strong style={{ color: track.color }}>{track.name}</strong>
        <select
          className="vb-select"
          value=""
          onChange={(e) => {
            if (e.target.value) applyPreset(e.target.value);
          }}
          style={{ flex: 1, minWidth: 140 }}
        >
          <option value="" disabled>
            Load Vocal Chain Preset (18)...
          </option>
          {VOCAL_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              [{p.category}] {p.name}
            </option>
          ))}
        </select>

        <button
          className={`vb-btn ${fx.bypassAll ? 'vb-btn-primary' : ''}`}
          onClick={() => updateFx({ ...fx, bypassAll: !fx.bypassAll })}
        >
          {fx.bypassAll ? 'Bypassed' : 'Active'}
        </button>

        <button
          className="vb-btn"
          disabled={denoiseBusy}
          onClick={() => void runNonDestructiveDenoise()}
          title="Runs STFT spectral noise reduction into a new clip without altering original audio"
        >
          <Sparkles size={13} /> {denoiseBusy ? 'Cleaning...' : 'Denoise Clip'}
        </button>
      </div>

      {denoiseStatus && <div style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>{denoiseStatus}</div>}

      {/* EQ Magnitude Graph */}
      <canvas
        ref={eqCanvasRef}
        width={420}
        height={64}
        style={{
          width: '100%',
          height: 64,
          borderRadius: 10,
          background: 'var(--vb-timeline-bg)',
          border: '1px solid var(--vb-border)'
        }}
      />

      {/* Module Toggles & Quick Controls */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))', gap: 8 }}>
        {/* Gate */}
        <div className="vb-glass-panel" style={{ padding: 8, borderRadius: 12 }}>
          <label style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
            <span>Noise Gate</span>
            <input
              type="checkbox"
              checked={fx.gate.enabled}
              onChange={(e) => updateFx({ ...fx, gate: { ...fx.gate, enabled: e.target.checked } })}
            />
          </label>
          <label style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4, fontSize: 11 }}>
            <span>Thresh: {fx.gate.thresholdDb} dB</span>
            <input
              type="range"
              min={-72}
              max={-12}
              step={1}
              value={fx.gate.thresholdDb}
              onChange={(e) =>
                updateFx({ ...fx, gate: { ...fx.gate, thresholdDb: Number(e.target.value) } })
              }
            />
          </label>
        </div>

        {/* EQ */}
        <div className="vb-glass-panel" style={{ padding: 8, borderRadius: 12 }}>
          <label style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
            <span>Parametric EQ</span>
            <input
              type="checkbox"
              checked={fx.eq.enabled}
              onChange={(e) => updateFx({ ...fx, eq: { ...fx.eq, enabled: e.target.checked } })}
            />
          </label>
          <label style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4, fontSize: 11 }}>
            <span>HPF: {fx.eq.hpf.freqHz} Hz</span>
            <input
              type="range"
              min={30}
              max={240}
              step={5}
              value={fx.eq.hpf.freqHz}
              onChange={(e) =>
                updateFx({
                  ...fx,
                  eq: { ...fx.eq, hpf: { ...fx.eq.hpf, freqHz: Number(e.target.value) } }
                })
              }
            />
          </label>
          {complexity !== 'simple' && (
            <label style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4, fontSize: 11 }}>
              <span>Presence: {fx.eq.mid2.gainDb.toFixed(1)} dB</span>
              <input
                type="range"
                min={-12}
                max={12}
                step={0.5}
                value={fx.eq.mid2.gainDb}
                onChange={(e) =>
                  updateFx({
                    ...fx,
                    eq: { ...fx.eq, mid2: { ...fx.eq.mid2, gainDb: Number(e.target.value) } }
                  })
                }
              />
            </label>
          )}
        </div>

        {/* De-Esser */}
        <div className="vb-glass-panel" style={{ padding: 8, borderRadius: 12 }}>
          <label style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
            <span>De-Esser</span>
            <input
              type="checkbox"
              checked={fx.deEsser.enabled}
              onChange={(e) => updateFx({ ...fx, deEsser: { ...fx.deEsser, enabled: e.target.checked } })}
            />
          </label>
          <label style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4, fontSize: 11 }}>
            <span>Thresh: {fx.deEsser.thresholdDb} dB</span>
            <input
              type="range"
              min={-40}
              max={-6}
              step={1}
              value={fx.deEsser.thresholdDb}
              onChange={(e) =>
                updateFx({ ...fx, deEsser: { ...fx.deEsser, thresholdDb: Number(e.target.value) } })
              }
            />
          </label>
        </div>

        {/* Compressor */}
        <div className="vb-glass-panel" style={{ padding: 8, borderRadius: 12 }}>
          <label style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
            <span>Compressor {grDb > 0.2 ? `(-${grDb.toFixed(1)} dB)` : ''}</span>
            <input
              type="checkbox"
              checked={fx.compressor.enabled}
              onChange={(e) =>
                updateFx({ ...fx, compressor: { ...fx.compressor, enabled: e.target.checked } })
              }
            />
          </label>
          <label style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4, fontSize: 11 }}>
            <span>Thresh: {fx.compressor.thresholdDb} dB</span>
            <input
              type="range"
              min={-40}
              max={0}
              step={1}
              value={fx.compressor.thresholdDb}
              onChange={(e) =>
                updateFx({
                  ...fx,
                  compressor: { ...fx.compressor, thresholdDb: Number(e.target.value) }
                })
              }
            />
          </label>
          {complexity !== 'simple' && (
            <label style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4, fontSize: 11 }}>
              <span>Ratio: {fx.compressor.ratio.toFixed(1)}:1</span>
              <input
                type="range"
                min={1.2}
                max={12}
                step={0.2}
                value={fx.compressor.ratio}
                onChange={(e) =>
                  updateFx({ ...fx, compressor: { ...fx.compressor, ratio: Number(e.target.value) } })
                }
              />
            </label>
          )}
        </div>

        {/* Saturation */}
        <div className="vb-glass-panel" style={{ padding: 8, borderRadius: 12 }}>
          <label style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
            <span>Warm Saturation</span>
            <input
              type="checkbox"
              checked={fx.saturation.enabled}
              onChange={(e) =>
                updateFx({ ...fx, saturation: { ...fx.saturation, enabled: e.target.checked } })
              }
            />
          </label>
          <label style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4, fontSize: 11 }}>
            <span>Drive: {fx.saturation.driveDb.toFixed(1)} dB</span>
            <input
              type="range"
              min={0}
              max={18}
              step={0.5}
              value={fx.saturation.driveDb}
              onChange={(e) =>
                updateFx({ ...fx, saturation: { ...fx.saturation, driveDb: Number(e.target.value) } })
              }
            />
          </label>
        </div>

        {/* Delay */}
        <div className="vb-glass-panel" style={{ padding: 8, borderRadius: 12 }}>
          <label style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
            <span>Stereo Delay</span>
            <input
              type="checkbox"
              checked={fx.delay.enabled}
              onChange={(e) => updateFx({ ...fx, delay: { ...fx.delay, enabled: e.target.checked } })}
            />
          </label>
          <label style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4, fontSize: 11 }}>
            <span>Mix: {Math.round(fx.delay.wetDryMix * 100)}%</span>
            <input
              type="range"
              min={0}
              max={0.8}
              step={0.02}
              value={fx.delay.wetDryMix}
              onChange={(e) =>
                updateFx({ ...fx, delay: { ...fx.delay, wetDryMix: Number(e.target.value) } })
              }
            />
          </label>
        </div>

        {/* Reverb */}
        <div className="vb-glass-panel" style={{ padding: 8, borderRadius: 12 }}>
          <label style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
            <span>Studio Reverb</span>
            <input
              type="checkbox"
              checked={fx.reverb.enabled}
              onChange={(e) => updateFx({ ...fx, reverb: { ...fx.reverb, enabled: e.target.checked } })}
            />
          </label>
          <label style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4, fontSize: 11 }}>
            <span>Mix: {Math.round(fx.reverb.wetDryMix * 100)}%</span>
            <input
              type="range"
              min={0}
              max={0.85}
              step={0.02}
              value={fx.reverb.wetDryMix}
              onChange={(e) =>
                updateFx({ ...fx, reverb: { ...fx.reverb, wetDryMix: Number(e.target.value) } })
              }
            />
          </label>
          {complexity === 'advanced' && (
            <label style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4, fontSize: 11 }}>
              <span>Size: {Math.round(fx.reverb.roomSize * 100)}%</span>
              <input
                type="range"
                min={0.1}
                max={0.95}
                step={0.02}
                value={fx.reverb.roomSize}
                onChange={(e) =>
                  updateFx({ ...fx, reverb: { ...fx.reverb, roomSize: Number(e.target.value) } })
                }
              />
            </label>
          )}
        </div>
      </div>

      {complexity === 'advanced' && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 11 }}>
          {(['lowShelf', 'mid1', 'highShelf'] as const).map((bKey) => {
            const band: EqBandParams = fx.eq[bKey];
            return (
              <label key={bKey} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <span>{bKey}: {band.gainDb.toFixed(1)}dB</span>
                <input
                  type="range"
                  min={-12}
                  max={12}
                  step={0.5}
                  value={band.gainDb}
                  onChange={(e) =>
                    updateFx({
                      ...fx,
                      eq: { ...fx.eq, [bKey]: { ...band, gainDb: Number(e.target.value) } }
                    })
                  }
                />
              </label>
            );
          })}
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: 'var(--vb-text-muted)' }}>
            <Wand2 size={12} /> All DSP processes in 32-bit float real-time without altering originals.
          </span>
        </div>
      )}
    </div>
  );
};
