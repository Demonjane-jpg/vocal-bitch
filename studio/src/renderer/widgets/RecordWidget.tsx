import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Headphones, Mic, Square } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import type { EngineTelemetryPayload } from '../../shared/ipcTypes';
import { projectStore } from '../stores/projectStore';
import { telemetryStore } from '../stores/telemetryStore';

export const RecordWidget: React.FC<WidgetProps> = ({ complexity }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeRecMeta, setActiveRecMeta] = useState<{
    trackId: number;
    sourceId: string;
    filePath: string;
    relativePath: string;
    startSample: number;
  } | null>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);
  useEffect(() => telemetryStore.subscribe(setTelemetry), []);

  useEffect(() => {
    const canvas = waveCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const bins = telemetry.liveWave;
    if (!bins || bins.length === 0) return;

    const style = getComputedStyle(document.documentElement);
    ctx.strokeStyle = telemetry.isRecording
      ? style.getPropertyValue('--vb-record').trim() || '#EE4B8C'
      : style.getPropertyValue('--vb-accent-primary').trim() || '#A66BE8';
    ctx.lineWidth = 2;

    const mid = h / 2;
    const step = w / bins.length;
    ctx.beginPath();
    for (let i = 0; i < bins.length; i++) {
      const [minV, maxV] = bins[i];
      const x = i * step + step * 0.5;
      const yTop = mid - Math.min(1, Math.max(-1, maxV)) * (mid - 4);
      const yBot = mid - Math.min(1, Math.max(-1, minV)) * (mid - 4);
      ctx.moveTo(x, yTop);
      ctx.lineTo(x, Math.abs(yBot - yTop) < 1.5 ? yTop + 1.5 : yBot);
    }
    ctx.stroke();
  }, [telemetry]);

  const armedTrack =
    projSnap.project.tracks.find((t) => t.armed) ?? projSnap.project.tracks[0] ?? null;

  const handleToggleRecord = async () => {
    setErrorMsg(null);
    if (!window.vbApi) return;

    if (telemetry.isRecording) {
      try {
        const sid = activeRecMeta?.sourceId || `rec_${Date.now().toString(36)}`;
        const stopRes = (await window.vbApi.engineCall('record.stop', {
          loadIntoSourceCache: true,
          sourceId: sid
        })) as { filePath: string; framesWritten: number; droppedFrames: number };

        if (activeRecMeta && stopRes.framesWritten > 0) {
          const takeLabel = `Take (${new Date().toLocaleTimeString()})`;
          projectStore.addAssetAndClip(
            activeRecMeta.trackId,
            {
              sourceId: activeRecMeta.sourceId,
              name: takeLabel,
              relativePath: activeRecMeta.relativePath,
              absolutePath: stopRes.filePath,
              sampleRate: projSnap.project.sampleRate,
              originalSampleRate: projSnap.project.sampleRate,
              frameCount: stopRes.framesWritten,
              isOriginalRecording: true,
              createdAt: new Date().toISOString()
            },
            activeRecMeta.startSample
          );
          projectStore.addTake(activeRecMeta.trackId, {
            id: `take_${activeRecMeta.sourceId}`,
            name: takeLabel,
            sourceId: activeRecMeta.sourceId,
            recordedAt: new Date().toISOString(),
            startSample: activeRecMeta.startSample,
            durationSamples: stopRes.framesWritten,
            favorite: false,
            rejected: false,
            notes: ''
          });
        }
        setActiveRecMeta(null);
      } catch (e) {
        setErrorMsg(e instanceof Error ? e.message : 'Failed to stop recording.');
      }
      return;
    }

    if (!armedTrack) {
      setErrorMsg('Create or arm a track before recording.');
      return;
    }

    try {
      const target = await window.vbApi.prepareRecordingPath(projSnap.projectDir, armedTrack.name);
      const startSample = telemetry.playheadSamples;
      await window.vbApi.engineCall('record.start', {
        outputPath: target.filePath,
        trackId: armedTrack.id
      });
      setActiveRecMeta({
        trackId: armedTrack.id,
        sourceId: target.sourceId,
        filePath: target.filePath,
        relativePath: target.relativePath,
        startSample
      });
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : 'Unable to start recording.');
    }
  };

  const inputPeak = Math.max(telemetry.inputPeakL, telemetry.inputPeakR);
  const inputPct = Math.min(100, Math.max(0, (20 * Math.log10(Math.max(inputPeak, 1e-5)) + 60) / 60 * 100));
  const inputDbStr = inputPeak > 1e-5 ? `${(20 * Math.log10(inputPeak)).toFixed(1)} dB` : '-inf';
  const recSeconds = telemetry.recordedFrames / Math.max(1, telemetry.sampleRate);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, height: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <button
          onClick={handleToggleRecord}
          className={`vb-btn ${telemetry.isRecording ? 'vb-btn-record vb-recording-pulse' : 'vb-btn-record'}`}
          style={{
            width: 58,
            height: 58,
            borderRadius: '50%',
            flexShrink: 0,
            padding: 0
          }}
          title={telemetry.isRecording ? 'Stop Recording' : 'Start Recording'}
        >
          {telemetry.isRecording ? <Square size={22} fill="currentColor" /> : <Mic size={24} />}
        </button>

        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
            <span style={{ fontSize: 12.5, fontWeight: 700 }}>
              {telemetry.isRecording
                ? `Recording ${recSeconds.toFixed(1)}s...`
                : armedTrack
                ? `Target: ${armedTrack.name}`
                : 'No track armed'}
            </span>
            <span
              style={{
                fontSize: 11,
                fontWeight: 700,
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
        </div>
      </div>

      {complexity !== 'simple' && (
        <>
          <canvas
            ref={waveCanvasRef}
            width={360}
            height={48}
            style={{
              width: '100%',
              height: 48,
              borderRadius: 10,
              background: 'var(--vb-timeline-bg)',
              border: '1px solid var(--vb-border)'
            }}
          />

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <label style={{ fontSize: 11.5, color: 'var(--vb-text-secondary)', display: 'flex', alignItems: 'center', gap: 5 }}>
              Arm Track:
              <select
                className="vb-select"
                value={armedTrack?.id ?? ''}
                onChange={(e) => {
                  const id = Number(e.target.value);
                  for (const t of projSnap.project.tracks) {
                    projectStore.updateTrack(t.id, { armed: t.id === id }, false);
                  }
                }}
              >
                {projSnap.project.tracks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>

            {armedTrack && (
              <button
                className={`vb-btn ${armedTrack.monitorInput ? 'vb-btn-primary' : ''}`}
                onClick={() =>
                  projectStore.updateTrack(armedTrack.id, { monitorInput: !armedTrack.monitorInput }, false)
                }
                title="Dry software input monitoring (never alters dry recording)"
              >
                <Headphones size={13} />
                {armedTrack.monitorInput ? 'Monitor On' : 'Monitor Off'}
              </button>
            )}
          </div>
        </>
      )}

      {complexity === 'advanced' && armedTrack && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5 }}>
          <span>Input Gain:</span>
          <input
            type="range"
            min={-24}
            max={24}
            step={0.5}
            value={armedTrack.inputGainDb}
            onChange={(e) =>
              projectStore.updateTrack(armedTrack.id, { inputGainDb: Number(e.target.value) }, false)
            }
          />
          <span>{armedTrack.inputGainDb.toFixed(1)} dB</span>
        </div>
      )}

      {errorMsg && (
        <div style={{ fontSize: 11.5, color: 'var(--vb-danger)', fontWeight: 600 }}>{errorMsg}</div>
      )}
    </div>
  );
};
