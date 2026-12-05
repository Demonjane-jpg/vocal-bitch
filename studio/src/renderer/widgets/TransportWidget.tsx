import React, { useEffect, useState } from 'react';
import { Pause, Play, Repeat, SkipBack, Square, Volume2 } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import type { EngineTelemetryPayload } from '../../shared/ipcTypes';
import { projectStore } from '../stores/projectStore';
import { telemetryStore } from '../stores/telemetryStore';

function formatTimecode(samples: number, sampleRate: number): string {
  if (!Number.isFinite(samples) || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return '00:00:00.000';
  }
  const totalMs = Math.max(0, Math.floor((samples / sampleRate) * 1000));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const sec = totalSec % 60;
  const min = Math.floor(totalSec / 60) % 60;
  const hr = Math.floor(totalSec / 3600);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const pad3 = (n: number) => String(n).padStart(3, '0');
  return `${pad2(hr)}:${pad2(min)}:${pad2(sec)}.${pad3(ms)}`;
}

export const TransportWidget: React.FC<WidgetProps> = ({ complexity }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());
  const [status, setStatus] = useState<{ text: string; tone: 'info' | 'warning' | 'error' } | null>(null);

  const p = projSnap.project;
  const sr = Math.max(1, Number.isFinite(p.sampleRate) && p.sampleRate > 0 ? p.sampleRate : 48000);

  const [bpmDraft, setBpmDraft] = useState(() => String(p.tempoBpm || 120));
  const [loopStartDraft, setLoopStartDraft] = useState(() => (p.loopStartSamples / sr).toFixed(2));
  const [loopEndDraft, setLoopEndDraft] = useState(() => (p.loopEndSamples / sr).toFixed(2));
  const [focusedField, setFocusedField] = useState<'bpm' | 'loopStart' | 'loopEnd' | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);
  useEffect(() => telemetryStore.subscribe(setTelemetry), []);

  useEffect(() => {
    if (focusedField !== 'bpm') setBpmDraft(String(Number.isFinite(p.tempoBpm) ? p.tempoBpm : 120));
  }, [p.tempoBpm, focusedField]);

  useEffect(() => {
    if (focusedField !== 'loopStart') {
      const s = Number.isFinite(p.loopStartSamples) ? Math.max(0, p.loopStartSamples) / sr : 0;
      setLoopStartDraft(s.toFixed(2));
    }
  }, [p.loopStartSamples, sr, focusedField]);

  useEffect(() => {
    if (focusedField !== 'loopEnd') {
      const s = Number.isFinite(p.loopEndSamples) ? Math.max(0, p.loopEndSamples) / sr : 4;
      setLoopEndDraft(s.toFixed(2));
    }
  }, [p.loopEndSamples, sr, focusedField]);

  const commitBpm = (raw: string) => {
    const n = Number(raw);
    const safe = Number.isFinite(n) ? Math.max(30, Math.min(300, Math.round(n * 10) / 10)) : p.tempoBpm || 120;
    setBpmDraft(String(safe));
    if (safe !== p.tempoBpm) {
      projectStore.setTransportSettings({ tempoBpm: safe }, true);
    }
  };

  const commitLoopStart = (raw: string) => {
    const n = Number(raw);
    const minGap = Math.max(1, Math.round(sr * 0.25));
    const safeSec = Number.isFinite(n) ? Math.max(0, n) : Math.max(0, p.loopStartSamples / sr);
    const nextStart = Math.max(0, Math.round(safeSec * sr));
    const nextEnd = Math.max(p.loopEndSamples, nextStart + minGap);
    setLoopStartDraft((nextStart / sr).toFixed(2));
    setLoopEndDraft((nextEnd / sr).toFixed(2));
    projectStore.setTransportSettings({ loopStartSamples: nextStart, loopEndSamples: nextEnd }, true);
  };

  const commitLoopEnd = (raw: string) => {
    const n = Number(raw);
    const minGap = Math.max(1, Math.round(sr * 0.25));
    const minEnd = Math.max(0, p.loopStartSamples) + minGap;
    const safeSec = Number.isFinite(n) ? Math.max(0, n) : p.loopEndSamples / sr;
    const nextEnd = Math.max(minEnd, Math.round(safeSec * sr));
    setLoopEndDraft((nextEnd / sr).toFixed(2));
    projectStore.setTransportSettings({ loopEndSamples: nextEnd }, true);
  };

  const handleStop = async () => {
    if (!window.vbApi) return;
    setStatus(null);
    try {
      if (telemetry.isRecording || projectStore.getActiveRecording()) {
        const res = await projectStore.stopAndCommitRecording();
        await window.vbApi.engineCall('transport.stop');
        if (res.message) {
          setStatus({
            text: res.message,
            tone: (res.droppedFrames ?? 0) > 0 || !res.committed ? 'warning' : 'info'
          });
        }
      } else {
        await window.vbApi.engineCall('transport.stop');
      }
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'Stop failed.', tone: 'error' });
    }
  };

  const callTransport = async (method: string, params?: Record<string, unknown>) => {
    if (!window.vbApi) return;
    setStatus(null);
    try {
      await window.vbApi.engineCall(method, params);
    } catch (e) {
      setStatus({
        text: e instanceof Error ? e.message : `Transport error (${method}).`,
        tone: 'error'
      });
    }
  };

  const timecode = formatTimecode(
    telemetry.playheadSamples,
    telemetry.sampleRate > 0 ? telemetry.sampleRate : sr
  );
  const latencyStr = Number.isFinite(telemetry.estimatedLatencyMs)
    ? telemetry.estimatedLatencyMs.toFixed(1)
    : '0.0';
  const metroDb = Number.isFinite(p.metronomeVolumeDb) ? p.metronomeVolumeDb : -6;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minWidth: 0 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, margin: 'auto 0', minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div
            style={{
              fontFamily: 'Consolas, monospace',
              fontVariantNumeric: 'tabular-nums',
              fontSize: 18,
              fontWeight: 700,
              padding: '6px 12px',
              borderRadius: 10,
              background: 'var(--vb-surface-elevated)',
              border: '1px solid var(--vb-border)',
              minWidth: 145,
              textAlign: 'center'
            }}
          >
            {timecode}
          </div>

          <button
            className="vb-btn"
            title="Return to Start"
            aria-label="Return to Start"
            onClick={() => void callTransport('transport.seek', { samplePos: 0 })}
          >
            <SkipBack size={15} />
          </button>

          <button
            className={`vb-btn ${telemetry.isPlaying ? 'vb-btn-primary' : ''}`}
            title={telemetry.isPlaying ? 'Pause' : 'Play'}
            onClick={() =>
              void callTransport(telemetry.isPlaying ? 'transport.pause' : 'transport.play')
            }
          >
            {telemetry.isPlaying ? <Pause size={16} /> : <Play size={16} />}
            {telemetry.isPlaying ? 'Pause' : 'Play'}
          </button>

          <button
            className="vb-btn"
            title={
              telemetry.isRecording || projSnap.activeRecording
                ? 'Stop Recording, Save Take & Reset Playhead'
                : 'Stop & Reset Playhead'
            }
            onClick={() => void handleStop()}
          >
            <Square size={14} /> Stop
          </button>

          <button
            className={`vb-btn ${p.loopEnabled ? 'vb-btn-primary' : ''}`}
            title="Toggle Loop Playback"
            onClick={() => projectStore.setTransportSettings({ loopEnabled: !p.loopEnabled })}
          >
            <Repeat size={14} /> Loop
          </button>
        </div>

        {complexity !== 'simple' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', fontSize: 12 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ color: 'var(--vb-text-secondary)', fontWeight: 600 }}>BPM</span>
              <input
                type="number"
                className="vb-input"
                min={30}
                max={300}
                step={1}
                value={bpmDraft}
                onFocus={() => setFocusedField('bpm')}
                onChange={(e) => {
                  const val = e.target.value;
                  setBpmDraft(val);
                  const n = Number(val);
                  if (val.trim() !== '' && Number.isFinite(n) && n >= 30 && n <= 300) {
                    projectStore.setTransportSettings({ tempoBpm: n }, false);
                  }
                }}
                onBlur={() => {
                  setFocusedField(null);
                  commitBpm(bpmDraft);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    commitBpm(bpmDraft);
                    e.currentTarget.blur();
                  }
                }}
                style={{ width: 68 }}
              />
            </label>

            <button
              className={`vb-btn ${p.metronomeEnabled ? 'vb-btn-primary' : ''}`}
              onClick={() => projectStore.setTransportSettings({ metronomeEnabled: !p.metronomeEnabled })}
            >
              <Volume2 size={13} />
              Click {p.metronomeEnabled ? 'On' : 'Off'}
            </button>

            {p.metronomeEnabled && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span>Click</span>
                <input
                  type="range"
                  min={-30}
                  max={0}
                  step={0.5}
                  value={metroDb}
                  onChange={(e) =>
                    projectStore.setTransportSettings({ metronomeVolumeDb: Number(e.target.value) })
                  }
                />
                <span style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums', color: 'var(--vb-text-secondary)' }}>
                  {metroDb.toFixed(1)} dB
                </span>
              </label>
            )}

            <span style={{ color: 'var(--vb-text-muted)', marginLeft: 'auto', fontVariantNumeric: 'tabular-nums' }}>
              {sr} Hz · {latencyStr} ms
            </span>
          </div>
        )}

        {complexity === 'advanced' && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              flexWrap: 'wrap',
              fontSize: 11.5,
              color: 'var(--vb-text-secondary)'
            }}
          >
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              Loop Start (s):
              <input
                type="number"
                className="vb-input"
                min={0}
                step={0.5}
                value={loopStartDraft}
                onFocus={() => setFocusedField('loopStart')}
                onChange={(e) => setLoopStartDraft(e.target.value)}
                onBlur={() => {
                  setFocusedField(null);
                  commitLoopStart(loopStartDraft);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    commitLoopStart(loopStartDraft);
                    e.currentTarget.blur();
                  }
                }}
                style={{ width: 72 }}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              Loop End (s):
              <input
                type="number"
                className="vb-input"
                min={0.25}
                step={0.5}
                value={loopEndDraft}
                onFocus={() => setFocusedField('loopEnd')}
                onChange={(e) => setLoopEndDraft(e.target.value)}
                onBlur={() => {
                  setFocusedField(null);
                  commitLoopEnd(loopEndDraft);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    commitLoopEnd(loopEndDraft);
                    e.currentTarget.blur();
                  }
                }}
                style={{ width: 72 }}
              />
            </label>
          </div>
        )}

        {status && (
          <div
            style={{
              fontSize: 11,
              color:
                status.tone === 'error'
                  ? 'var(--vb-danger)'
                  : status.tone === 'warning'
                  ? 'var(--vb-warning)'
                  : 'var(--vb-text-secondary)'
            }}
          >
            {status.text}
          </div>
        )}
      </div>
    </div>
  );
};
