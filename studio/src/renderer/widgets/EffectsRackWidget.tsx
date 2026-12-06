import React, { useEffect, useRef, useState } from 'react';
import { Music, Sparkles, Users, Wand2 } from 'lucide-react';
import type { EqBandParams, TrackEffectsParams } from '../../shared/projectTypes';
import { calibrateEffectsForMetrics, VOCAL_PRESETS } from '../../shared/vocalPresets';
import type { EngineTelemetryPayload } from '../../shared/ipcTypes';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';
import { telemetryStore } from '../stores/telemetryStore';
import { workspaceStore } from '../stores/workspaceStore';

function evalBiquadMagDb(
  type: 'hpf' | 'lowShelf' | 'peak' | 'highShelf',
  freqHz: number,
  gainDb: number,
  q: number,
  testFreq: number,
  sr = 48000
): number {
  const safeSr = Math.max(8000, sr);
  const w0 = (2 * Math.PI * Math.min(safeSr * 0.48, Math.max(15, freqHz))) / safeSr;
  const w = (2 * Math.PI * testFreq) / safeSr;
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

export const EffectsRackWidget: React.FC<WidgetProps> = ({ complexity, linkedTrackId }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [wsSnap, setWsSnap] = useState(() => workspaceStore.getSnapshot());
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());
  const [denoiseStatus, setDenoiseStatus] = useState<{ text: string; isError: boolean } | null>(null);
  const [denoiseBusy, setDenoiseBusy] = useState(false);
  const [enhanceStrength, setEnhanceStrength] = useState(0.75);
  const [muteOriginalOnRender, setMuteOriginalOnRender] = useState(true);
  const [canvasWidth, setCanvasWidth] = useState(420);
  const eqCanvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);
  useEffect(() => workspaceStore.subscribe(setWsSnap), []);
  useEffect(() => telemetryStore.subscribe(setTelemetry), []);

  useEffect(() => {
    const el = eqCanvasRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(120, Math.round(entry.contentRect.width));
        setCanvasWidth(w);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const track =
    (linkedTrackId != null ? projSnap.project.tracks.find((t) => t.id === linkedTrackId) : undefined) ??
    projSnap.project.tracks.find((t) => t.id === projSnap.selectedTrackId) ??
    projSnap.project.tracks[0];

  const fx = track?.effects;
  const sr = projSnap.project.sampleRate || 48000;
  const meter = telemetry.trackMeters.find((m) => m.trackId === track?.id);
  const grDb = Number.isFinite(meter?.gainReductionDb) ? meter!.gainReductionDb! : 0;

  useEffect(() => {
    const canvas = eqCanvasRef.current;
    if (!canvas || !fx) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssW = Math.max(120, canvas.clientWidth || canvasWidth);
    const cssH = 64;
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const css = getComputedStyle(document.documentElement);
    const grid = css.getPropertyValue('--vb-timeline-grid').trim() || 'rgba(128,108,184,0.2)';
    const accent = css.getPropertyValue('--vb-accent-primary').trim() || '#7B3AC8';

    // 0 dB line
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, cssH / 2);
    ctx.lineTo(cssW, cssH / 2);
    ctx.stroke();

    ctx.strokeStyle = fx.eq.enabled && !fx.bypassAll ? accent : grid;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let px = 0; px < cssW; px++) {
      const freq = 20 * Math.pow(1000, px / Math.max(1, cssW - 1));
      let db = 0;
      if (fx.eq.enabled && !fx.bypassAll) {
        if (fx.eq.hpf.enabled) db += evalBiquadMagDb('hpf', fx.eq.hpf.freqHz, 0, fx.eq.hpf.q, freq, sr);
        if (fx.eq.lowShelf.enabled) db += evalBiquadMagDb('lowShelf', fx.eq.lowShelf.freqHz, fx.eq.lowShelf.gainDb, fx.eq.lowShelf.q, freq, sr);
        if (fx.eq.mid1.enabled) db += evalBiquadMagDb('peak', fx.eq.mid1.freqHz, fx.eq.mid1.gainDb, fx.eq.mid1.q, freq, sr);
        if (fx.eq.mid2.enabled) db += evalBiquadMagDb('peak', fx.eq.mid2.freqHz, fx.eq.mid2.gainDb, fx.eq.mid2.q, freq, sr);
        if (fx.eq.highShelf.enabled) db += evalBiquadMagDb('highShelf', fx.eq.highShelf.freqHz, fx.eq.highShelf.gainDb, fx.eq.highShelf.q, freq, sr);
      }
      const clamped = Math.max(-18, Math.min(18, db));
      const y = cssH / 2 - (clamped / 18) * (cssH * 0.44);
      if (px === 0) ctx.moveTo(px, y);
      else ctx.lineTo(px, y);
    }
    ctx.stroke();
  }, [fx, sr, canvasWidth, wsSnap.themeId]);

  if (!track || !fx) {
    return <div style={{ fontSize: 12 }}>Select a track to edit vocal effects.</div>;
  }

  // Discrete toggles/presets record undo; sliders checkpoint once onPointerDown/onKeyDown
  const updateFx = (next: TrackEffectsParams, recordUndo = true) => {
    projectStore.updateTrackEffects(track.id, next, recordUndo);
  };
  const beginSliderEdit = () => projectStore.pushUndoCheckpoint();

  const applyPreset = async (presetId: string) => {
    const p = VOCAL_PRESETS.find((v) => v.id === presetId);
    if (!p) return;
    const clip = track.clips.find((c) => c.id === projSnap.selectedClipId) ?? track.clips[0];
    if (window.vbApi && clip) {
      try {
        const m = (await window.vbApi.engineCall('audio.analyzeClipMetrics', {
          sourceId: clip.sourceId,
          startSample: 0,
          endSample: -1
        })) as { activeRmsDb?: number; rmsDb?: number; noiseFloorDb?: number } | null;
        if (m && (typeof m.activeRmsDb === 'number' || typeof m.rmsDb === 'number')) {
          const calibrated = calibrateEffectsForMetrics(p.effects, {
            activeRmsDb: m.activeRmsDb,
            rmsDb: m.rmsDb,
            noiseFloorDb: m.noiseFloorDb,
            clipGainDb: clip.gainDb
          });
          updateFx(calibrated, true);
          setDenoiseStatus({
            text: `Applied '${p.name}' (thresholds auto-calibrated to clip level: gate ${calibrated.gate.thresholdDb} dB, comp ${calibrated.compressor.thresholdDb} dB).`,
            isError: false
          });
          return;
        }
      } catch {
        // Fallback to uncalibrated preset defaults
      }
    }
    updateFx(JSON.parse(JSON.stringify(p.effects)) as TrackEffectsParams, true);
  };

  const runNonDestructiveDenoise = async () => {
    if (!window.vbApi || denoiseBusy) return;
    const clip = track.clips.find((c) => c.id === projSnap.selectedClipId) ?? track.clips[0];
    if (!clip) {
      setDenoiseStatus({ text: 'Select or place an audio clip on this track first.', isError: true });
      return;
    }
    const asset = projSnap.project.assets[clip.sourceId];
    if (!asset?.absolutePath) {
      setDenoiseStatus({ text: 'Audio asset file path is missing.', isError: true });
      return;
    }

    setDenoiseBusy(true);
    setDenoiseStatus({ text: 'Auto-profiling quietest room-tone frames (MMSE-LSA denoise)...', isError: false });
    try {
      const target = window.vbApi.prepareDerivedAudioPath
        ? await window.vbApi.prepareDerivedAudioPath(projSnap.projectDir, 'renders', `${track.name}_denoised`, 'wav')
        : await window.vbApi.prepareRecordingPath(projSnap.projectDir, `${track.name}_denoised`);

      const origSr = asset.originalSampleRate || asset.sampleRate || sr;
      const res = (await window.vbApi.engineCall('audio.denoiseWav', {
        inputPath: asset.absolutePath,
        outputPath: target.filePath,
        autoProfile: true,
        noiseStartSample: 0,
        noiseEndSample: 0,
        strength: Math.max(0.15, Math.min(0.92, enhanceStrength * 0.85)),
        floorDb: -24
      })) as { outputPath: string; frameCount: number; snrImprovementDb?: number };

      const loaded = (await window.vbApi.engineCall('audio.loadSource', {
        sourceId: target.sourceId,
        filePath: res.outputPath
      })) as { frameCount?: number; originalSampleRate?: number };

      const frameCount = Number.isFinite(loaded?.frameCount) ? loaded.frameCount! : res.frameCount;
      if (muteOriginalOnRender) {
        projectStore.updateClip(track.id, clip.id, { muted: true }, true);
      }
      projectStore.addAssetAndClip(
        track.id,
        {
          sourceId: target.sourceId,
          name: `${clip.name} (Cleaned)`,
          relativePath: target.relativePath,
          absolutePath: res.outputPath,
          sampleRate: sr,
          originalSampleRate: loaded?.originalSampleRate ?? origSr,
          frameCount,
          isOriginalRecording: false,
          createdAt: new Date().toISOString()
        },
        clip.timelineStartSamples,
        `${clip.name} (Cleaned)`,
        { gainDb: clip.gainDb }
      );
      const snr = Number.isFinite(res.snrImprovementDb) ? res.snrImprovementDb!.toFixed(1) : '0.0';
      setDenoiseStatus({
        text: `Cleaned clip saved to audio/renders (original ${muteOriginalOnRender ? 'muted & ' : ''}untouched) · Est. SNR +${snr} dB`,
        isError: false
      });
    } catch (e) {
      setDenoiseStatus({
        text: e instanceof Error ? e.message : 'Denoise failed.',
        isError: true
      });
    } finally {
      setDenoiseBusy(false);
    }
  };

  const runVocalEnhance = async (kind: 'ai_48k' | 'cpp_studio') => {
    if (!window.vbApi || denoiseBusy) return;
    const clip = track.clips.find((c) => c.id === projSnap.selectedClipId) ?? track.clips[0];
    if (!clip) {
      setDenoiseStatus({ text: 'Select or record a vocal clip on this track first.', isError: true });
      return;
    }
    const asset = projSnap.project.assets[clip.sourceId];
    if (!asset?.absolutePath) {
      setDenoiseStatus({ text: 'Audio asset file path is missing.', isError: true });
      return;
    }

    setDenoiseBusy(true);
    setDenoiseStatus({
      text:
        kind === 'ai_48k'
          ? 'Running neural LavaSR + UL-UNAS 48 kHz vocal restoration & leveling...'
          : 'Running adaptive C++ vocal polish (auto-level, de-mud, air exciter, comp)...',
      isError: false
    });
    try {
      const suffix = kind === 'ai_48k' ? 'ai_restored_48k' : 'studio_polished';
      const target = window.vbApi.prepareDerivedAudioPath
        ? await window.vbApi.prepareDerivedAudioPath(projSnap.projectDir, 'renders', `${track.name}_${suffix}`, 'wav')
        : await window.vbApi.prepareRecordingPath(projSnap.projectDir, `${track.name}_${suffix}`);

      let outPath = target.filePath;
      let clipTag = kind === 'ai_48k' ? 'AI Restored 48k' : 'Studio Polish';
      let summaryText = '';

      if (kind === 'ai_48k') {
        const aiRes = (await window.vbApi.aiRequest('POST', '/audio/enhance-vocal', {
          input_wav_path: asset.absolutePath,
          output_path: target.filePath,
          mode: 'auto',
          strength: enhanceStrength,
          denoise: true
        })) as { accepted?: boolean; output_path?: string; backend?: string; note?: string; message?: string };
        if (!aiRes?.accepted || !aiRes.output_path) {
          throw new Error(aiRes?.message || 'AI vocal enhancer unavailable.');
        }
        outPath = aiRes.output_path;
        if (!aiRes.backend?.includes('lavasr')) clipTag = 'DSP Restored 48k';
        summaryText = aiRes.note || `Enhanced via ${aiRes.backend ?? 'ai-worker'}.`;
      } else {
        const cppRes = (await window.vbApi.engineCall('audio.enhanceVocal', {
          inputPath: asset.absolutePath,
          outputPath: target.filePath,
          strength: enhanceStrength,
          cleanStrength: Math.min(0.75, enhanceStrength * 0.72),
          autoLevel: true,
          restoreAir: true,
          deMud: true,
          compress: true
        })) as {
          outputPath: string;
          inputPeakDb?: number;
          outputPeakDb?: number;
          detectedBandwidthHz?: number;
          outputBandwidthHz?: number;
          appliedMudCutDb?: number;
        };
        outPath = cppRes.outputPath || target.filePath;
        summaryText = `Studio Polish: peak ${(cppRes.inputPeakDb ?? -24).toFixed(1)} -> ${(cppRes.outputPeakDb ?? -2).toFixed(1)} dBFS · mud ${(cppRes.appliedMudCutDb ?? 0).toFixed(1)} dB · bw ${Math.round(cppRes.detectedBandwidthHz ?? 0)} -> ${Math.round(cppRes.outputBandwidthHz ?? 0)} Hz`;
      }

      const loaded = (await window.vbApi.engineCall('audio.loadSource', {
        sourceId: target.sourceId,
        filePath: outPath
      })) as { frameCount?: number; originalSampleRate?: number };

      if (muteOriginalOnRender) {
        projectStore.updateClip(track.id, clip.id, { muted: true }, true);
      }
      projectStore.addAssetAndClip(
        track.id,
        {
          sourceId: target.sourceId,
          name: `${clip.name} (${clipTag})`,
          relativePath: target.relativePath,
          absolutePath: outPath,
          sampleRate: sr,
          originalSampleRate: loaded?.originalSampleRate || 48000,
          frameCount: Math.max(1, Math.round(loaded?.frameCount || asset.frameCount)),
          isOriginalRecording: false,
          createdAt: new Date().toISOString()
        },
        clip.timelineStartSamples,
        `${clip.name} (${clipTag})`,
        { gainDb: 0 } // Already leveled to -18 dBFS active RMS!
      );
      setDenoiseStatus({ text: `${summaryText} (original untouched).`, isError: false });
    } catch (e) {
      setDenoiseStatus({
        text: e instanceof Error ? e.message : 'Vocal enhancement failed.',
        isError: true
      });
    } finally {
      setDenoiseBusy(false);
    }
  };

  const sliderRowStyle: React.CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    marginTop: 5,
    fontSize: 11,
    minWidth: 0
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
      {/* 1-Click AI & Studio Vocal Enhancement Strip */}
      <div
        className="vb-subcard"
        style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8 }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
            <Sparkles size={13} style={{ color: 'var(--vb-accent-primary)' }} /> AI Vocal Enhancement
          </strong>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10.5, color: 'var(--vb-text-secondary)' }}>
            <input
              type="checkbox"
              checked={muteOriginalOnRender}
              onChange={(e) => setMuteOriginalOnRender(e.target.checked)}
            />
            Mute original clip
          </label>
        </div>
        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
          <button
            className="vb-btn"
            disabled={denoiseBusy}
            onClick={() => void runNonDestructiveDenoise()}
            title="Auto-captures quietest room-tone frames and runs MMSE-LSA denoise (zero voice chopping)"
          >
            <Sparkles size={12} /> {denoiseBusy ? 'Working...' : 'Clean Up'}
          </button>
          <button
            className="vb-btn vb-btn-primary"
            disabled={denoiseBusy}
            onClick={() => void runVocalEnhance('ai_48k')}
            title="Neural LavaSR + UL-UNAS denoiser & 48 kHz bandwidth extension — rescues muffled headset mics!"
          >
            <Wand2 size={12} /> AI Restore 48k
          </button>
          <button
            className="vb-btn"
            disabled={denoiseBusy}
            onClick={() => void runVocalEnhance('cpp_studio')}
            title="Instant offline C++ adaptive auto-level, de-mud EQ, harmonic air exciter, comp & limiter"
          >
            <Wand2 size={12} /> Studio Polish
          </button>
          <button
            className="vb-btn"
            onClick={() => workspaceStore.openOrFocusWidget('pitch_editor')}
            title="Open natural Pitch & Vibrato Editor"
          >
            <Music size={12} /> Auto-Tune
          </button>
          <button
            className="vb-btn"
            onClick={() => workspaceStore.openOrFocusWidget('harmony_doubler')}
            title="Open Harmony & Stereo Doubler"
          >
            <Users size={12} /> Harmonize
          </button>
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--vb-text-secondary)' }}>
          <span>Strength</span>
          <input
            type="range"
            min={0.15}
            max={1}
            step={0.05}
            value={enhanceStrength}
            onChange={(e) => setEnhanceStrength(Number(e.target.value))}
            style={{ flex: 1 }}
          />
          <span style={{ fontVariantNumeric: 'tabular-nums', minWidth: 32, textAlign: 'right' }}>
            {Math.round(enhanceStrength * 100)}%
          </span>
        </label>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <strong style={{ color: track.color }}>{track.name}</strong>
        <select
          aria-label="Vocal chain preset"
          className="vb-select"
          value=""
          onChange={(e) => {
            if (e.target.value) void applyPreset(e.target.value);
          }}
          style={{ flex: '1 1 130px', minWidth: 120 }}
        >
          <option value="" disabled>
            Load Vocal Preset ({VOCAL_PRESETS.length})...
          </option>
          {VOCAL_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              [{p.category}] {p.name}
            </option>
          ))}
        </select>

        <button
          className={`vb-btn ${fx.bypassAll ? 'vb-btn-primary' : ''}`}
          onClick={() => updateFx({ ...fx, bypassAll: !fx.bypassAll }, true)}
        >
          {fx.bypassAll ? 'Bypassed' : 'Active'}
        </button>
      </div>

      {denoiseStatus && (
        <div
          style={{
            fontSize: 11,
            color: denoiseStatus.isError ? 'var(--vb-danger)' : 'var(--vb-success)',
            wordBreak: 'break-word'
          }}
        >
          {denoiseStatus.text}
        </div>
      )}

      {/* EQ Magnitude Graph */}
      <canvas
        ref={eqCanvasRef}
        style={{
          width: '100%',
          height: 64,
          display: 'block',
          borderRadius: 10,
          background: 'var(--vb-timeline-bg)',
          border: '1px solid var(--vb-border)'
        }}
      />

      {/* Module Toggles & Quick Controls */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
        {/* Gate */}
        <div className="vb-subcard">
          <label style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, gap: 4 }}>
            <span>Noise Gate</span>
            <input
              type="checkbox"
              checked={fx.gate.enabled}
              onChange={(e) => updateFx({ ...fx, gate: { ...fx.gate, enabled: e.target.checked } }, true)}
            />
          </label>
          <label style={sliderRowStyle}>
            <span>Thresh: {fx.gate.thresholdDb} dB</span>
            <input
              type="range"
              min={-72}
              max={-12}
              step={1}
              value={fx.gate.thresholdDb}
              onPointerDown={beginSliderEdit}
              onChange={(e) =>
                updateFx({ ...fx, gate: { ...fx.gate, thresholdDb: Number(e.target.value) } }, false)
              }
              style={{ width: '100%' }}
            />
          </label>
        </div>

        {/* EQ */}
        <div className="vb-subcard">
          <label style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, gap: 4 }}>
            <span>Parametric EQ</span>
            <input
              type="checkbox"
              checked={fx.eq.enabled}
              onChange={(e) => updateFx({ ...fx, eq: { ...fx.eq, enabled: e.target.checked } }, true)}
            />
          </label>
          <label style={sliderRowStyle}>
            <span>HPF: {fx.eq.hpf.freqHz} Hz</span>
            <input
              type="range"
              min={30}
              max={240}
              step={5}
              value={fx.eq.hpf.freqHz}
              onPointerDown={beginSliderEdit}
              onChange={(e) =>
                updateFx(
                  { ...fx, eq: { ...fx.eq, hpf: { ...fx.eq.hpf, freqHz: Number(e.target.value) } } },
                  false
                )
              }
              style={{ width: '100%' }}
            />
          </label>
          {complexity !== 'simple' && (
            <label style={sliderRowStyle}>
              <span>Presence: {fx.eq.mid2.gainDb.toFixed(1)} dB</span>
              <input
                type="range"
                min={-12}
                max={12}
                step={0.5}
                value={fx.eq.mid2.gainDb}
                onPointerDown={beginSliderEdit}
                onChange={(e) =>
                  updateFx(
                    { ...fx, eq: { ...fx.eq, mid2: { ...fx.eq.mid2, gainDb: Number(e.target.value) } } },
                    false
                  )
                }
                style={{ width: '100%' }}
              />
            </label>
          )}
        </div>

        {/* De-Esser */}
        <div className="vb-subcard">
          <label style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, gap: 4 }}>
            <span>De-Esser</span>
            <input
              type="checkbox"
              checked={fx.deEsser.enabled}
              onChange={(e) => updateFx({ ...fx, deEsser: { ...fx.deEsser, enabled: e.target.checked } }, true)}
            />
          </label>
          <label style={sliderRowStyle}>
            <span>Thresh: {fx.deEsser.thresholdDb} dB</span>
            <input
              type="range"
              min={-40}
              max={-6}
              step={1}
              value={fx.deEsser.thresholdDb}
              onPointerDown={beginSliderEdit}
              onChange={(e) =>
                updateFx({ ...fx, deEsser: { ...fx.deEsser, thresholdDb: Number(e.target.value) } }, false)
              }
              style={{ width: '100%' }}
            />
          </label>
        </div>

        {/* Compressor */}
        <div className="vb-subcard">
          <label style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, gap: 4 }}>
            <span>Comp {grDb > 0.2 ? `(-${grDb.toFixed(1)} dB)` : ''}</span>
            <input
              type="checkbox"
              checked={fx.compressor.enabled}
              onChange={(e) =>
                updateFx({ ...fx, compressor: { ...fx.compressor, enabled: e.target.checked } }, true)
              }
            />
          </label>
          <label style={sliderRowStyle}>
            <span>Thresh: {fx.compressor.thresholdDb} dB</span>
            <input
              type="range"
              min={-40}
              max={0}
              step={1}
              value={fx.compressor.thresholdDb}
              onPointerDown={beginSliderEdit}
              onChange={(e) =>
                updateFx(
                  { ...fx, compressor: { ...fx.compressor, thresholdDb: Number(e.target.value) } },
                  false
                )
              }
              style={{ width: '100%' }}
            />
          </label>
          {complexity !== 'simple' && (
            <label style={sliderRowStyle}>
              <span>Ratio: {fx.compressor.ratio.toFixed(1)}:1</span>
              <input
                type="range"
                min={1.2}
                max={12}
                step={0.2}
                value={fx.compressor.ratio}
                onPointerDown={beginSliderEdit}
                onChange={(e) =>
                  updateFx({ ...fx, compressor: { ...fx.compressor, ratio: Number(e.target.value) } }, false)
                }
                style={{ width: '100%' }}
              />
            </label>
          )}
        </div>

        {/* Saturation */}
        <div className="vb-subcard">
          <label style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, gap: 4 }}>
            <span>Saturation</span>
            <input
              type="checkbox"
              checked={fx.saturation.enabled}
              onChange={(e) =>
                updateFx({ ...fx, saturation: { ...fx.saturation, enabled: e.target.checked } }, true)
              }
            />
          </label>
          <label style={sliderRowStyle}>
            <span>Drive: {fx.saturation.driveDb.toFixed(1)} dB</span>
            <input
              type="range"
              min={0}
              max={18}
              step={0.5}
              value={fx.saturation.driveDb}
              onPointerDown={beginSliderEdit}
              onChange={(e) =>
                updateFx({ ...fx, saturation: { ...fx.saturation, driveDb: Number(e.target.value) } }, false)
              }
              style={{ width: '100%' }}
            />
          </label>
        </div>

        {/* Delay */}
        <div className="vb-subcard">
          <label style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, gap: 4 }}>
            <span>Stereo Delay</span>
            <input
              type="checkbox"
              checked={fx.delay.enabled}
              onChange={(e) => updateFx({ ...fx, delay: { ...fx.delay, enabled: e.target.checked } }, true)}
            />
          </label>
          <label style={sliderRowStyle}>
            <span>Mix: {Math.round(fx.delay.wetDryMix * 100)}%</span>
            <input
              type="range"
              min={0}
              max={0.8}
              step={0.02}
              value={fx.delay.wetDryMix}
              onPointerDown={beginSliderEdit}
              onChange={(e) =>
                updateFx({ ...fx, delay: { ...fx.delay, wetDryMix: Number(e.target.value) } }, false)
              }
              style={{ width: '100%' }}
            />
          </label>
        </div>

        {/* Reverb */}
        <div className="vb-subcard">
          <label style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, gap: 4 }}>
            <span>Studio Reverb</span>
            <input
              type="checkbox"
              checked={fx.reverb.enabled}
              onChange={(e) => updateFx({ ...fx, reverb: { ...fx.reverb, enabled: e.target.checked } }, true)}
            />
          </label>
          <label style={sliderRowStyle}>
            <span>Mix: {Math.round(fx.reverb.wetDryMix * 100)}%</span>
            <input
              type="range"
              min={0}
              max={0.85}
              step={0.02}
              value={fx.reverb.wetDryMix}
              onPointerDown={beginSliderEdit}
              onChange={(e) =>
                updateFx({ ...fx, reverb: { ...fx.reverb, wetDryMix: Number(e.target.value) } }, false)
              }
              style={{ width: '100%' }}
            />
          </label>
          {complexity === 'advanced' && (
            <label style={sliderRowStyle}>
              <span>Size: {Math.round(fx.reverb.roomSize * 100)}%</span>
              <input
                type="range"
                min={0.1}
                max={0.95}
                step={0.02}
                value={fx.reverb.roomSize}
                onPointerDown={beginSliderEdit}
                onChange={(e) =>
                  updateFx({ ...fx, reverb: { ...fx.reverb, roomSize: Number(e.target.value) } }, false)
                }
                style={{ width: '100%' }}
              />
            </label>
          )}
        </div>
      </div>

      {complexity === 'advanced' && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 11, alignItems: 'center' }}>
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
                  onPointerDown={beginSliderEdit}
                  onChange={(e) =>
                    updateFx(
                      { ...fx, eq: { ...fx.eq, [bKey]: { ...band, gainDb: Number(e.target.value) } } },
                      false
                    )
                  }
                />
              </label>
            );
          })}
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: 'var(--vb-text-muted)' }}>
            <Wand2 size={12} /> Real-time 32-bit float DSP — original recordings untouched.
          </span>
        </div>
      )}
    </div>
  );
};
