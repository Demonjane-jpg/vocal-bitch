import React, { useEffect, useState } from 'react';
import { Pause, Play, Repeat, SkipBack, Square, Volume2 } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import type { EngineTelemetryPayload } from '../../shared/ipcTypes';
import { projectStore } from '../stores/projectStore';
import { telemetryStore } from '../stores/telemetryStore';

function formatTimecode(samples: number, sampleRate: number): string {
  const safeRate = Math.max(1, sampleRate);
  const totalMs = Math.max(0, Math.floor((samples / safeRate) * 1000));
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

  useEffect(() => projectStore.subscribe(setProjSnap), []);
  useEffect(() => telemetryStore.subscribe(setTelemetry), []);

  const p = projSnap.project;
  const timecode = formatTimecode(telemetry.playheadSamples, telemetry.sampleRate || p.sampleRate);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, justifyContent: 'center', height: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div
          style={{
            fontFamily: 'Consolas, monospace',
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
          onClick={() => void window.vbApi?.engineCall('transport.seek', { samplePos: 0 })}
        >
          <SkipBack size={15} />
        </button>

        <button
          className={`vb-btn ${telemetry.isPlaying ? 'vb-btn-primary' : ''}`}
          title={telemetry.isPlaying ? 'Pause' : 'Play'}
          onClick={() =>
            void window.vbApi?.engineCall(telemetry.isPlaying ? 'transport.pause' : 'transport.play')
          }
        >
          {telemetry.isPlaying ? <Pause size={16} /> : <Play size={16} />}
          {telemetry.isPlaying ? 'Pause' : 'Play'}
        </button>

        <button
          className="vb-btn"
          title="Stop & Reset Playhead"
          onClick={() => void window.vbApi?.engineCall('transport.stop')}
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
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', fontSize: 12 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ color: 'var(--vb-text-secondary)', fontWeight: 600 }}>BPM</span>
            <input
              type="number"
              className="vb-input"
              min={30}
              max={300}
              step={1}
              value={p.tempoBpm}
              onChange={(e) => {
                const v = Math.max(30, Math.min(300, Number(e.target.value) || 120));
                projectStore.setTransportSettings({ tempoBpm: v });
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
              <span>Click dB</span>
              <input
                type="range"
                min={-30}
                max={0}
                step={0.5}
                value={p.metronomeVolumeDb}
                onChange={(e) =>
                  projectStore.setTransportSettings({ metronomeVolumeDb: Number(e.target.value) })
                }
              />
            </label>
          )}

          <span style={{ color: 'var(--vb-text-muted)', marginLeft: 'auto' }}>
            {p.sampleRate} Hz · {telemetry.estimatedLatencyMs.toFixed(1)} ms
          </span>
        </div>
      )}

      {complexity === 'advanced' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11.5, color: 'var(--vb-text-secondary)' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            Loop Start (s):
            <input
              type="number"
              className="vb-input"
              min={0}
              step={0.5}
              value={(p.loopStartSamples / p.sampleRate).toFixed(2)}
              onChange={(e) =>
                projectStore.setTransportSettings({
                  loopStartSamples: Math.max(0, Math.round(Number(e.target.value) * p.sampleRate))
                })
              }
              style={{ width: 70 }}
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            Loop End (s):
            <input
              type="number"
              className="vb-input"
              min={0.5}
              step={0.5}
              value={(p.loopEndSamples / p.sampleRate).toFixed(2)}
              onChange={(e) =>
                projectStore.setTransportSettings({
                  loopEndSamples: Math.max(
                    p.loopStartSamples + p.sampleRate * 0.25,
                    Math.round(Number(e.target.value) * p.sampleRate)
                  )
                })
              }
              style={{ width: 70 }}
            />
          </label>
        </div>
      )}
    </div>
  );
};
