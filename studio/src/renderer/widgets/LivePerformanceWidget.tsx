import React, { useEffect, useState } from 'react';
import { Mic, Radio, Sparkles, Square } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import type { EngineTelemetryPayload } from '../../shared/ipcTypes';
import { VOCAL_PRESETS } from '../../shared/vocalPresets';
import { projectStore } from '../stores/projectStore';
import { telemetryStore } from '../stores/telemetryStore';

export const LivePerformanceWidget: React.FC<WidgetProps> = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());
  const [lineIdx, setLineIdx] = useState(0);

  useEffect(() => projectStore.subscribe(setProjSnap), []);
  useEffect(() => telemetryStore.subscribe(setTelemetry), []);

  const lines = projSnap.project.lyrics.sections.flatMap((s) =>
    s.lines.map((l) => l.text).filter((t) => t.trim().length > 0)
  );
  const track =
    projSnap.project.tracks.find((t) => t.id === projSnap.selectedTrackId) ??
    projSnap.project.tracks[0];

  const inputPeak = Math.max(telemetry.inputPeakL, telemetry.inputPeakR);
  const inputDb = inputPeak > 1e-5 ? (20 * Math.log10(inputPeak)).toFixed(1) : '-∞';
  const quickPresets = VOCAL_PRESETS.slice(0, 4);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, height: '100%', fontSize: 12 }}>
      {/* Stage Status Readout */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: 10,
          borderRadius: 12,
          background: 'var(--vb-surface-muted)',
          border: '1px solid var(--vb-border)'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Radio size={18} style={{ color: telemetry.isPlaying ? 'var(--vb-success)' : 'var(--vb-accent-primary)' }} />
          <div>
            <div style={{ fontSize: 16, fontWeight: 800 }}>LIVE STAGE MODE</div>
            <div style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>
              {projSnap.project.tempoBpm} BPM · {projSnap.project.musicalKey}
            </div>
          </div>
        </div>
        <button
          className="vb-btn vb-btn-record"
          style={{ padding: '8px 14px', fontSize: 13 }}
          onClick={() => void window.vbApi?.engineCall('transport.stop')}
        >
          <Square size={14} fill="currentColor" /> PANIC STOP
        </button>
      </div>

      {/* Live Mic Input Level */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Mic size={14} />
        <span>Mic In: {inputDb} dBFS</span>
        <div style={{ flex: 1, height: 10, borderRadius: 6, background: 'var(--vb-timeline-bg)', overflow: 'hidden' }}>
          <div
            style={{
              width: `${Math.min(100, inputPeak * 100)}%`,
              height: '100%',
              background: telemetry.inputClipping ? 'var(--vb-danger)' : 'var(--vb-meter-green)'
            }}
          />
        </div>
      </div>

      {/* Stage Teleprompter */}
      <div
        style={{
          flex: 1,
          minHeight: 85,
          padding: 12,
          borderRadius: 12,
          background: 'var(--vb-surface-elevated)',
          border: '1px solid var(--vb-border)',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center',
          textAlign: 'center',
          gap: 6
        }}
      >
        <div style={{ fontSize: 18, fontWeight: 800 }}>
          {lines[lineIdx] || 'Add lyrics in Lyrics Studio for live stage cues'}
        </div>
        {lines[lineIdx + 1] && (
          <div style={{ fontSize: 13, color: 'var(--vb-text-muted)' }}>Next: {lines[lineIdx + 1]}</div>
        )}
        <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
          <button className="vb-btn" disabled={lineIdx <= 0} onClick={() => setLineIdx((i) => Math.max(0, i - 1))}>
            Prev Cue
          </button>
          <button
            className="vb-btn vb-btn-primary"
            disabled={lineIdx >= Math.max(0, lines.length - 1)}
            onClick={() => setLineIdx((i) => Math.min(Math.max(0, lines.length - 1), i + 1))}
          >
            Next Cue
          </button>
        </div>
      </div>

      {/* Instant Vocal Preset Switches */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {quickPresets.map((p) => (
          <button
            key={p.id}
            className="vb-btn"
            disabled={!track}
            onClick={() => {
              if (track) projectStore.updateTrackEffects(track.id, JSON.parse(JSON.stringify(p.effects)), true);
            }}
          >
            <Sparkles size={12} /> {p.name}
          </button>
        ))}
      </div>
    </div>
  );
};
