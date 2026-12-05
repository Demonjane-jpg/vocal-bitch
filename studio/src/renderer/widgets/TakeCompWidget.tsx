import React, { useEffect, useState } from 'react';
import { BarChart3, Check, Layers, Play, Star, ThumbsDown, X } from 'lucide-react';
import type { CompSegment, TakeMetrics } from '../../shared/projectTypes';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';

interface StatusMsg {
  text: string;
  tone: 'info' | 'success' | 'warning' | 'error';
}

function fmtDb(v: unknown): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(1) : 'N/A';
}

function clampXfade(raw: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 25;
  return Math.max(0, Math.min(250, Math.round(n)));
}

export const TakeCompWidget: React.FC<WidgetProps> = ({ linkedTrackId }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [segments, setSegments] = useState<CompSegment[]>([]);
  const [dirtyDraft, setDirtyDraft] = useState(false);
  const [xfadeDraft, setXfadeDraft] = useState('25');
  const [analyzingId, setAnalyzingId] = useState<string | null>(null);
  const [status, setStatus] = useState<StatusMsg | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const targetTrackId = linkedTrackId ?? projSnap.selectedTrackId;
  const track =
    projSnap.project.tracks.find((t) => t.id === targetTrackId) ??
    projSnap.project.tracks[0];
  const sr = Math.max(1, projSnap.project.sampleRate || 48000);

  // Sync draft segments on track change, or when store updates and user hasn't modified local draft
  useEffect(() => {
    setSegments(track?.compSegments ?? []);
    setDirtyDraft(false);
    setStatus(null);
  }, [track?.id]);

  useEffect(() => {
    if (!dirtyDraft && track) {
      setSegments(track.compSegments ?? []);
    }
  }, [track?.compSegments, dirtyDraft, track]);

  if (!track) return <div style={{ fontSize: 12 }}>No track selected.</div>;

  const crossfadeMs = clampXfade(xfadeDraft);

  const analyzeTake = async (takeId: string, sourceId: string, durationSamples: number) => {
    if (!window.vbApi || analyzingId) return;
    if (!Number.isFinite(durationSamples) || durationSamples <= 0) {
      setStatus({ text: 'Cannot analyze empty take (0 audio frames).', tone: 'warning' });
      return;
    }
    setAnalyzingId(takeId);
    setStatus(null);
    try {
      const m = (await window.vbApi.engineCall('audio.analyzeClipMetrics', {
        sourceId,
        startSample: 0,
        endSample: Math.round(durationSamples)
      })) as TakeMetrics;
      projectStore.updateTake(track.id, takeId, { metrics: m }, false);
      setStatus({ text: 'Updated acoustic take metrics.', tone: 'success' });
    } catch (e) {
      setStatus({
        text: e instanceof Error ? e.message : 'Unable to analyze take.',
        tone: 'error'
      });
    } finally {
      setAnalyzingId(null);
    }
  };

  const auditionTake = async (takeId: string) => {
    const take = track.takes.find((t) => t.id === takeId);
    if (!take || !window.vbApi) return;
    setStatus(null);
    try {
      const hasClip = track.clips.some((c) => c.sourceId === take.sourceId && !c.muted);
      await window.vbApi.engineCall('transport.seek', {
        samplePos: Math.max(0, Math.round(take.startSample))
      });
      await window.vbApi.engineCall('transport.play');
      if (!hasClip) {
        setStatus({
          text: `Playing from ${(take.startSample / sr).toFixed(2)}s — note '${take.name}' is not currently an active clip on this track; add a comp slice and click Apply Comp to hear it isolated.`,
          tone: 'info'
        });
      }
    } catch (e) {
      setStatus({
        text: e instanceof Error ? e.message : 'Unable to start audition playback.',
        tone: 'error'
      });
    }
  };

  const addTakeSegment = (takeId: string) => {
    const take = track.takes.find((t) => t.id === takeId);
    if (!take || take.durationSamples <= 0) {
      setStatus({ text: 'Take has no audio frames to comp.', tone: 'warning' });
      return;
    }
    const takeStart = Math.max(0, Math.round(take.startSample));
    const takeEnd = takeStart + Math.max(0, Math.round(take.durationSamples));
    const lastEnd = segments.reduce((m, s) => Math.max(m, s.endSample), takeStart);
    const id = `seg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

    let start: number;
    let end: number;
    let infoNote: string | null = null;

    if (lastEnd < takeEnd) {
      start = Math.max(takeStart, lastEnd);
      end = Math.min(takeEnd, start + Math.round(sr * 4));
    } else {
      // Allow comping overlapping same-phrase takes (e.g. two <= 4s vocal takes recorded over the same bar)
      const half = Math.max(1, Math.floor((takeEnd - takeStart) / 2));
      const existingSameRange = segments.length > 0;
      start = existingSameRange ? takeStart + half : takeStart;
      end = takeEnd;
      if (end <= start) {
        start = takeStart;
        end = takeEnd;
      }
      infoNote = `Added phrase slice from '${take.name}' — adjust Start/End seconds below to set the exact crossover point.`;
    }

    setSegments((prev) => [
      ...prev,
      {
        id,
        takeId,
        startSample: start,
        endSample: end,
        crossfadeMs
      }
    ]);
    setDirtyDraft(true);
    if (infoNote) setStatus({ text: infoNote, tone: 'info' });
  };

  const updateSegmentBounds = (segId: string, field: 'startSample' | 'endSample', secRaw: string) => {
    const sec = Number(secRaw);
    if (!Number.isFinite(sec)) return;
    setSegments((prev) =>
      prev.map((s) => {
        if (s.id !== segId) return s;
        const tk = track.takes.find((t) => t.id === s.takeId);
        const minBound = tk ? Math.max(0, Math.round(tk.startSample)) : 0;
        const maxBound = tk ? minBound + Math.max(1, Math.round(tk.durationSamples)) : Math.round(sec * sr) + sr;
        const rawSample = Math.max(minBound, Math.min(maxBound, Math.round(sec * sr)));
        const minSpan = Math.max(1, Math.min(256, maxBound - minBound));
        if (field === 'startSample') {
          const nextStart = Math.min(rawSample, s.endSample - minSpan);
          return { ...s, startSample: Math.max(minBound, nextStart) };
        }
        const nextEnd = Math.max(rawSample, s.startSample + minSpan);
        return { ...s, endSample: Math.min(maxBound, nextEnd) };
      })
    );
    setDirtyDraft(true);
  };

  const removeSegment = (segId: string) => {
    setSegments((prev) => prev.filter((s) => s.id !== segId));
    setDirtyDraft(true);
  };

  const clearComp = () => {
    setSegments([]);
    setDirtyDraft(false);
    projectStore.clearCompSegments(track.id);
    setStatus({ text: 'Cleared comp slice list (existing timeline clips preserved).', tone: 'info' });
  };

  const applyComp = () => {
    if (segments.length === 0) return;
    const synced = segments.map((s) => ({ ...s, crossfadeMs }));
    projectStore.applyCompToTrack(track.id, synced);
    setSegments(synced);
    setDirtyDraft(false);
    setStatus({
      text: `Applied ${synced.length} overlapping equal-power comp slice(s) (${crossfadeMs} ms xfade). Undo with Ctrl+Z.`,
      tone: 'success'
    });
  };

  const statusColor =
    status?.tone === 'error'
      ? 'var(--vb-danger)'
      : status?.tone === 'warning'
      ? 'var(--vb-warning)'
      : status?.tone === 'success'
      ? 'var(--vb-success)'
      : 'var(--vb-text-secondary)';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12, height: '100%', minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
        <strong style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {track.name} — Takes ({track.takes.length})
        </strong>
        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, flexShrink: 0 }}>
          Crossfade (ms):
          <input
            type="number"
            className="vb-input"
            min={0}
            max={250}
            value={xfadeDraft}
            onChange={(e) => setXfadeDraft(e.target.value)}
            onBlur={() => setXfadeDraft(String(clampXfade(xfadeDraft)))}
            style={{ width: 60 }}
          />
        </label>
      </div>

      <div className="vb-scroll" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {track.takes.length === 0 && (
          <div style={{ color: 'var(--vb-text-muted)', fontSize: 11.5 }}>
            Record takes on this track to audition, compare technical quality, and assemble a non-destructive comp.
          </div>
        )}

        {track.takes.map((take) => {
          const isAnalyzing = analyzingId === take.id;
          const durSec = Math.max(0, take.durationSamples) / sr;
          return (
            <div
              key={take.id}
              style={{
                padding: 8,
                borderRadius: 10,
                background: 'var(--vb-surface-muted)',
                border: `1px solid ${take.favorite ? 'var(--vb-accent-primary)' : take.rejected ? 'var(--vb-danger)' : 'var(--vb-border)'}`,
                opacity: take.rejected ? 0.65 : 1
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 5 }}>
                <input
                  className="vb-input"
                  aria-label="Take name"
                  value={take.name}
                  onFocus={() => projectStore.pushUndoCheckpoint()}
                  onChange={(e) => projectStore.updateTake(track.id, take.id, { name: e.target.value }, false)}
                  style={{ flex: 1, minWidth: 96, fontWeight: 700 }}
                />
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                  <button
                    className="vb-btn-icon"
                    title={`Audition from ${(take.startSample / sr).toFixed(2)}s (${durSec.toFixed(1)}s)`}
                    aria-label={`Audition ${take.name}`}
                    onClick={() => void auditionTake(take.id)}
                  >
                    <Play size={12} />
                  </button>
                  <button
                    className={`vb-btn-icon ${take.favorite ? 'vb-btn-primary' : ''}`}
                    title="Favorite take"
                    aria-label={`Favorite ${take.name}`}
                    onClick={() => projectStore.updateTake(track.id, take.id, { favorite: !take.favorite, rejected: false })}
                  >
                    <Star size={13} />
                  </button>
                  <button
                    className="vb-btn-icon"
                    style={
                      take.rejected
                        ? { background: 'var(--vb-danger)', color: '#FFFFFF', borderColor: 'var(--vb-danger)' }
                        : undefined
                    }
                    title={take.rejected ? 'Restore take' : 'Mark rejected (non-destructive)'}
                    aria-label={take.rejected ? `Restore ${take.name}` : `Reject ${take.name}`}
                    onClick={() => projectStore.updateTake(track.id, take.id, { rejected: !take.rejected, favorite: false })}
                  >
                    <ThumbsDown size={13} />
                  </button>
                  <button
                    className="vb-btn"
                    disabled={Boolean(analyzingId) || take.durationSamples <= 0}
                    onClick={() => void analyzeTake(take.id, take.sourceId, take.durationSamples)}
                    title="Measure peak, RMS, clipping, and noise floor"
                  >
                    <BarChart3 size={12} /> {isAnalyzing ? 'Analyzing...' : 'Analyze'}
                  </button>
                  <button className="vb-btn" onClick={() => addTakeSegment(take.id)}>
                    <Layers size={12} /> + Comp Slice
                  </button>
                </div>
              </div>

              {take.metrics && (
                <div style={{ marginTop: 4, fontSize: 11, color: 'var(--vb-text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                  Peak: {fmtDb(take.metrics.peakDb)} dBFS · RMS: {fmtDb(take.metrics.rmsDb)} dBFS · Floor:{' '}
                  {fmtDb(take.metrics.noiseFloorDb)} dBFS · Clips:{' '}
                  {Number.isFinite(take.metrics.clippingSamples) ? take.metrics.clippingSamples : 0}
                </div>
              )}

              <input
                className="vb-input"
                placeholder="Take notes..."
                value={take.notes}
                onFocus={() => projectStore.pushUndoCheckpoint()}
                onChange={(e) => projectStore.updateTake(track.id, take.id, { notes: e.target.value }, false)}
                style={{ width: '100%', marginTop: 5, fontSize: 11 }}
              />
            </div>
          );
        })}
      </div>

      {segments.length > 0 && (
        <div
          className="vb-scroll"
          style={{
            padding: 8,
            borderRadius: 10,
            background: 'var(--vb-surface-elevated)',
            border: '1px solid var(--vb-border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
            maxHeight: 190,
            flexShrink: 0
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
            <strong>Comp Assembly ({segments.length} slices)</strong>
            <div style={{ display: 'flex', gap: 6 }}>
              <button className="vb-btn" onClick={clearComp}>Clear</button>
              <button
                className="vb-btn vb-btn-primary"
                onClick={applyComp}
                title="Replaces active clips on this track with the crossfaded comp (undoable with Ctrl+Z; originals stay intact)"
              >
                <Check size={13} /> Apply Comp
              </button>
            </div>
          </div>
          {segments.map((s) => {
            const tk = track.takes.find((t) => t.id === s.takeId);
            const startSec = Number.isFinite(s.startSample) ? s.startSample / sr : 0;
            const endSec = Number.isFinite(s.endSample) ? s.endSample / sr : 0;
            return (
              <div
                key={s.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                  flexWrap: 'wrap',
                  fontSize: 11,
                  color: 'var(--vb-text-secondary)'
                }}
              >
                <span style={{ fontWeight: 600, minWidth: 70 }}>{tk?.name ?? s.takeId}:</span>
                <input
                  type="number"
                  className="vb-input"
                  aria-label="Slice start seconds"
                  step={0.1}
                  min={tk ? Number((tk.startSample / sr).toFixed(2)) : 0}
                  value={Number(startSec.toFixed(2))}
                  onChange={(e) => updateSegmentBounds(s.id, 'startSample', e.target.value)}
                  style={{ width: 64, fontSize: 11, padding: '2px 5px' }}
                />
                <span>s →</span>
                <input
                  type="number"
                  className="vb-input"
                  aria-label="Slice end seconds"
                  step={0.1}
                  min={0}
                  value={Number(endSec.toFixed(2))}
                  onChange={(e) => updateSegmentBounds(s.id, 'endSample', e.target.value)}
                  style={{ width: 64, fontSize: 11, padding: '2px 5px' }}
                />
                <span>s ({crossfadeMs}ms)</span>
                <button
                  className="vb-btn-icon"
                  title="Remove comp slice"
                  aria-label="Remove comp slice"
                  onClick={() => removeSegment(s.id)}
                  style={{ marginLeft: 'auto', padding: 2 }}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {status && <div style={{ fontSize: 11, color: statusColor }}>{status.text}</div>}
    </div>
  );
};
