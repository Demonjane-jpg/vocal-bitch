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
import { workspaceStore } from '../stores/workspaceStore';

type TimelineTool = 'select' | 'split';

const RULER_H = 26;

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
  } else {
    ctx.rect(x, y, w, h);
  }
}

export const TimelineWidget: React.FC<WidgetProps> = ({ complexity, linkedTrackId }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());
  const [themeRev, setThemeRev] = useState(0);
  const [tool, setTool] = useState<TimelineTool>('select');
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [pxPerSec, setPxPerSec] = useState(54);
  const [trackHeight, setTrackHeight] = useState(74);
  const [viewportWidth, setViewportWidth] = useState(640);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [hoverCursor, setHoverCursor] = useState<string>('default');
  const [status, setStatus] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);
  const [peaksBySource, setPeaksBySource] = useState<Record<string, [number, number][]>>({});

  const [fadeInDraft, setFadeInDraft] = useState('0');
  const [fadeOutDraft, setFadeOutDraft] = useState('0');
  const [fadeFocus, setFadeFocus] = useState<'in' | 'out' | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scrollWrapRef = useRef<HTMLDivElement>(null);
  const peaksRef = useRef<Record<string, [number, number][]>>({});
  const inFlightPeaksRef = useRef<Set<string>>(new Set());
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const unsubProj = projectStore.subscribe(setProjSnap);
    const unsubTel = telemetryStore.subscribe(setTelemetry);
    const unsubWs = workspaceStore.subscribe(() => setThemeRev((r) => r + 1));
    return () => {
      unsubProj();
      unsubTel();
      unsubWs();
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    peaksRef.current = peaksBySource;
  }, [peaksBySource]);

  useEffect(() => {
    const el = scrollWrapRef.current;
    if (!el) return;
    const measure = () => {
      const next = Math.max(260, Math.round(el.clientWidth || 640));
      setViewportWidth((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const project = projSnap.project;
  const sampleRate = Math.max(1, project.sampleRate || 48000);
  const activeTrackId = linkedTrackId ?? projSnap.selectedTrackId;

  // Fetch cached waveform peaks without O(N^2) duplicate loops, infinite retries, or memory leaks
  useEffect(() => {
    const assetIds = new Set(Object.keys(project.assets));
    // Prune stale source keys from prior/deleted projects
    setPeaksBySource((prev) => {
      let pruned = false;
      const next: Record<string, [number, number][]> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (assetIds.has(k)) {
          next[k] = v;
        } else {
          pruned = true;
        }
      }
      return pruned ? next : prev;
    });

    if (!window.vbApi) return;
    let cancelled = false;

    const loadMissing = async () => {
      for (const asset of Object.values(project.assets)) {
        if (cancelled) return;
        const sid = asset.sourceId;
        if (!sid || asset.frameCount <= 0) continue;
        if (peaksRef.current[sid] || inFlightPeaksRef.current.has(sid)) continue;

        inFlightPeaksRef.current.add(sid);
        try {
          const res = (await window.vbApi!.engineCall('audio.getPeaks', {
            sourceId: sid,
            startSample: 0,
            endSample: Math.round(asset.frameCount),
            numBins: 1600
          })) as { peaks?: [number, number][] } | null;

          if (!cancelled && Array.isArray(res?.peaks)) {
            setPeaksBySource((prev) => {
              if (prev[sid]) return prev;
              const next = { ...prev, [sid]: res.peaks! };
              peaksRef.current = next;
              return next;
            });
          }
        } catch {
          // Source may not be loaded in engine yet
        } finally {
          inFlightPeaksRef.current.delete(sid);
        }
      }
    };

    void loadMissing();
    return () => {
      cancelled = true;
    };
  }, [project.assets]);

  const snapSample = useCallback(
    (rawSample: number): number => {
      if (!snapEnabled) return Math.max(0, Math.round(rawSample));
      const bpm = Number.isFinite(project.tempoBpm) ? Math.max(30, project.tempoBpm) : 120;
      const beatSamples = (60 / bpm) * sampleRate;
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

  useEffect(() => {
    if (!selectedClipInfo) return;
    if (fadeFocus !== 'in') {
      const ms = Math.round(((selectedClipInfo.clip.fadeInSamples || 0) / sampleRate) * 1000);
      setFadeInDraft(String(Math.max(0, ms)));
    }
    if (fadeFocus !== 'out') {
      const ms = Math.round(((selectedClipInfo.clip.fadeOutSamples || 0) / sampleRate) * 1000);
      setFadeOutDraft(String(Math.max(0, ms)));
    }
  }, [
    selectedClipInfo?.clip.id,
    selectedClipInfo?.clip.fadeInSamples,
    selectedClipInfo?.clip.fadeOutSamples,
    sampleRate,
    fadeFocus
  ]);

  // Compute virtual timeline span so songs of arbitrary length are reachable at any zoom level
  let maxClipEndSamples = 0;
  for (const t of project.tracks) {
    for (const c of t.clips) {
      const end = (c.timelineStartSamples || 0) + (c.durationSamples || 0);
      if (Number.isFinite(end) && end > maxClipEndSamples) maxClipEndSamples = end;
    }
  }
  const playheadSamples = Number.isFinite(telemetry.playheadSamples) ? Math.max(0, telemetry.playheadSamples) : 0;
  const loopEndSamples = Number.isFinite(project.loopEndSamples) ? Math.max(0, project.loopEndSamples) : 0;
  const totalSec = Math.max(
    maxClipEndSamples / sampleRate + 16,
    playheadSamples / sampleRate + 8,
    loopEndSamples / sampleRate + 8,
    60
  );
  const virtualWidth = Math.max(viewportWidth, Math.ceil(totalSec * pxPerSec));
  const canvasHeight = Math.max(180, RULER_H + project.tracks.length * trackHeight);

  // Clamp scrollLeft when zooming out shrinks virtualWidth
  useEffect(() => {
    const maxScroll = Math.max(0, virtualWidth - viewportWidth);
    if (scrollLeft > maxScroll) {
      setScrollLeft(maxScroll);
      if (scrollWrapRef.current) scrollWrapRef.current.scrollLeft = maxScroll;
    }
  }, [virtualWidth, viewportWidth, scrollLeft]);

  // Render virtualized viewport-sized Canvas2D timeline (never exceeds Chromium max bitmap width)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const width = viewportWidth;
    const height = canvasHeight;
    const bw = Math.max(1, Math.floor(width * dpr));
    const bh = Math.max(1, Math.floor(height * dpr));
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);

    const css = getComputedStyle(document.documentElement);
    const bg = css.getPropertyValue('--vb-timeline-bg').trim() || 'rgba(255,255,255,0.45)';
    const gridColor = css.getPropertyValue('--vb-timeline-grid').trim() || 'rgba(128,108,184,0.18)';
    const textPrimary = css.getPropertyValue('--vb-text-primary').trim() || '#30234E';
    const textMuted = css.getPropertyValue('--vb-text-muted').trim() || '#5A4982';
    const accent = css.getPropertyValue('--vb-accent-primary').trim() || '#7B3AC8';
    const playheadCol = css.getPropertyValue('--vb-playhead').trim() || '#C92466';

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // Beat grid & bar ruler (only iterate visible beat range)
    const bpm = Number.isFinite(project.tempoBpm) ? Math.max(30, project.tempoBpm) : 120;
    const beatsPerBar = Math.max(1, Math.round(project.timeSignatureNumerator || 4));
    const secPerBeat = 60 / bpm;
    const pxPerBeat = Math.max(4, secPerBeat * pxPerSec);
    const firstBeat = Math.max(0, Math.floor(scrollLeft / pxPerBeat) - 1);
    const lastBeat = Math.ceil((scrollLeft + width) / pxPerBeat) + 1;

    ctx.font = '10.5px Segoe UI, sans-serif';
    for (let b = firstBeat; b <= lastBeat; b++) {
      const x = Math.round(b * pxPerBeat - scrollLeft) + 0.5;
      if (x < -40 || x > width + 40) continue;
      const isBar = b % beatsPerBar === 0;
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = isBar ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(x, RULER_H);
      ctx.lineTo(x, height);
      ctx.stroke();

      if (isBar) {
        const barNum = Math.floor(b / beatsPerBar) + 1;
        ctx.fillStyle = textMuted;
        ctx.fillText(`${barNum}`, x + 4, 17);
      }
    }

    // Loop region highlight (themed with --vb-accent-primary + globalAlpha)
    if (project.loopEnabled && project.loopEndSamples > project.loopStartSamples) {
      const lx0 = (project.loopStartSamples / sampleRate) * pxPerSec - scrollLeft;
      const lx1 = (project.loopEndSamples / sampleRate) * pxPerSec - scrollLeft;
      if (lx1 >= 0 && lx0 <= width) {
        const drawX0 = Math.max(0, lx0);
        const drawW = Math.min(width, lx1) - drawX0;
        ctx.save();
        ctx.fillStyle = accent;
        ctx.globalAlpha = 0.16;
        ctx.fillRect(drawX0, 0, drawW, RULER_H);
        ctx.globalAlpha = 0.78;
        ctx.fillRect(drawX0, RULER_H - 3, drawW, 3);
        ctx.restore();
      }
    }

    // Tracks & Clips
    project.tracks.forEach((track, tIdx) => {
      const y = RULER_H + tIdx * trackHeight;
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();

      for (const clip of track.clips) {
        const cx = (clip.timelineStartSamples / sampleRate) * pxPerSec - scrollLeft;
        const cw = Math.max(4, (clip.durationSamples / sampleRate) * pxPerSec);
        if (cx + cw < -4 || cx > width + 4) continue;

        const cy = y + 5;
        const ch = trackHeight - 10;
        const isSel = clip.id === projSnap.selectedClipId;
        const baseColor = clip.color || track.color || accent;
        const gainDb = Number.isFinite(clip.gainDb) ? clip.gainDb : 0;

        ctx.save();
        drawRoundedRectPath(ctx, cx, cy, cw, ch, 9);
        ctx.clip();

        // Translucent clip fill via globalAlpha (safe for any CSS color format)
        ctx.fillStyle = clip.muted ? textMuted : baseColor;
        ctx.globalAlpha = clip.muted ? 0.14 : 0.27;
        ctx.fillRect(Math.max(0, cx), cy, Math.min(width, cx + cw) - Math.max(0, cx), ch);

        // Min/max aggregated real cached waveform rendering (zero gaps & zero aliased peaks)
        const peaks = peaksBySource[clip.sourceId];
        const asset = project.assets[clip.sourceId];
        if (peaks && peaks.length > 0 && asset && asset.frameCount > 0) {
          const midY = cy + ch / 2 + 6;
          const ampScale = (ch - 22) * 0.48 * Math.min(2, Math.pow(10, gainDb / 20));
          ctx.strokeStyle = clip.muted ? textMuted : baseColor;
          ctx.globalAlpha = clip.muted ? 0.45 : 0.95;
          ctx.lineWidth = 1;
          ctx.beginPath();

          const visStartPx = Math.max(0, Math.floor(-cx));
          const visEndPx = Math.min(Math.ceil(cw), Math.ceil(width - cx));
          const srcPerPx = clip.durationSamples / cw;
          const binsPerSample = peaks.length / asset.frameCount;

          for (let px = visStartPx; px < visEndPx; px += 1) {
            const s0 = clip.sourceOffsetSamples + px * srcPerPx;
            const s1 = s0 + srcPerPx;
            const b0 = Math.max(0, Math.min(peaks.length - 1, Math.floor(s0 * binsPerSample)));
            const b1 = Math.max(b0, Math.min(peaks.length - 1, Math.floor(s1 * binsPerSample)));
            let minV = 0;
            let maxV = 0;
            for (let b = b0; b <= b1; b++) {
              const pair = peaks[b];
              if (pair[0] < minV) minV = pair[0];
              if (pair[1] > maxV) maxV = pair[1];
            }
            const xPos = cx + px + 0.5;
            const yTop = midY - Math.max(-1.2, Math.min(1.2, maxV)) * ampScale;
            const yBot = midY - Math.max(-1.2, Math.min(1.2, minV)) * ampScale;
            ctx.moveTo(xPos, yTop);
            ctx.lineTo(xPos, Math.abs(yBot - yTop) < 1 ? yTop + 1 : yBot);
          }
          ctx.stroke();
        }

        // Fade overlays
        ctx.globalAlpha = 1;
        if (clip.fadeInSamples > 0) {
          const fw = Math.min(cw, (clip.fadeInSamples / sampleRate) * pxPerSec);
          ctx.fillStyle = 'rgba(0,0,0,0.22)';
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + fw, cy);
          ctx.lineTo(cx, cy + ch);
          ctx.closePath();
          ctx.fill();
        }
        if (clip.fadeOutSamples > 0) {
          const fw = Math.min(cw, (clip.fadeOutSamples / sampleRate) * pxPerSec);
          ctx.fillStyle = 'rgba(0,0,0,0.22)';
          ctx.beginPath();
          ctx.moveTo(cx + cw, cy);
          ctx.lineTo(cx + cw - fw, cy);
          ctx.lineTo(cx + cw, cy + ch);
          ctx.closePath();
          ctx.fill();
        }

        // Clip title bar
        ctx.fillStyle = clip.muted ? textMuted : baseColor;
        ctx.globalAlpha = clip.muted ? 0.55 : 0.85;
        ctx.fillRect(Math.max(0, cx), cy, Math.min(width, cx + cw) - Math.max(0, cx), 16);
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '600 10.5px Segoe UI, sans-serif';
        const label = clip.muted ? `[MUTED] ${clip.name}` : clip.name;
        ctx.fillText(label, Math.max(4, cx + 6), cy + 12);
        ctx.restore();

        // Selection border (uses --vb-text-primary so visible on BOTH light and dark themes)
        ctx.strokeStyle = isSel ? textPrimary : baseColor;
        ctx.lineWidth = isSel ? 2 : 1;
        drawRoundedRectPath(ctx, cx, cy, cw, ch, 9);
        ctx.stroke();
      }
    });

    // Playhead
    const playX = (playheadSamples / sampleRate) * pxPerSec - scrollLeft;
    if (playX >= -8 && playX <= width + 8) {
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
    }

    ctx.restore();
  }, [
    project,
    projSnap.selectedClipId,
    playheadSamples,
    pxPerSec,
    trackHeight,
    peaksBySource,
    sampleRate,
    viewportWidth,
    canvasHeight,
    scrollLeft,
    themeRev
  ]);

  const hitTestClip = (track: ProjectTrack, worldX: number): { clip: AudioClip; mode: 'left' | 'right' | 'body' } | null => {
    // Reverse iteration selects the TOP (last-drawn) overlapping clip
    for (let i = track.clips.length - 1; i >= 0; i--) {
      const c = track.clips[i];
      const cx0 = (c.timelineStartSamples / sampleRate) * pxPerSec;
      const cw = Math.max(4, (c.durationSamples / sampleRate) * pxPerSec);
      const cx1 = cx0 + cw;
      if (worldX >= cx0 - 2 && worldX <= cx1 + 2) {
        if (cw < 16) {
          return { clip: c, mode: 'body' };
        }
        const edgeZone = Math.min(8, cw / 4);
        if (worldX - cx0 <= edgeZone) return { clip: c, mode: 'left' };
        if (cx1 - worldX <= edgeZone) return { clip: c, mode: 'right' };
        return { clip: c, mode: 'body' };
      }
    }
    return null;
  };

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (tool === 'split') {
      if (hoverCursor !== 'crosshair') setHoverCursor('crosshair');
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const worldX = e.clientX - rect.left + scrollLeft;
    const y = e.clientY - rect.top;
    if (y <= RULER_H) {
      if (hoverCursor !== 'col-resize') setHoverCursor('col-resize');
      return;
    }
    const trackIdx = Math.floor((y - RULER_H) / trackHeight);
    const track = project.tracks[trackIdx];
    const hit = track ? hitTestClip(track, worldX) : null;
    const nextCursor = !hit ? 'default' : hit.mode === 'body' ? 'grab' : 'ew-resize';
    if (hoverCursor !== nextCursor) setHoverCursor(nextCursor);
  };

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    dragCleanupRef.current?.();
    dragCleanupRef.current = null;

    const rect = canvas.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const worldX = localX + scrollLeft;
    const y = e.clientY - rect.top;

    // Click & drag in ruler seeks / scrubs playhead
    if (y <= RULER_H) {
      const seekAtClientX = (clientX: number) => {
        const curScroll = scrollWrapRef.current?.scrollLeft ?? scrollLeft;
        const wx = clientX - rect.left + curScroll;
        const targetSample = Math.max(0, Math.round((wx / pxPerSec) * sampleRate));
        void window.vbApi
          ?.engineCall('transport.seek', { samplePos: targetSample })
          .catch((err) => {
            setStatus({ text: err instanceof Error ? err.message : 'Seek failed.', tone: 'error' });
          });
      };
      seekAtClientX(e.clientX);
      const onScrub = (ev: MouseEvent) => seekAtClientX(ev.clientX);
      const cleanup = () => {
        window.removeEventListener('mousemove', onScrub);
        window.removeEventListener('mouseup', cleanup);
        window.removeEventListener('blur', cleanup);
        if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
      };
      dragCleanupRef.current = cleanup;
      window.addEventListener('mousemove', onScrub);
      window.addEventListener('mouseup', cleanup);
      window.addEventListener('blur', cleanup);
      return;
    }

    const trackIdx = Math.floor((y - RULER_H) / trackHeight);
    const track = project.tracks[trackIdx];
    if (!track) return;
    projectStore.selectTrack(track.id);

    const hit = hitTestClip(track, worldX);
    if (!hit) {
      projectStore.selectClip(null);
      return;
    }
    const { clip: hitClip, mode } = hit;
    projectStore.selectClip(hitClip.id);

    if (tool === 'split') {
      const clickSample = (worldX / pxPerSec) * sampleRate;
      const didSplit = projectStore.splitClipAtSample(track.id, hitClip.id, snapSample(clickSample));
      if (!didSplit) {
        setStatus({ text: 'Click inside the clip (away from the very edges) to split.', tone: 'info' });
      } else {
        setStatus(null);
      }
      return;
    }

    const startX = e.clientX;
    const origStart = hitClip.timelineStartSamples;
    const origDur = hitClip.durationSamples;
    const origOff = hitClip.sourceOffsetSamples;
    const origFadeIn = hitClip.fadeInSamples;
    const origFadeOut = hitClip.fadeOutSamples;
    let currentTrackId = track.id;
    let checkpointSaved = false;

    const onMove = (ev: MouseEvent) => {
      const dxPx = ev.clientX - startX;
      const freshProj = projectStore.getSnapshot().project;
      const curY = ev.clientY - rect.top;
      const targetIdx = Math.max(0, Math.min(freshProj.tracks.length - 1, Math.floor((curY - RULER_H) / trackHeight)));
      const hoverTrack = mode === 'body' ? freshProj.tracks[targetIdx] : undefined;
      const trackChanged = Boolean(hoverTrack && hoverTrack.id !== currentTrackId);

      if (dxPx === 0 && !trackChanged) return;
      if (!checkpointSaved) {
        projectStore.pushUndoCheckpoint();
        checkpointSaved = true;
      }

      const dxSamples = (dxPx / pxPerSec) * sampleRate;
      if (mode === 'left') {
        const minDur = Math.min(512, Math.max(1, origDur));
        const rawTargetStart = snapEnabled ? snapSample(origStart + dxSamples) : Math.round(origStart + dxSamples);
        const wantedDelta = rawTargetStart - origStart;
        // CRITICAL: bound left-edge trim by BOTH -origOff AND -origStart so right edge never jumps!
        const minDelta = Math.max(-origOff, -origStart);
        const maxDelta = Math.max(0, origDur - minDur);
        const clamped = Math.max(minDelta, Math.min(maxDelta, wantedDelta));
        const nextDur = Math.max(minDur, origDur - clamped);
        projectStore.updateClip(
          currentTrackId,
          hitClip.id,
          {
            timelineStartSamples: origStart + clamped,
            sourceOffsetSamples: origOff + clamped,
            durationSamples: nextDur,
            fadeInSamples: Math.min(origFadeIn, nextDur),
            fadeOutSamples: Math.min(origFadeOut, nextDur)
          },
          false
        );
      } else if (mode === 'right') {
        const asset = freshProj.assets[hitClip.sourceId];
        const maxDur = asset ? Math.max(1, asset.frameCount - origOff) : Math.max(1, origDur + Math.abs(dxSamples));
        const minDur = Math.min(512, maxDur);
        const rawEnd = snapEnabled
          ? snapSample(origStart + origDur + dxSamples)
          : Math.round(origStart + origDur + dxSamples);
        const nextDur = Math.max(minDur, Math.min(maxDur, rawEnd - origStart));
        projectStore.updateClip(
          currentTrackId,
          hitClip.id,
          {
            durationSamples: nextDur,
            fadeInSamples: Math.min(origFadeIn, nextDur),
            fadeOutSamples: Math.min(origFadeOut, nextDur)
          },
          false
        );
      } else {
        const targetStart = snapSample(origStart + dxSamples);
        if (trackChanged && hoverTrack) {
          projectStore.moveClip(currentTrackId, hoverTrack.id, hitClip.id, targetStart, false);
          currentTrackId = hoverTrack.id;
          projectStore.selectTrack(hoverTrack.id);
        } else {
          projectStore.updateClip(currentTrackId, hitClip.id, { timelineStartSamples: targetStart }, false);
        }
      }
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', cleanup);
      window.removeEventListener('blur', cleanup);
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', cleanup);
    window.addEventListener('blur', cleanup);
  };

  const ensureTargetTrackId = (preferredId?: number): number => {
    const fresh = projectStore.getSnapshot();
    const existing =
      (preferredId != null ? fresh.project.tracks.find((t) => t.id === preferredId)?.id : undefined) ??
      (activeTrackId != null ? fresh.project.tracks.find((t) => t.id === activeTrackId)?.id : undefined) ??
      fresh.project.tracks[0]?.id;
    if (existing != null) return existing;
    return projectStore.addTrack('Audio 1', 'instrumental');
  };

  const handleImportWav = async (targetTrackId?: number) => {
    if (!window.vbApi) return;
    setStatus(null);
    try {
      const snapBefore = projectStore.getSnapshot();
      const srBefore = Math.max(1, snapBefore.project.sampleRate || 48000);
      const res = await window.vbApi.importWavDialog(snapBefore.projectDir, srBefore);
      if (!res) return;
      const tid = ensureTargetTrackId(targetTrackId);
      const freshSr = Math.max(1, projectStore.getSnapshot().project.sampleRate || 48000);
      const pos = Math.max(0, Math.round(telemetryStore.get().playheadSamples || 0));
      projectStore.addAssetAndClip(
        tid,
        {
          sourceId: res.sourceId,
          name: res.name,
          relativePath: res.relativePath,
          absolutePath: res.filePath,
          sampleRate: freshSr,
          originalSampleRate: res.originalSampleRate,
          frameCount: res.frameCount,
          isOriginalRecording: false,
          createdAt: new Date().toISOString()
        },
        pos
      );
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'WAV import failed.', tone: 'error' });
    }
  };

  const handleDropFile = async (e: React.DragEvent) => {
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length === 0) return; // Allow workspace widget dock drops to bubble cleanly!
    e.preventDefault();
    if (!window.vbApi) return;

    const wavs = files.filter((f) => f.name.toLowerCase().endsWith('.wav'));
    if (wavs.length === 0) {
      setStatus({ text: 'Only .wav files can be dropped directly onto the timeline.', tone: 'info' });
      return;
    }

    // Map drop position to target track and snapped sample position if dropped over the canvas
    let dropTrackId: number | undefined;
    let dropSample = 0;
    const canvas = canvasRef.current;
    if (canvas) {
      const rect = canvas.getBoundingClientRect();
      if (e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
        const curScroll = scrollWrapRef.current?.scrollLeft ?? scrollLeft;
        const wx = Math.max(0, e.clientX - rect.left + curScroll);
        dropSample = snapSample((wx / pxPerSec) * sampleRate);
        const tIdx = Math.floor((e.clientY - rect.top - RULER_H) / trackHeight);
        dropTrackId = projectStore.getSnapshot().project.tracks[tIdx]?.id;
      }
    }

    setStatus(null);
    const failed: string[] = [];
    let nextStart = dropSample;

    for (const wav of wavs) {
      const filePath =
        window.vbApi.getPathForFile?.(wav) || (wav as File & { path?: string }).path || '';
      if (!filePath) {
        failed.push(`${wav.name} (file path unavailable)`);
        continue;
      }
      try {
        const fresh = projectStore.getSnapshot();
        const freshSr = Math.max(1, fresh.project.sampleRate || 48000);
        const tid = ensureTargetTrackId(dropTrackId);
        const res = await window.vbApi.importWavPath(filePath, fresh.projectDir, freshSr);
        projectStore.addAssetAndClip(
          tid,
          {
            sourceId: res.sourceId,
            name: res.name,
            relativePath: res.relativePath,
            absolutePath: res.filePath,
            sampleRate: freshSr,
            originalSampleRate: res.originalSampleRate,
            frameCount: res.frameCount,
            isOriginalRecording: false,
            createdAt: new Date().toISOString()
          },
          nextStart
        );
        nextStart += Math.max(0, Math.round(res.frameCount));
      } catch (err) {
        failed.push(`${wav.name}: ${err instanceof Error ? err.message : 'import error'}`);
      }
    }

    if (failed.length > 0) {
      setStatus({ text: `Import failed: ${failed.join('; ')}`, tone: 'error' });
    }
  };

  const commitFade = (kind: 'in' | 'out', raw: string) => {
    if (!selectedClipInfo) return;
    const clip = selectedClipInfo.clip;
    const clipDurMs = (clip.durationSamples / sampleRate) * 1000;
    const maxMs = Math.max(0, Math.min(5000, Math.floor(clipDurMs)));
    const parsed = Number(raw);
    const safeMs = Number.isFinite(parsed) ? Math.max(0, Math.min(maxMs, Math.round(parsed))) : 0;
    const nextSamples = Math.max(0, Math.min(clip.durationSamples, Math.round((safeMs / 1000) * sampleRate)));
    if (kind === 'in') {
      setFadeInDraft(String(safeMs));
      projectStore.updateClip(selectedClipInfo.track.id, clip.id, { fadeInSamples: nextSamples }, true);
    } else {
      setFadeOutDraft(String(safeMs));
      projectStore.updateClip(selectedClipInfo.track.id, clip.id, { fadeOutSamples: nextSamples }, true);
    }
  };

  const handleWheelZoom = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.18 : 0.84;
    setPxPerSec((z) => Math.max(12, Math.min(400, z * factor)));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!selectedClipInfo) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      projectStore.deleteClip(selectedClipInfo.track.id, selectedClipInfo.clip.id);
    }
  };

  return (
    <div
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      style={{ display: 'flex', flexDirection: 'column', height: '100%', minWidth: 0, gap: 8, outline: 'none' }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => void handleDropFile(e)}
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
              onClick={() => {
                const ok = projectStore.splitClipAtSample(
                  selectedClipInfo!.track.id,
                  selectedClipInfo!.clip.id,
                  playheadSamples
                );
                if (!ok) {
                  setStatus({
                    text: 'Move the playhead inside the selected clip before splitting.',
                    tone: 'info'
                  });
                } else {
                  setStatus(null);
                }
              }}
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
              aria-label="Duplicate selected clip"
            >
              <Copy size={13} />
            </button>
            <button
              className="vb-btn"
              onClick={() =>
                projectStore.deleteClip(selectedClipInfo!.track.id, selectedClipInfo!.clip.id)
              }
              title="Delete clip (non-destructive; original file preserved)"
              aria-label="Delete selected clip"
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
          onClick={() =>
            projectStore.addTrack(`Vocal ${project.tracks.length + 1}`, 'lead_vocal', { armed: false })
          }
        >
          <Plus size={13} /> Track
        </button>

        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            className="vb-btn-icon"
            title="Zoom Out (Ctrl+Scroll)"
            aria-label="Zoom Out"
            onClick={() => setPxPerSec((z) => Math.max(12, z * 0.75))}
          >
            <ZoomOut size={14} />
          </button>
          <button
            className="vb-btn-icon"
            title="Zoom In (Ctrl+Scroll)"
            aria-label="Zoom In"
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
            gap: 10,
            flexWrap: 'wrap',
            padding: '5px 10px',
            borderRadius: 10,
            background: 'var(--vb-surface-muted)',
            fontSize: 11.5
          }}
        >
          <strong style={{ maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {selectedClipInfo.clip.name}
          </strong>
          <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            Gain:
            <input
              type="range"
              min={-24}
              max={12}
              step={0.5}
              value={Number.isFinite(selectedClipInfo.clip.gainDb) ? selectedClipInfo.clip.gainDb : 0}
              onPointerDown={() => projectStore.pushUndoCheckpoint()}
              onChange={(e) =>
                projectStore.updateClip(
                  selectedClipInfo!.track.id,
                  selectedClipInfo!.clip.id,
                  { gainDb: Number(e.target.value) },
                  false
                )
              }
            />
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>
              {(Number.isFinite(selectedClipInfo.clip.gainDb) ? selectedClipInfo.clip.gainDb : 0).toFixed(1)} dB
            </span>
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            Fade In (ms):
            <input
              type="number"
              className="vb-input"
              min={0}
              max={5000}
              step={10}
              value={fadeInDraft}
              onFocus={() => setFadeFocus('in')}
              onChange={(e) => setFadeInDraft(e.target.value)}
              onBlur={() => {
                setFadeFocus(null);
                commitFade('in', fadeInDraft);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  commitFade('in', fadeInDraft);
                  e.currentTarget.blur();
                }
              }}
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
              value={fadeOutDraft}
              onFocus={() => setFadeFocus('out')}
              onChange={(e) => setFadeOutDraft(e.target.value)}
              onBlur={() => {
                setFadeFocus(null);
                commitFade('out', fadeOutDraft);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  commitFade('out', fadeOutDraft);
                  e.currentTarget.blur();
                }
              }}
              style={{ width: 64 }}
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input
              type="checkbox"
              checked={Boolean(selectedClipInfo.clip.muted)}
              onChange={(e) =>
                projectStore.updateClip(
                  selectedClipInfo!.track.id,
                  selectedClipInfo!.clip.id,
                  { muted: e.target.checked },
                  true
                )
              }
            />
            Mute Clip
          </label>
        </div>
      )}

      {status && (
        <div
          style={{
            fontSize: 11,
            color: status.tone === 'error' ? 'var(--vb-danger)' : 'var(--vb-text-secondary)'
          }}
        >
          {status.text}
        </div>
      )}

      {/* Main Timeline Body: Track Headers + Virtualized Horizontal Scroll Canvas */}
      <div
        className="vb-scroll"
        style={{
          display: 'flex',
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          overflowX: 'hidden',
          borderRadius: 12,
          border: '1px solid var(--vb-border)'
        }}
      >
        <div
          style={{
            width: 170,
            flexShrink: 0,
            background: 'var(--vb-surface-muted)',
            borderRight: '1px solid var(--vb-border)'
          }}
        >
          <div
            style={{
              position: 'sticky',
              top: 0,
              zIndex: 2,
              height: RULER_H,
              padding: '4px 8px',
              fontSize: 11,
              fontWeight: 700,
              background: 'var(--vb-surface-elevated)',
              color: 'var(--vb-text-muted)',
              borderBottom: '1px solid var(--vb-border)'
            }}
          >
            Tracks ({project.tracks.length})
          </div>
          {project.tracks.map((t) => {
            const isSelected = activeTrackId === t.id;
            return (
              <div
                key={t.id}
                onClick={() => projectStore.selectTrack(t.id)}
                style={{
                  height: trackHeight,
                  padding: '6px 8px',
                  borderBottom: '1px solid var(--vb-timeline-grid)',
                  background: isSelected ? 'var(--vb-surface-elevated)' : 'transparent',
                  boxShadow: isSelected ? 'inset 3px 0 0 var(--vb-accent-primary)' : undefined,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  cursor: 'pointer'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: t.color, flexShrink: 0 }} />
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 700,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap'
                    }}
                    title={t.name}
                  >
                    {t.name}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    className="vb-btn"
                    title="Mute track"
                    style={{
                      padding: '2px 6px',
                      fontSize: 10.5,
                      background: t.mute ? 'var(--vb-warning)' : undefined,
                      color: t.mute ? '#090D16' : undefined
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
                    title="Solo track"
                    style={{
                      padding: '2px 6px',
                      fontSize: 10.5,
                      background: t.solo ? 'var(--vb-accent-primary)' : undefined,
                      color: t.solo ? 'var(--vb-on-accent-text)' : undefined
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
                    disabled={t.isReference || telemetry.isRecording}
                    title={
                      t.isReference
                        ? 'Reference tracks cannot be armed for recording'
                        : t.armed
                        ? 'Disarm track'
                        : 'Arm track exclusively for recording'
                    }
                    style={{
                      padding: '2px 6px',
                      fontSize: 10.5,
                      background: t.armed && !t.isReference ? 'var(--vb-record)' : undefined,
                      color: t.armed && !t.isReference ? '#FFFFFF' : undefined
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (t.isReference) return;
                      if (t.armed) {
                        projectStore.updateTrack(t.id, { armed: false }, false);
                      } else {
                        projectStore.setExclusiveArmedTrack(t.id);
                      }
                    }}
                  >
                    R
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div
          ref={scrollWrapRef}
          className="vb-scroll"
          onWheel={handleWheelZoom}
          onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)}
          style={{ flex: 1, minWidth: 0, overflowX: 'auto', overflowY: 'hidden' }}
        >
          <div style={{ width: virtualWidth, height: canvasHeight, position: 'relative' }}>
            <canvas
              ref={canvasRef}
              onMouseMove={handleCanvasMouseMove}
              onMouseLeave={() => setHoverCursor('default')}
              onMouseDown={handleCanvasMouseDown}
              style={{
                position: 'sticky',
                left: 0,
                display: 'block',
                width: viewportWidth,
                height: canvasHeight,
                cursor: tool === 'split' ? 'crosshair' : hoverCursor
              }}
            />
          </div>
        </div>
      </div>

      {complexity === 'advanced' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 11 }}>
          <span>Track Height:</span>
          <input
            type="range"
            min={52}
            max={130}
            value={trackHeight}
            onChange={(e) => setTrackHeight(Number(e.target.value))}
          />
          <span style={{ color: 'var(--vb-text-muted)' }}>
            Non-destructive editing active — original recordings in <code>audio/originals/</code> are immutable.
          </span>
        </div>
      )}
    </div>
  );
};
