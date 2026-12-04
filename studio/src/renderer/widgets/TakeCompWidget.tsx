import React, { useEffect, useState } from 'react';
import { BarChart3, Check, Layers, Star, ThumbsDown } from 'lucide-react';
import type { CompSegment, TakeMetrics } from '../../shared/projectTypes';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';

export const TakeCompWidget: React.FC<WidgetProps> = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [segments, setSegments] = useState<CompSegment[]>([]);
  const [crossfadeMs, setCrossfadeMs] = useState(25);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const track =
    projSnap.project.tracks.find((t) => t.id === projSnap.selectedTrackId) ??
    projSnap.project.tracks[0];
  const sr = projSnap.project.sampleRate || 48000;

  useEffect(() => {
    if (track) setSegments(track.compSegments ?? []);
  }, [track?.id, track?.compSegments]);

  if (!track) return <div style={{ fontSize: 12 }}>No track selected.</div>;

  const analyzeTake = async (takeId: string, sourceId: string, durationSamples: number) => {
    if (!window.vbApi) return;
    try {
      const m = (await window.vbApi.engineCall('audio.analyzeClipMetrics', {
        sourceId,
        startSample: 0,
        endSample: durationSamples
      })) as TakeMetrics;
      projectStore.updateTake(track.id, takeId, { metrics: m });
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Unable to analyze take.');
    }
  };

  const addTakeSegment = (takeId: string) => {
    const take = track.takes.find((t) => t.id === takeId);
    if (!take) return;
    const lastEnd = segments.reduce((m, s) => Math.max(m, s.endSample), take.startSample);
    const start = Math.max(take.startSample, lastEnd);
    const end = Math.min(take.startSample + take.durationSamples, start + Math.round(sr * 4));
    if (end <= start) return;
    setSegments((prev) => [
      ...prev,
      {
        id: `seg_${Date.now().toString(36)}`,
        takeId,
        startSample: start,
        endSample: end,
        crossfadeMs
      }
    ]);
  };

  const applyComp = () => {
    if (segments.length === 0) return;
    projectStore.applyCompToTrack(track.id, segments);
    setStatus(`Applied ${segments.length} non-destructive comp segment(s) with crossfades.`);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12, height: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
        <strong>{track.name} — Takes ({track.takes.length})</strong>
        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
          Crossfade (ms):
          <input
            type="number"
            className="vb-input"
            min={0}
            max={250}
            value={crossfadeMs}
            onChange={(e) => setCrossfadeMs(Math.max(0, Number(e.target.value) || 0))}
            style={{ width: 56 }}
          />
        </label>
      </div>

      <div className="vb-scroll" style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {track.takes.length === 0 && (
          <div style={{ color: 'var(--vb-text-muted)', fontSize: 11.5 }}>
            Record takes on this track to audition, compare technical quality, and assemble a non-destructive comp.
          </div>
        )}

        {track.takes.map((take) => (
          <div
            key={take.id}
            style={{
              padding: 8,
              borderRadius: 10,
              background: 'var(--vb-surface-muted)',
              border: `1px solid ${take.favorite ? 'var(--vb-accent-primary)' : 'var(--vb-border)'}`,
              opacity: take.rejected ? 0.55 : 1
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <input
                className="vb-input"
                value={take.name}
                onChange={(e) => projectStore.updateTake(track.id, take.id, { name: e.target.value })}
                style={{ flex: 1, fontWeight: 700 }}
              />
              <button
                className={`vb-btn-icon ${take.favorite ? 'vb-btn-primary' : ''}`}
                title="Favorite take"
                onClick={() => projectStore.updateTake(track.id, take.id, { favorite: !take.favorite, rejected: false })}
              >
                <Star size={13} />
              </button>
              <button
                className="vb-btn-icon"
                title={take.rejected ? 'Restore take' : 'Mark rejected (non-destructive)'}
                onClick={() => projectStore.updateTake(track.id, take.id, { rejected: !take.rejected, favorite: false })}
              >
                <ThumbsDown size={13} />
              </button>
              <button
                className="vb-btn"
                onClick={() => void analyzeTake(take.id, take.sourceId, take.durationSamples)}
                title="Measure peak, RMS, clipping, and noise floor"
              >
                <BarChart3 size={12} /> Analyze
              </button>
              <button className="vb-btn" onClick={() => addTakeSegment(take.id)}>
                <Layers size={12} /> + Comp Slice
              </button>
            </div>

            {take.metrics && (
              <div style={{ marginTop: 4, fontSize: 11, color: 'var(--vb-text-secondary)' }}>
                Peak: {take.metrics.peakDb.toFixed(1)} dBFS · RMS: {take.metrics.rmsDb.toFixed(1)} dBFS · Floor:{' '}
                {take.metrics.noiseFloorDb.toFixed(1)} dBFS · Clips: {take.metrics.clippingSamples}
              </div>
            )}

            <input
              className="vb-input"
              placeholder="Take notes..."
              value={take.notes}
              onChange={(e) => projectStore.updateTake(track.id, take.id, { notes: e.target.value })}
              style={{ width: '100%', marginTop: 5, fontSize: 11 }}
            />
          </div>
        ))}
      </div>

      {segments.length > 0 && (
        <div
          style={{
            padding: 8,
            borderRadius: 10,
            background: 'var(--vb-surface-elevated)',
            border: '1px solid var(--vb-border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 5
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong>Comp Assembly ({segments.length} slices)</strong>
            <div style={{ display: 'flex', gap: 6 }}>
              <button className="vb-btn" onClick={() => setSegments([])}>Clear</button>
              <button className="vb-btn vb-btn-primary" onClick={applyComp}>
                <Check size={13} /> Apply Comp to Track
              </button>
            </div>
          </div>
          {segments.map((s) => (
            <div key={s.id} style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>
              Take {track.takes.find((t) => t.id === s.takeId)?.name ?? s.takeId}:{' '}
              {(s.startSample / sr).toFixed(2)}s → {(s.endSample / sr).toFixed(2)}s ({s.crossfadeMs}ms xfade)
            </div>
          ))}
        </div>
      )}

      {status && <div style={{ fontSize: 11, color: 'var(--vb-success)' }}>{status}</div>}
    </div>
  );
};
