import React, { useEffect, useState } from 'react';
import { Mic, Radio, Sparkles, Square } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import type { EngineTelemetryPayload } from '../../shared/ipcTypes';
import { VOCAL_PRESETS } from '../../shared/vocalPresets';
import { projectStore } from '../stores/projectStore';
import { telemetryStore } from '../stores/telemetryStore';

export const LivePerformanceWidget: React.FC<WidgetProps> = ({ linkedTrackId }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());
  const [lineIdx, setLineIdx] = useState(0);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ text: string; isError: boolean } | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);
  useEffect(() => telemetryStore.subscribe(setTelemetry), []);

  const lines = projSnap.project.lyrics.sections.flatMap((s) =>
    s.lines.map((l) => l.text).filter((t) => t.trim().length > 0)
  );
  const clampedIdx = lines.length > 0 ? Math.min(lineIdx, lines.length - 1) : 0;

  useEffect(() => {
    if (lineIdx !== clampedIdx) setLineIdx(clampedIdx);
  }, [lineIdx, clampedIdx]);

  const track =
    (linkedTrackId != null ? projSnap.project.tracks.find((t) => t.id === linkedTrackId) : undefined) ??
    projSnap.project.tracks.find((t) => t.id === projSnap.selectedTrackId) ??
    projSnap.project.tracks[0];

  const inputPeak = Math.max(
    Number.isFinite(telemetry.inputPeakL) ? telemetry.inputPeakL : 0,
    Number.isFinite(telemetry.inputPeakR) ? telemetry.inputPeakR : 0
  );
  const dbVal = inputPeak > 1e-5 ? 20 * Math.log10(inputPeak) : -72;
  const inputDbStr = inputPeak > 1e-5 ? dbVal.toFixed(1) : '-∞';
  // Logarithmic dBFS bar (-60 dB .. 0 dB) so quiet/normal vocals show real dynamics
  const meterPct = Math.max(0, Math.min(100, ((dbVal + 60) / 60) * 100));
  const quickPresets = VOCAL_PRESETS.slice(0, 4);

  const handlePanicStop = async () => {
    setBanner(null);
    try {
      const res = await projectStore.stopAndCommitRecording();
      setBanner({ text: res.message || 'Stopped playback & monitoring output.', isError: false });
    } catch (e) {
      setBanner({
        text: e instanceof Error ? e.message : 'Emergency stop failed.',
        isError: true
      });
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, height: '100%', fontSize: 12 }}>
      {/* Stage Status Readout */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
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
              {track ? ` · Target: ${track.name}` : ''}
            </div>
          </div>
        </div>
        <button
          className="vb-btn vb-btn-record"
          style={{ padding: '8px 14px', fontSize: 13 }}
          onClick={() => void handlePanicStop()}
        >
          <Square size={14} fill="currentColor" /> PANIC STOP
        </button>
      </div>

      {banner && (
        <div style={{ fontSize: 11.5, color: banner.isError ? 'var(--vb-danger)' : 'var(--vb-success)' }}>
          {banner.text}
        </div>
      )}

      {/* Live Mic Input Level (Log dBFS) */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Mic size={14} style={{ flexShrink: 0 }} />
        <span style={{ fontVariantNumeric: 'tabular-nums', minWidth: 105 }}>Mic In: {inputDbStr} dBFS</span>
        <div style={{ flex: 1, height: 10, borderRadius: 6, background: 'var(--vb-timeline-bg)', overflow: 'hidden' }}>
          <div
            style={{
              width: `${meterPct}%`,
              height: '100%',
              background: telemetry.inputClipping
                ? 'var(--vb-danger)'
                : dbVal > -6
                ? 'var(--vb-meter-yellow)'
                : 'var(--vb-meter-green)',
              transition: 'width 40ms linear'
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
          {lines[clampedIdx] || 'Add lyrics in Lyrics Studio for live stage cues'}
        </div>
        {lines[clampedIdx + 1] && (
          <div style={{ fontSize: 13, color: 'var(--vb-text-muted)' }}>Next: {lines[clampedIdx + 1]}</div>
        )}
        <div style={{ display: 'flex', gap: 6, marginTop: 4, alignItems: 'center' }}>
          <button
            className="vb-btn"
            disabled={clampedIdx <= 0}
            onClick={() => setLineIdx((i) => Math.max(0, i - 1))}
          >
            Prev Cue
          </button>
          {lines.length > 0 && (
            <span style={{ fontSize: 11, color: 'var(--vb-text-muted)', fontVariantNumeric: 'tabular-nums' }}>
              {clampedIdx + 1} / {lines.length}
            </span>
          )}
          <button
            className="vb-btn vb-btn-primary"
            disabled={clampedIdx >= Math.max(0, lines.length - 1)}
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
            className={`vb-btn ${activePresetId === p.id ? 'vb-btn-primary' : ''}`}
            disabled={!track}
            onClick={() => {
              if (!track) return;
              projectStore.updateTrackEffects(track.id, JSON.parse(JSON.stringify(p.effects)), true);
              setActivePresetId(p.id);
              setBanner({ text: `Applied '${p.name}' to '${track.name}'.`, isError: false });
            }}
          >
            <Sparkles size={12} /> {p.name}
          </button>
        ))}
      </div>
    </div>
  );
};
