import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Headphones, Mic, Sparkles, Square, SlidersHorizontal } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import type { DeviceListResponse, EngineTelemetryPayload } from '../../shared/ipcTypes';
import { projectStore } from '../stores/projectStore';
import { telemetryStore } from '../stores/telemetryStore';
import { workspaceStore } from '../stores/workspaceStore';

interface StatusMsg {
  text: string;
  tone: 'success' | 'warning' | 'error';
}

const WAVE_HEIGHT = 32;

export const RecordWidget: React.FC<WidgetProps> = ({ complexity, linkedTrackId }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());
  const [status, setStatus] = useState<StatusMsg | null>(null);
  const [busy, setBusy] = useState(false);
  const [checkingGain, setCheckingGain] = useState(false);
  const [enhancingTake, setEnhancingTake] = useState(false);
  const [autoLevelTake, setAutoLevelTake] = useState(true);
  const [micNativeSr, setMicNativeSr] = useState<number | null>(null);
  const [micName, setMicName] = useState<string>('');
  const [lastTakeInfo, setLastTakeInfo] = useState<{
    trackId: number;
    clipId: number;
    sourceId: string;
    narrowband: boolean;
    quiet: boolean;
  } | null>(null);
  const [waveWidth, setWaveWidth] = useState(360);

  const waveCanvasRef = useRef<HTMLCanvasElement>(null);
  const waveWrapRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef(false);
  const gainCheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gainPeakRef = useRef(0);
  const colorsRef = useRef({ record: '#C92466', accent: '#7B3AC8' });

  useEffect(() => {
    const readColors = () => {
      if (typeof document === 'undefined') return;
      const css = getComputedStyle(document.documentElement);
      colorsRef.current = {
        record: css.getPropertyValue('--vb-record').trim() || '#C92466',
        accent: css.getPropertyValue('--vb-accent-primary').trim() || '#7B3AC8'
      };
    };
    readColors();
    const unsubProj = projectStore.subscribe(setProjSnap);
    const unsubTel = telemetryStore.subscribe((t) => {
      setTelemetry(t);
      const pk = Math.max(0, Number.isFinite(t.inputPeakL) ? t.inputPeakL : 0, Number.isFinite(t.inputPeakR) ? t.inputPeakR : 0);
      if (pk > gainPeakRef.current) gainPeakRef.current = pk;
    });
    const unsubWs = workspaceStore.subscribe(readColors);
    let cancelled = false;
    window.vbApi
      ?.engineCall('device.list', { api: 'wasapi_shared' })
      .then((res) => {
        if (cancelled) return;
        const data = res as DeviceListResponse;
        const defIn = Array.isArray(data?.inputs)
          ? data.inputs.find((d) => d.isDefault) ?? data.inputs[0]
          : undefined;
        if (defIn) {
          setMicName(defIn.name || '');
          setMicNativeSr(defIn.nativeSampleRate && defIn.nativeSampleRate > 0 ? defIn.nativeSampleRate : null);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      if (gainCheckTimerRef.current) clearTimeout(gainCheckTimerRef.current);
      unsubProj();
      unsubTel();
      unsubWs();
    };
  }, []);

  useEffect(() => {
    if (complexity === 'simple') return;
    const el = waveWrapRef.current;
    if (!el) return;
    const update = () => {
      const next = Math.max(180, Math.round(el.clientWidth || 360));
      setWaveWidth((prev) => (prev === next ? prev : next));
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [complexity]);

  useEffect(() => {
    const canvas = waveCanvasRef.current;
    if (!canvas) return;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const w = waveWidth;
    const h = WAVE_HEIGHT;
    const bw = Math.max(1, Math.floor(w * dpr));
    const bh = Math.max(1, Math.floor(h * dpr));
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const bins = telemetry.liveWave;
    if (!Array.isArray(bins) || bins.length === 0) {
      ctx.restore();
      return;
    }

    ctx.strokeStyle = telemetry.isRecording ? colorsRef.current.record : colorsRef.current.accent;
    ctx.lineWidth = 2;

    const mid = h / 2;
    const step = w / bins.length;
    ctx.beginPath();
    for (let i = 0; i < bins.length; i++) {
      const pair = bins[i];
      const rawMin = Array.isArray(pair) ? pair[0] : 0;
      const rawMax = Array.isArray(pair) ? pair[1] : 0;
      const minV = Number.isFinite(rawMin) ? Math.min(1, Math.max(-1, rawMin)) : 0;
      const maxV = Number.isFinite(rawMax) ? Math.min(1, Math.max(-1, rawMax)) : 0;
      const x = i * step + step * 0.5;
      const yTop = mid - maxV * (mid - 4);
      const yBot = mid - minV * (mid - 4);
      ctx.moveTo(x, yTop);
      ctx.lineTo(x, Math.abs(yBot - yTop) < 1.5 ? yTop + 1.5 : yBot);
    }
    ctx.stroke();
    ctx.restore();
  }, [telemetry.liveWave, telemetry.isRecording, waveWidth, complexity]);

  const recordableTracks = projSnap.project.tracks.filter((t) => !t.isReference);
  const armedTrack =
    (linkedTrackId != null
      ? recordableTracks.find((t) => t.id === linkedTrackId && t.armed)
      : undefined) ??
    recordableTracks.find((t) => t.armed) ??
    null;

  const isRecActive = telemetry.isRecording || projSnap.activeRecording !== null;

  const handleToggleRecord = async () => {
    if (pendingRef.current || !window.vbApi) return;
    pendingRef.current = true;
    setBusy(true);
    setStatus(null);

    try {
      if (isRecActive) {
        if (projectStore.getActiveRecording()) {
          const outcome = await projectStore.stopAndCommitRecording({ autoLevelQuietTake: autoLevelTake });
          if (outcome.committed) {
            const isNarrow =
              typeof outcome.detectedBandwidthHz === 'number' &&
              outcome.detectedBandwidthHz > 400 &&
              outcome.detectedBandwidthHz <= 10500;
            const isQuiet = typeof outcome.peakDb === 'number' && outcome.peakDb < -22;
            if (outcome.trackId && outcome.clipId && outcome.sourceId) {
              setLastTakeInfo({
                trackId: outcome.trackId,
                clipId: outcome.clipId,
                sourceId: outcome.sourceId,
                narrowband: isNarrow,
                quiet: isQuiet
              });
            }
            setStatus({
              text: outcome.message || 'Saved recorded take.',
              tone: (outcome.droppedFrames ?? 0) > 0 ? 'warning' : 'success'
            });
          } else {
            setStatus({
              text: outcome.message || 'No input frames captured — verify microphone device.',
              tone: 'warning'
            });
          }
        } else {
          // Recording was active without local session metadata (e.g. triggered in another window)
          await window.vbApi.engineCall('record.stop', {
            loadIntoSourceCache: false,
            sourceId: `rec_${Date.now().toString(36)}`
          });
          setStatus({
            text: 'Stopped active engine recording.',
            tone: 'warning'
          });
        }
        return;
      }

      if (!armedTrack) {
        setStatus({
          text: 'Arm a non-reference track before recording.',
          tone: 'error'
        });
        return;
      }

      const freshSnap = projectStore.getSnapshot();
      const target = await window.vbApi.prepareRecordingPath(freshSnap.projectDir, armedTrack.name);
      const startRes = (await window.vbApi.engineCall('record.start', {
        outputPath: target.filePath,
        trackId: armedTrack.id
      })) as { recordStartSample?: number; sampleRate?: number } | null;

      const actualStart =
        typeof startRes?.recordStartSample === 'number' && Number.isFinite(startRes.recordStartSample)
          ? Math.max(0, Math.round(startRes.recordStartSample))
          : Math.max(0, Math.round(telemetryStore.get().playheadSamples || 0));
      const actualSr =
        typeof startRes?.sampleRate === 'number' && startRes.sampleRate > 0
          ? startRes.sampleRate
          : telemetryStore.get().sampleRate || freshSnap.project.sampleRate || 48000;

      projectStore.setActiveRecording({
        trackId: armedTrack.id,
        sourceId: target.sourceId,
        filePath: target.filePath,
        relativePath: target.relativePath,
        startSample: actualStart,
        sampleRate: actualSr,
        takeName: `Take (${new Date().toLocaleTimeString()})`
      });
    } catch (e) {
      setStatus({
        text: e instanceof Error ? e.message : isRecActive ? 'Failed to stop recording.' : 'Unable to start recording.',
        tone: 'error'
      });
    } finally {
      pendingRef.current = false;
      setBusy(false);
    }
  };

  const runAutoGainCheck = () => {
    if (!armedTrack || checkingGain || isRecActive) return;
    const trackId = armedTrack.id;
    const prevGainDb = Number.isFinite(armedTrack.inputGainDb) ? armedTrack.inputGainDb : 0;
    gainPeakRef.current = 0;
    setCheckingGain(true);
    setStatus({ text: 'Sing or speak normally for 2.2 seconds to calibrate input gain...', tone: 'warning' });
    if (gainCheckTimerRef.current) clearTimeout(gainCheckTimerRef.current);
    gainCheckTimerRef.current = setTimeout(() => {
      setCheckingGain(false);
      const measured = gainPeakRef.current;
      if (measured < 5e-4) {
        setStatus({
          text: 'Soundcheck heard near silence — check microphone mute switch or Windows mic volume.',
          tone: 'error'
        });
        return;
      }
      const measuredDb = 20 * Math.log10(measured);
      const rawMicDb = measuredDb - prevGainDb;
      const targetPeakDb = -9.0; // Studio vocal headroom sweet spot
      const recommended = Math.round(Math.max(-12, Math.min(24, targetPeakDb - rawMicDb)) * 2) / 2;
      projectStore.pushUndoCheckpoint();
      projectStore.updateTrack(trackId, { inputGainDb: recommended }, false);
      setStatus({
        text: `Auto-Gain set to ${recommended >= 0 ? '+' : ''}${recommended.toFixed(1)} dB (raw mic peak ${rawMicDb.toFixed(1)} dBFS -> target -9 dBFS).`,
        tone: 'success'
      });
    }, 2200);
  };

  const enhanceLastTake = async () => {
    if (!window.vbApi || !lastTakeInfo || enhancingTake) return;
    const snap = projectStore.getSnapshot();
    const tr = snap.project.tracks.find((t) => t.id === lastTakeInfo.trackId);
    const clip = tr?.clips.find((c) => c.id === lastTakeInfo.clipId);
    const asset = clip ? snap.project.assets[clip.sourceId] : undefined;
    if (!tr || !clip || !asset?.absolutePath) return;

    setEnhancingTake(true);
    setStatus({ text: 'Restoring & leveling take to 48 kHz studio quality...', tone: 'warning' });
    try {
      const target = window.vbApi.prepareDerivedAudioPath
        ? await window.vbApi.prepareDerivedAudioPath(snap.projectDir, 'renders', `${tr.name}_ai_restored`, 'wav')
        : await window.vbApi.prepareRecordingPath(snap.projectDir, `${tr.name}_ai_restored`);

      let outPath = target.filePath;
      let label = 'Studio Enhanced';
      let note = '';
      try {
        const aiRes = (await window.vbApi.aiRequest('POST', '/audio/enhance-vocal', {
          input_wav_path: asset.absolutePath,
          output_path: target.filePath,
          mode: 'auto',
          strength: 0.78,
          denoise: true
        })) as { accepted?: boolean; output_path?: string; backend?: string; note?: string };
        if (aiRes?.accepted && aiRes.output_path) {
          outPath = aiRes.output_path;
          label = aiRes.backend?.includes('lavasr') ? 'AI Restored 48k' : 'Studio Enhanced';
          note = aiRes.note || '';
        } else {
          throw new Error('Fallback to C++ enhancer');
        }
      } catch {
        const cppRes = (await window.vbApi.engineCall('audio.enhanceVocal', {
          inputPath: asset.absolutePath,
          outputPath: target.filePath,
          strength: 0.78,
          cleanStrength: 0.52,
          restoreAir: true
        })) as { outputPath?: string; outputPeakDb?: number; outputBandwidthHz?: number };
        outPath = cppRes?.outputPath || target.filePath;
        note = `Enhanced via C++ DSP (peak ${(cppRes?.outputPeakDb ?? -2).toFixed(1)} dBFS, bw ${Math.round(cppRes?.outputBandwidthHz ?? 12000)} Hz).`;
      }

      const loaded = (await window.vbApi.engineCall('audio.loadSource', {
        sourceId: target.sourceId,
        filePath: outPath
      })) as { frameCount?: number; originalSampleRate?: number };
      const freshSr = projectStore.getSnapshot().project.sampleRate || 48000;
      projectStore.updateClip(tr.id, clip.id, { muted: true }, true);
      projectStore.addAssetAndClip(
        tr.id,
        {
          sourceId: target.sourceId,
          name: `${clip.name} (${label})`,
          relativePath: target.relativePath,
          absolutePath: outPath,
          sampleRate: freshSr,
          originalSampleRate: loaded?.originalSampleRate || 48000,
          frameCount: Math.max(1, Math.round(loaded?.frameCount || asset.frameCount)),
          isOriginalRecording: false,
          createdAt: new Date().toISOString()
        },
        clip.timelineStartSamples,
        `${clip.name} (${label})`
      );
      setLastTakeInfo(null);
      setStatus({ text: note || `${label} ready (original dry take muted & untouched).`, tone: 'success' });
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'Vocal restoration failed.', tone: 'error' });
    } finally {
      setEnhancingTake(false);
    }
  };

  const peakL = Number.isFinite(telemetry.inputPeakL) ? telemetry.inputPeakL : 0;
  const peakR = Number.isFinite(telemetry.inputPeakR) ? telemetry.inputPeakR : 0;
  const inputPeak = Math.max(0, peakL, peakR);
  const inputDb = 20 * Math.log10(Math.max(inputPeak, 1e-5));
  const inputPct = Math.min(100, Math.max(0, ((inputDb + 60) / 60) * 100));
  const inputDbStr = inputPeak > 1e-5 && Number.isFinite(inputDb) ? `${inputDb.toFixed(1)} dB` : '-inf';
  const safeRate = Number.isFinite(telemetry.sampleRate) && telemetry.sampleRate > 0 ? telemetry.sampleRate : 48000;
  const safeRecFrames = Number.isFinite(telemetry.recordedFrames) ? Math.max(0, telemetry.recordedFrames) : 0;
  const recSeconds = safeRecFrames / safeRate;
  const inputGainDb = armedTrack && Number.isFinite(armedTrack.inputGainDb) ? armedTrack.inputGainDb : 0;

  const statusColor =
    status?.tone === 'error'
      ? 'var(--vb-danger)'
      : status?.tone === 'warning'
      ? 'var(--vb-warning)'
      : 'var(--vb-success)';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, height: '100%', minWidth: 0, minHeight: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
        <button
          disabled={busy || (!isRecActive && !armedTrack)}
          onClick={() => void handleToggleRecord()}
          className={`vb-btn vb-btn-record${isRecActive ? ' vb-recording-pulse' : ''}`}
          style={{
            width: 48,
            height: 48,
            borderRadius: '50%',
            flexShrink: 0,
            padding: 0
          }}
          title={
            isRecActive
              ? 'Stop Recording & Commit Take'
              : armedTrack
              ? `Start Recording onto ${armedTrack.name}`
              : 'Arm a track before recording'
          }
          aria-label={isRecActive ? 'Stop Recording' : 'Start Recording'}
        >
          {isRecActive ? <Square size={22} fill="currentColor" /> : <Mic size={24} />}
        </button>

        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 4 }}>
            <span
              style={{
                fontSize: 12.5,
                fontWeight: 700,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                minWidth: 0
              }}
            >
              {isRecActive
                ? `Recording ${recSeconds.toFixed(1)}s...`
                : armedTrack
                ? `Armed: ${armedTrack.name}`
                : 'No track armed'}
            </span>
            <span
              style={{
                fontSize: 11,
                fontWeight: 700,
                flexShrink: 0,
                fontVariantNumeric: 'tabular-nums',
                color: telemetry.inputClipping ? 'var(--vb-danger)' : 'var(--vb-text-secondary)'
              }}
            >
              {inputDbStr}
            </span>
          </div>

          {/* Real Input Meter Bar */}
          <div
            style={{
              height: 10,
              borderRadius: 999,
              background: 'var(--vb-surface-muted)',
              border: '1px solid var(--vb-border)',
              overflow: 'hidden'
            }}
          >
            <div
              style={{
                width: `${inputPct}%`,
                height: '100%',
                background: telemetry.inputClipping
                  ? 'var(--vb-meter-red)'
                  : inputPct > 82
                  ? 'var(--vb-meter-yellow)'
                  : 'var(--vb-meter-green)',
                transition: 'width 40ms linear'
              }}
            />
          </div>

          {telemetry.inputClipping && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 4, color: 'var(--vb-danger)', fontSize: 11 }}>
              <AlertTriangle size={12} /> Input clipping detected — lower microphone gain
            </div>
          )}

          {!telemetry.deviceConnected && (
            <div style={{ marginTop: 3, color: 'var(--vb-text-muted)', fontSize: 10.5 }}>
              No active audio device — configure microphone in Audio Setup.
            </div>
          )}
        </div>
      </div>

      {complexity !== 'simple' && (
        <>
          <div ref={waveWrapRef} style={{ width: '100%', flexShrink: 0, minWidth: 0 }}>
            <canvas
              ref={waveCanvasRef}
              style={{
                display: 'block',
                width: '100%',
                height: WAVE_HEIGHT,
                borderRadius: 10,
                background: 'var(--vb-timeline-bg)',
                border: '1px solid var(--vb-border)'
              }}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <label style={{ fontSize: 11.5, color: 'var(--vb-text-secondary)', display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
              Arm Track:
              <select
                className="vb-select"
                disabled={isRecActive || busy || recordableTracks.length === 0}
                value={armedTrack ? String(armedTrack.id) : ''}
                onChange={(e) => {
                  const val = e.target.value;
                  if (!val) {
                    if (armedTrack) projectStore.updateTrack(armedTrack.id, { armed: false }, false);
                    return;
                  }
                  const id = Number(val);
                  if (Number.isFinite(id)) {
                    projectStore.setExclusiveArmedTrack(id);
                  }
                }}
              >
                <option value="">— Disarmed —</option>
                {recordableTracks.map((t) => (
                  <option key={t.id} value={String(t.id)}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>

            {armedTrack && (
              <>
                <button
                  className={`vb-btn ${armedTrack.monitorInput ? 'vb-btn-primary' : ''}`}
                  onClick={() =>
                    projectStore.updateTrack(armedTrack.id, { monitorInput: !armedTrack.monitorInput }, false)
                  }
                  title="Software input monitoring (saved WAV in audio/originals/ always stays pure dry)"
                >
                  <Headphones size={13} />
                  {armedTrack.monitorInput ? 'Monitor On' : 'Monitor Off'}
                </button>
                {armedTrack.monitorInput && (
                  <button
                    className={`vb-btn ${armedTrack.monitorProcessed ? 'vb-btn-primary' : ''}`}
                    style={{ fontSize: 11, padding: '3px 7px' }}
                    onClick={() =>
                      projectStore.updateTrack(
                        armedTrack.id,
                        { monitorProcessed: !armedTrack.monitorProcessed },
                        false
                      )
                    }
                    title="Hear track EQ/compression/reverb live in headphones while still recording a clean dry WAV"
                  >
                    {armedTrack.monitorProcessed ? 'FX Mon' : 'Dry Mon'}
                  </button>
                )}
              </>
            )}
          </div>

          {armedTrack && (
            <div
              style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11 }}
              title="Digital input gain boosts quiet mics during tracking (keep peaks around -12 to -6 dBFS)."
            >
              <span style={{ color: 'var(--vb-text-secondary)' }}>Mic Gain:</span>
              <input
                type="range"
                min={-12}
                max={24}
                step={0.5}
                value={inputGainDb}
                onPointerDown={() => projectStore.pushUndoCheckpoint()}
                onChange={(e) =>
                  projectStore.updateTrack(armedTrack.id, { inputGainDb: Number(e.target.value) }, false)
                }
                style={{ flex: '1 1 80px', minWidth: 70 }}
              />
              <span style={{ fontVariantNumeric: 'tabular-nums', minWidth: 44 }}>
                {inputGainDb >= 0 ? `+${inputGainDb.toFixed(1)}` : inputGainDb.toFixed(1)} dB
              </span>
              <button
                className="vb-btn"
                style={{ fontSize: 10.5, padding: '2px 7px' }}
                disabled={checkingGain || isRecActive}
                onClick={runAutoGainCheck}
                title="Listen for 2 seconds while you sing/speak and auto-set mic gain to -9 dBFS peak"
              >
                <SlidersHorizontal size={11} /> {checkingGain ? 'Listening...' : 'Auto-Gain'}
              </button>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10.5, color: 'var(--vb-text-secondary)' }}>
                <input
                  type="checkbox"
                  checked={autoLevelTake}
                  onChange={(e) => setAutoLevelTake(e.target.checked)}
                />
                Auto-level take
              </label>
            </div>
          )}

          {micNativeSr !== null && micNativeSr <= 24000 && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 10.5,
                color: 'var(--vb-warning)',
                background: 'rgba(217, 130, 43, 0.10)',
                border: '1px solid var(--vb-warning)',
                borderRadius: 7,
                padding: '4px 6px'
              }}
            >
              <AlertTriangle size={12} style={{ flexShrink: 0 }} />
              <span>
                {micName || 'Active mic'} is native <strong>{micNativeSr} Hz</strong> (muffled &gt;
                {Math.round(micNativeSr / 2000)} kHz). Use <strong>AI Restore 48k</strong> after recording to restore clarity.
              </span>
            </div>
          )}
        </>
      )}

      {lastTakeInfo && !isRecActive && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <button
            className="vb-btn vb-btn-primary"
            style={{ fontSize: 11, padding: '3px 9px' }}
            disabled={enhancingTake}
            onClick={() => void enhanceLastTake()}
          >
            <Sparkles size={12} />{' '}
            {enhancingTake
              ? 'Restoring 48 kHz...'
              : lastTakeInfo.narrowband
              ? 'AI Restore 48k (Fix Muffled Mic)'
              : 'AI Enhance Last Take'}
          </button>
        </div>
      )}

      {status && (
        <div style={{ fontSize: 11.5, color: statusColor, fontWeight: 600 }}>{status.text}</div>
      )}
    </div>
  );
};
