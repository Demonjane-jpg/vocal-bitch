import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Copy,
  FileAudio,
  Magnet,
  MousePointer,
  Plus,
  Scissors,
  Trash2,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import type { AudioClip, ProjectTrack } from '../../shared/projectTypes';
import type { EngineTelemetryPayload } from '../../shared/ipcTypes';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';
import { telemetryStore } from '../stores/telemetryStore';

type TimelineTool = 'select' | 'split';

export const TimelineWidget: React.FC<WidgetProps> = ({ complexity }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());
  const [tool, setTool] = useState<TimelineTool>('select');
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [pxPerSec, setPxPerSec] = useState(54);
  const [trackHeight, setTrackHeight] = useState(74);
  const [peaksBySource, setPeaksBySource] = useState<Record<string, [number, number][]>>({});
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);
  useEffect(() => telemetryStore.subscribe(setTelemetry), []);

  const project = projSnap.project;
  const sampleRate = project.sampleRate || 48000;

  // Fetch cached peaks from vb-engine whenever new assets appear
  useEffect(() => {
    const fetchMissingPeaks = async () => {
      if (!window.vbApi) return;
      for (const asset of Object.values(project.assets)) {
        if (peaksBySource[asset.sourceId]) continue;
        try {
          const res = (await window.vbApi.engineCall('audio.getPeaks', {
            sourceId: asset.sourceId,
            startSample: 0,
            endSample: asset.frameCount,
            numBins: 1200
          })) as { peaks: [number, number][] };
          setPeaksBySource((prev) => ({ ...prev, [asset.sourceId]: res.peaks }));
        } catch {
          // Source may not be loaded into engine yet
        }
      }
    };
    void fetchMissingPeaks();
  }, [project.assets, peaksBySource]);

  const snapSample = useCallback(
    (rawSample: number): number => {
      if (!snapEnabled) return Math.max(0, Math.round(rawSample));
      const beatSamples = (60 / Math.max(30, project.tempoBpm)) * sampleRate;
      const grid = beatSamples / 2; // 1/8 note snap
      return Math.max(0, Math.round(Math.round(rawSample / grid) * grid));
    },
    [snapEnabled, project.tempoBpm, sampleRate]
  );

  // Locate selected clip + track for clip inspector controls
  let selectedClipInfo: { track: ProjectTrack; clip: AudioClip } | null = null;
  if (projSnap.selectedClipId != null) {
    for (const t of project.tracks) {
      const c = t.clips.find((cl) => cl.id === projSnap.selectedClipId);
      if (c) {
        selectedClipInfo = { track: t, clip: c };
        break;
      }
    }
  }

  // Render Canvas2D timeline waveforms, beat grid, loop range, and playhead
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(300, container.clientWidth);
    const rulerH = 26;
    const height = Math.max(180, rulerH + project.tracks.length * trackHeight);
    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
    }
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);

    const css = getComputedStyle(document.documentElement);
    const bg = css.getPropertyValue('--vb-timeline-bg').trim() || 'rgba(255,255,255,0.45)';
    const gridColor = css.getPropertyValue('--vb-timeline-grid').trim() || 'rgba(128,108,184,0.18)';
    const textMuted = css.getPropertyValue('--vb-text-muted').trim() || '#6D5E94';
    const playheadCol = css.getPropertyValue('--vb-playhead').trim() || '#EE4B8C';

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // Beat grid & ruler
    const secPerBeat = 60 / Math.max(30, project.tempoBpm);
    const pxPerBeat = secPerBeat * pxPerSec;
    const totalBeats = Math.ceil(width / Math.max(8, pxPerBeat));

    ctx.font = '10.5px Segoe UI, sans-serif';
    for (let b = 0; b <= totalBeats; b++) {
      const x = Math.round(b * pxPerBeat) + 0.5;
      const isBar = b % project.timeSignatureNumerator === 0;
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = isBar ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(x, rulerH);
      ctx.lineTo(x, height);
      ctx.stroke();

      if (isBar) {
        const barNum = Math.floor(b / project.timeSignatureNumerator) + 1;
        ctx.fillStyle = textMuted;
        ctx.fillText(`${barNum}`, x + 4, 17);
      }
    }

    // Loop region highlight
    if (project.loopEnabled && project.loopEndSamples > project.loopStartSamples) {
      const lx0 = (project.loopStartSamples / sampleRate) * pxPerSec;
      const lx1 = (project.loopEndSamples / sampleRate) * pxPerSec;
      ctx.fillStyle = 'rgba(166, 107, 232, 0.14)';
      ctx.fillRect(lx0, 0, lx1 - lx0, rulerH);
      ctx.fillStyle = 'rgba(166, 107, 232, 0.7)';
      ctx.fillRect(lx0, rulerH - 3, lx1 - lx0, 3);
    }

    // Tracks & Clips
    project.tracks.forEach((track, tIdx) => {
      const y = rulerH + tIdx * trackHeight;
      ctx.strokeStyle = gridColor;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();

      for (const clip of track.clips) {
        const cx = (clip.timelineStartSamples / sampleRate) * pxPerSec;
        const cw = Math.max(4, (clip.durationSamples / sampleRate) * pxPerSec);
        const cy = y + 5;
        const ch = trackHeight - 10;
        const isSel = clip.id === projSnap.selectedClipId;
        const baseColor = clip.color || track.color || '#A66BE8';

        ctx.save();
        ctx.beginPath();
        ctx.roundRect(cx, cy, cw, ch, 9);
        ctx.clip();

        // Translucent clip fill
        ctx.fillStyle = `${baseColor}44`;
        ctx.fillRect(cx, cy, cw, ch);

        // Real cached waveform rendering
        const peaks = peaksBySource[clip.sourceId];
        const asset = project.assets[clip.sourceId];
        if (peaks && peaks.length > 0 && asset && asset.frameCount > 0) {
          const midY = cy + ch / 2 + 5;
          const ampScale = (ch - 22) * 0.48 * Math.min(2, Math.pow(10, clip.gainDb / 20));
          ctx.strokeStyle = clip.muted ? textMuted : baseColor;
          ctx.lineWidth = 1.25;
          ctx.beginPath();

          const stepPx = Math.max(1, cw / Math.min(cw, 900));
          for (let px = 0; px < cw; px += stepPx) {
            const fracInClip = px / cw;
            const srcSample = clip.sourceOffsetSamples + fracInClip * clip.durationSamples;
            const binIdx = Math.min(
              peaks.length - 1,
              Math.max(0, Math.floor((srcSample / asset.frameCount) * peaks.length))
            );
            const [minV, maxV] = peaks[binIdx];
            const xPos = cx + px;
            ctx.moveTo(xPos, midY - maxV * ampScale);
            ctx.lineTo(xPos, midY - minV * ampScale);
          }
          ctx.stroke();
        }

        // Fade overlays
        if (clip.fadeInSamples > 0) {
          const fw = Math.min(cw, (clip.fadeInSamples / sampleRate) * pxPerSec);
          ctx.fillStyle = 'rgba(0,0,0,0.18)';
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + fw, cy);
          ctx.lineTo(cx, cy + ch);
          ctx.closePath();
          ctx.fill();
        }
        if (clip.fadeOutSamples > 0) {
          const fw = Math.min(cw, (clip.fadeOutSamples / sampleRate) * pxPerSec);
          ctx.fillStyle = 'rgba(0,0,0,0.18)';
          ctx.beginPath();
          ctx.moveTo(cx + cw, cy);
          ctx.lineTo(cx + cw - fw, cy);
          ctx.lineTo(cx + cw, cy + ch);
          ctx.closePath();
          ctx.fill();
        }

        // Clip title bar
        ctx.fillStyle = `${baseColor}cc`;
        ctx.fillRect(cx, cy, cw, 16);
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '600 10.5px Segoe UI, sans-serif';
        ctx.fillText(clip.name, cx + 6, cy + 12);
        ctx.restore();

        // Selection border
        ctx.strokeStyle = isSel ? '#FFFFFF' : baseColor;
        ctx.lineWidth = isSel ? 2 : 1;
        ctx.beginPath();
        ctx.roundRect(cx, cy, cw, ch, 9);
        ctx.stroke();
      }
    });

    // Playhead
    const playX = (telemetry.playheadSamples / sampleRate) * pxPerSec;
    ctx.strokeStyle = playheadCol;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(playX, 0);
    ctx.lineTo(playX, height);
    ctx.stroke();

    ctx.fillStyle = playheadCol;
    ctx.beginPath();
    ctx.moveTo(playX - 6, 0);
    ctx.lineTo(playX + 6, 0);
    ctx.lineTo(playX, 10);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }, [project, projSnap.selectedClipId, telemetry.playheadSamples, pxPerSec, trackHeight, peaksBySource, sampleRate]);

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const rulerH = 26;

    // Click in ruler seeks playhead
    if (y <= rulerH) {
      const targetSample = Math.max(0, Math.round((x / pxPerSec) * sampleRate));
      void window.vbApi?.engineCall('transport.seek', { samplePos: targetSample });
      return;
    }

    const trackIdx = Math.floor((y - rulerH) / trackHeight);
    const track = project.tracks[trackIdx];
    if (!track) return;
    projectStore.selectTrack(track.id);

    const clickSample = (x / pxPerSec) * sampleRate;
    const hitClip = track.clips.find(
      (c) => clickSample >= c.timelineStartSamples && clickSample <= c.timelineStartSamples + c.durationSamples
    );

    if (!hitClip) {
      projectStore.selectClip(null);
      return;
    }
    projectStore.selectClip(hitClip.id);

    if (tool === 'split') {
      projectStore.splitClipAtSample(track.id, hitClip.id, snapSample(clickSample));
      return;
    }

    // Check left/right trim edge or drag-move body
    const clipX0 = (hitClip.timelineStartSamples / sampleRate) * pxPerSec;
    const clipX1 = ((hitClip.timelineStartSamples + hitClip.durationSamples) / sampleRate) * pxPerSec;
    const nearLeft = Math.abs(x - clipX0) < 8;
    const nearRight = Math.abs(x - clipX1) < 8;
    const startX = e.clientX;
    const origStart = hitClip.timelineStartSamples;
    const origDur = hitClip.durationSamples;
    const origOff = hitClip.sourceOffsetSamples;
    let checkpointSaved = false;

    const onMove = (ev: MouseEvent) => {
      if (!checkpointSaved) {
        projectStore.pushUndoCheckpoint();
        checkpointSaved = true;
      }
      const dxSamples = ((ev.clientX - startX) / pxPerSec) * sampleRate;
      if (nearLeft) {
        const maxDelta = origDur - 512;
        const clamped = Math.max(-origOff, Math.min(maxDelta, Math.round(dxSamples)));
        projectStore.updateClip(
          track.id,
          hitClip.id,
          {
            timelineStartSamples: Math.max(0, origStart + clamped),
            sourceOffsetSamples: Math.max(0, origOff + clamped),
            durationSamples: Math.max(512, origDur - clamped)
          },
          false
        );
      } else if (nearRight) {
        const asset = project.assets[hitClip.sourceId];
        const maxDur = asset ? asset.frameCount - origOff : origDur + Math.abs(dxSamples);
        const nextDur = Math.max(512, Math.min(maxDur, Math.round(origDur + dxSamples)));
        projectStore.updateClip(track.id, hitClip.id, { durationSamples: nextDur }, false);
      } else {
        const targetStart = snapSample(origStart + dxSamples);
        projectStore.updateClip(track.id, hitClip.id, { timelineStartSamples: targetStart }, false);
      }
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleImportWav = async (targetTrackId?: number) => {
    if (!window.vbApi) return;
    const res = await window.vbApi.importWavDialog(projSnap.projectDir, sampleRate);
    if (!res) return;
    const tid = targetTrackId ?? projSnap.selectedTrackId ?? project.tracks[0]?.id;
    if (!tid) return;
    projectStore.addAssetAndClip(
      tid,
      {
        sourceId: res.sourceId,
        name: res.name,
        relativePath: res.relativePath,
        absolutePath: res.filePath,
        sampleRate,
        originalSampleRate: res.originalSampleRate,
        frameCount: res.frameCount,
        isOriginalRecording: false,
        createdAt: new Date().toISOString()
      },
      telemetry.playheadSamples
    );
  };

  const handleDropFile = async (e: React.DragEvent) => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files);
    const wav = files.find((f) => f.name.toLowerCase().endsWith('.wav'));
    if (!wav || !window.vbApi) return;
    const filePath = (wav as File & { path?: string }).path;
    if (!filePath) return;
    const res = await window.vbApi.importWavPath(filePath, projSnap.projectDir, sampleRate);
    const tid = projSnap.selectedTrackId ?? project.tracks[0]?.id;
    if (!tid) return;
    projectStore.addAssetAndClip(
      tid,
      {
        sourceId: res.sourceId,
        name: res.name,
        relativePath: res.relativePath,
        absolutePath: res.filePath,
        sampleRate,
        originalSampleRate: res.originalSampleRate,
        frameCount: res.frameCount,
        isOriginalRecording: false,
        createdAt: new Date().toISOString()
      },
      0
    );
  };

  return (
    <div
      style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: 8 }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={handleDropFile}
    >
      {/* Toolbar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <button
          className={`vb-btn ${tool === 'select' ? 'vb-btn-primary' : ''}`}
          onClick={() => setTool('select')}
          title="Select / Move / Trim Clips"
        >
          <MousePointer size={13} /> Select
        </button>
        <button
          className={`vb-btn ${tool === 'split' ? 'vb-btn-primary' : ''}`}
          onClick={() => setTool('split')}
          title="Split Clip at Click"
        >
          <Scissors size={13} /> Split
        </button>
        {selectedClipInfo && (
          <>
            <button
              className="vb-btn"
              onClick={() =>
                projectStore.splitClipAtSample(
                  selectedClipInfo!.track.id,
                  selectedClipInfo!.clip.id,
                  telemetry.playheadSamples
                )
              }
              title="Split selected clip at playhead"
            >
              Split @ Playhead
            </button>
            <button
              className="vb-btn"
              onClick={() =>
                projectStore.duplicateClip(selectedClipInfo!.track.id, selectedClipInfo!.clip.id)
              }
              title="Duplicate selected clip"
            >
              <Copy size={13} />
            </button>
            <button
              className="vb-btn"
              onClick={() =>
                projectStore.deleteClip(selectedClipInfo!.track.id, selectedClipInfo!.clip.id)
              }
              title="Delete clip (non-destructive; original file preserved)"
            >
              <Trash2 size={13} />
            </button>
          </>
        )}

        <button
          className={`vb-btn ${snapEnabled ? 'vb-btn-primary' : ''}`}
          onClick={() => setSnapEnabled((s) => !s)}
          title="Snap to Beat Grid"
        >
          <Magnet size={13} /> Snap
        </button>

        <button className="vb-btn" onClick={() => void handleImportWav()}>
          <FileAudio size={13} /> Import WAV
        </button>

        <button
          className="vb-btn"
          onClick={() => projectStore.addTrack(`Vocal ${project.tracks.length + 1}`, 'lead_vocal')}
        >
          <Plus size={13} /> Track
        </button>

        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            className="vb-btn-icon"
            title="Zoom Out"
            onClick={() => setPxPerSec((z) => Math.max(12, z * 0.75))}
          >
            <ZoomOut size={14} />
          </button>
          <button
            className="vb-btn-icon"
            title="Zoom In"
            onClick={() => setPxPerSec((z) => Math.min(400, z * 1.33))}
          >
            <ZoomIn size={14} />
          </button>
        </div>
      </div>

      {/* Selected Clip Controls */}
      {complexity !== 'simple' && selectedClipInfo && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
            padding: '5px 10px',
            borderRadius: 10,
            background: 'var(--vb-surface-muted)',
            fontSize: 11.5
          }}
        >
          <strong>{selectedClipInfo.clip.name}</strong>
          <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            Gain:
            <input
              type="range"
              min={-24}
              max={12}
              step={0.5}
              value={selectedClipInfo.clip.gainDb}
              onChange={(e) =>
                projectStore.updateClip(
                  selectedClipInfo!.track.id,
                  selectedClipInfo!.clip.id,
                  { gainDb: Number(e.target.value) },
                  true
                )
              }
            />
            <span>{selectedClipInfo.clip.gainDb.toFixed(1)} dB</span>
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            Fade In (ms):
            <input
              type="number"
              className="vb-input"
              min={0}
              max={5000}
              step={10}
              value={Math.round((selectedClipInfo.clip.fadeInSamples / sampleRate) * 1000)}
              onChange={(e) =>
                projectStore.updateClip(
                  selectedClipInfo!.track.id,
                  selectedClipInfo!.clip.id,
                  { fadeInSamples: Math.round((Number(e.target.value) / 1000) * sampleRate) },
                  true
                )
              }
              style={{ width: 64 }}
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            Fade Out (ms):
            <input
              type="number"
              className="vb-input"
              min={0}
              max={5000}
              step={10}
              value={Math.round((selectedClipInfo.clip.fadeOutSamples / sampleRate) * 1000)}
              onChange={(e) =>
                projectStore.updateClip(
                  selectedClipInfo!.track.id,
                  selectedClipInfo!.clip.id,
                  { fadeOutSamples: Math.round((Number(e.target.value) / 1000) * sampleRate) },
                  true
                )
              }
              style={{ width: 64 }}
            />
          </label>
        </div>
      )}

      {/* Main Timeline Body: Track Headers + Canvas */}
      <div style={{ display: 'flex', flex: 1, minHeight: 0, overflow: 'auto', borderRadius: 12, border: '1px solid var(--vb-border)' }}>
        <div style={{ width: 175, flexShrink: 0, background: 'var(--vb-surface-muted)', borderRight: '1px solid var(--vb-border)' }}>
          <div style={{ height: 26, padding: '4px 8px', fontSize: 11, fontWeight: 700, color: 'var(--vb-text-muted)', borderBottom: '1px solid var(--vb-border)' }}>
            Tracks ({project.tracks.length})
          </div>
          {project.tracks.map((t) => (
            <div
              key={t.id}
              onClick={() => projectStore.selectTrack(t.id)}
              style={{
                height: trackHeight,
                padding: '6px 8px',
                borderBottom: '1px solid var(--vb-timeline-grid)',
                background: projSnap.selectedTrackId === t.id ? 'rgba(166,107,232,0.14)' : 'transparent',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                cursor: 'pointer'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: t.color, flexShrink: 0 }} />
                <span style={{ fontSize: 12, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {t.name}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 4 }}>
                <button
                  className="vb-btn"
                  style={{
                    padding: '2px 6px',
                    fontSize: 10.5,
                    background: t.mute ? 'var(--vb-warning)' : undefined,
                    color: t.mute ? '#fff' : undefined
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    projectStore.updateTrack(t.id, { mute: !t.mute }, true);
                  }}
                >
                  M
                </button>
                <button
                  className="vb-btn"
                  style={{
                    padding: '2px 6px',
                    fontSize: 10.5,
                    background: t.solo ? 'var(--vb-accent-primary)' : undefined,
                    color: t.solo ? '#fff' : undefined
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    projectStore.updateTrack(t.id, { solo: !t.solo }, true);
                  }}
                >
                  S
                </button>
                <button
                  className="vb-btn"
                  style={{
                    padding: '2px 6px',
                    fontSize: 10.5,
                    background: t.armed ? 'var(--vb-record)' : undefined,
                    color: t.armed ? '#fff' : undefined
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    projectStore.updateTrack(t.id, { armed: !t.armed }, false);
                  }}
                >
                  R
                </button>
              </div>
            </div>
          ))}
        </div>

        <div ref={containerRef} style={{ flex: 1, minWidth: 0, overflowX: 'auto' }}>
          <canvas
            ref={canvasRef}
            onMouseDown={handleCanvasMouseDown}
            style={{ display: 'block', cursor: tool === 'split' ? 'crosshair' : 'default' }}
          />
        </div>
      </div>

      {complexity === 'advanced' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11 }}>
          <span>Track Height:</span>
          <input
            type="range"
            min={52}
            max={130}
            value={trackHeight}
            onChange={(e) => setTrackHeight(Number(e.target.value))}
          />
          <span style={{ color: 'var(--vb-text-muted)' }}>
            Non-destructive editing active — original recordings in audio/originals/ are immutable.
          </span>
        </div>
      )}
    </div>
  );
};
