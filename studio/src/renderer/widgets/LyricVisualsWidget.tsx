import React, { useEffect, useRef, useState } from 'react';
import { Camera, Film } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import type { EngineTelemetryPayload } from '../../shared/ipcTypes';
import { projectStore } from '../stores/projectStore';
import { telemetryStore } from '../stores/telemetryStore';
import { workspaceStore } from '../stores/workspaceStore';
import { formatLyricsAsLrc } from './LyricsWidget';

interface VisualFrame {
  time_sec: number;
  energy: number;
  brightness: number;
  lyric: string;
}

export const LyricVisualsWidget: React.FC<WidgetProps> = ({ linkedTrackId }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [wsSnap, setWsSnap] = useState(() => workspaceStore.getSnapshot());
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());
  const [frames, setFrames] = useState<VisualFrame[]>([]);
  const [fps, setFps] = useState(10);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; isError: boolean } | null>(null);
  const [canvasSize, setCanvasSize] = useState({ w: 480, h: 200 });
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);
  useEffect(() => workspaceStore.subscribe(setWsSnap), []);
  useEffect(() => telemetryStore.subscribe(setTelemetry), []);

  const track =
    (linkedTrackId != null ? projSnap.project.tracks.find((t) => t.id === linkedTrackId) : undefined) ??
    projSnap.project.tracks.find((t) => t.id === projSnap.selectedTrackId) ??
    projSnap.project.tracks[0];
  const clip =
    track?.clips.find((c) => c.id === projSnap.selectedClipId) ?? track?.clips[0] ?? null;
  const asset = clip ? projSnap.project.assets[clip.sourceId] : null;
  const clipKey = clip ? `${clip.id}_${clip.sourceId}` : '';

  // Clear stale frame timeline whenever selected clip changes
  useEffect(() => {
    setFrames([]);
  }, [clipKey]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setCanvasSize({
          w: Math.max(160, Math.round(entry.contentRect.width)),
          h: Math.max(120, Math.round(entry.contentRect.height))
        });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const generateTimeline = async () => {
    if (!window.vbApi || !asset?.absolutePath || busy) return;
    setBusy(true);
    setStatus(null);
    const lrcText = formatLyricsAsLrc(
      projSnap.project.lyrics.sections,
      projSnap.project.songTitle || projSnap.project.name
    );
    try {
      const res = (await window.vbApi.aiRequest('POST', '/visuals/timeline', {
        wav_path: asset.absolutePath,
        lyrics_text: lrcText,
        fps: 10
      })) as { duration_sec?: number; fps?: number; frames?: VisualFrame[] };
      const list = Array.isArray(res?.frames) ? res.frames : [];
      setFrames(list);
      setFps(Number.isFinite(res?.fps) && (res.fps ?? 0) > 0 ? res.fps! : 10);
      const dur = Number.isFinite(res?.duration_sec) ? res.duration_sec!.toFixed(1) : '0.0';
      setStatus({ text: `Synced ${list.length} audio-reactive frames (${dur}s).`, isError: false });
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'Visualizer analysis failed.', isError: true });
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const cvs = canvasRef.current;
    if (!cvs) return;
    const ctx = cvs.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(160, cvs.clientWidth || canvasSize.w);
    const h = Math.max(120, cvs.clientHeight || canvasSize.h);
    if (cvs.width !== Math.round(w * dpr) || cvs.height !== Math.round(h * dpr)) {
      cvs.width = Math.round(w * dpr);
      cvs.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const sr = Math.max(1, telemetry.sampleRate || projSnap.project.sampleRate || 48000);
    const clipOffsetSamples = clip ? clip.timelineStartSamples - clip.sourceOffsetSamples : 0;
    const relSec = Math.max(0, (telemetry.playheadSamples - clipOffsetSamples) / sr);
    const frameIdx =
      frames.length > 0 ? Math.min(frames.length - 1, Math.max(0, Math.floor(relSec * fps))) : -1;
    const curFrame = frameIdx >= 0 ? frames[frameIdx] : undefined;

    const liveLevel = Math.min(
      1,
      Math.max(
        Number.isFinite(telemetry.masterPeakL) ? telemetry.masterPeakL : 0,
        Number.isFinite(telemetry.masterPeakR) ? telemetry.masterPeakR : 0
      )
    );
    const frameEnergy = curFrame && Number.isFinite(curFrame.energy) ? curFrame.energy : 0;
    const energy = Math.min(1, Math.max(liveLevel, frameEnergy));
    const brightness = curFrame && Number.isFinite(curFrame.brightness) ? Math.max(0.2, Math.min(1, curFrame.brightness)) : 0.6;

    const css = getComputedStyle(document.documentElement);
    const accent1 = css.getPropertyValue('--vb-accent-primary').trim() || '#7B3AC8';
    const accent2 = css.getPropertyValue('--vb-accent-secondary').trim() || '#77D9E8';
    const textCol = css.getPropertyValue('--vb-text-primary').trim() || '#FFFFFF';
    const isDark = document.documentElement.dataset.themeMode !== 'light';

    const grad = ctx.createLinearGradient(0, 0, w, h);
    if (isDark) {
      grad.addColorStop(0, '#120C22');
      grad.addColorStop(1, '#24143B');
    } else {
      grad.addColorStop(0, '#EFE9FF');
      grad.addColorStop(1, '#DCE8FF');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Real-energy glow halo modulated by spectral brightness
    ctx.save();
    ctx.globalAlpha = Math.min(0.65, 0.14 + energy * 0.4 * brightness);
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, 22 + energy * Math.min(w, h) * 0.28, 0, Math.PI * 2);
    ctx.fillStyle = accent2;
    ctx.fill();
    ctx.restore();

    // Real-level reactive bars
    const bars = 24;
    const barSlot = (w - 24) / bars;
    for (let i = 0; i < bars; i++) {
      const distFromCenter = Math.abs(i - (bars - 1) / 2) / (bars / 2);
      const envelope = Math.max(0.2, 1 - distFromCenter * 0.65 * (1.2 - brightness * 0.5));
      const bh = Math.max(4, energy * (h * 0.42) * envelope);
      const bx = i * barSlot + 12;
      ctx.save();
      ctx.globalAlpha = 0.35 + energy * 0.65;
      ctx.fillStyle = i % 2 === 0 ? accent1 : accent2;
      ctx.fillRect(bx, h - bh - 12, Math.max(2, barSlot - 3), bh);
      ctx.restore();
    }

    // Center Lyric Line
    ctx.fillStyle = isDark ? '#FFFFFF' : textCol;
    ctx.font = '700 15px Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const text = curFrame?.lyric || projSnap.project.songTitle || 'Vocal Bitch Live Visualizer';
    ctx.fillText(text, w / 2, h / 2, w - 32);
  }, [frames, fps, telemetry, clip, projSnap.project.sampleRate, projSnap.project.songTitle, canvasSize, wsSnap.themeId]);

  const exportFramePng = async () => {
    const cvs = canvasRef.current;
    if (!cvs) return;
    try {
      const url = cvs.toDataURL('image/png');
      if (window.vbApi?.savePngDialog) {
        const saved = await window.vbApi.savePngDialog(`${projSnap.project.name || 'vocal_visual'}.png`, url);
        if (saved) setStatus({ text: `Saved PNG cover frame to ${saved}`, isError: false });
      } else {
        const a = document.createElement('a');
        a.href = url;
        a.download = `${projSnap.project.name || 'vocal_visual'}.png`;
        a.click();
      }
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'PNG export failed.', isError: true });
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', fontSize: 12 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button
          className="vb-btn vb-btn-primary"
          disabled={!asset?.absolutePath || busy}
          onClick={() => void generateTimeline()}
        >
          <Film size={13} /> {busy ? 'Syncing...' : 'Build Lyric Visualizer'}
        </button>
        <button className="vb-btn" onClick={() => void exportFramePng()}>
          <Camera size={13} /> Save Cover PNG
        </button>
      </div>
      {status && (
        <div style={{ fontSize: 11.5, color: status.isError ? 'var(--vb-danger)' : 'var(--vb-success)', wordBreak: 'break-word' }}>
          {status.text}
        </div>
      )}
      <canvas
        ref={canvasRef}
        style={{
          width: '100%',
          flex: 1,
          minHeight: 130,
          display: 'block',
          borderRadius: 12,
          border: '1px solid var(--vb-border)'
        }}
      />
    </div>
  );
};
