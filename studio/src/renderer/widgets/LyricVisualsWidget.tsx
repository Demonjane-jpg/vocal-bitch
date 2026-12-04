import React, { useEffect, useRef, useState } from 'react';
import { Camera, Film } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import type { EngineTelemetryPayload } from '../../shared/ipcTypes';
import { projectStore } from '../stores/projectStore';
import { telemetryStore } from '../stores/telemetryStore';

interface VisualFrame {
  time_sec: number;
  energy: number;
  brightness: number;
  lyric: string;
}

export const LyricVisualsWidget: React.FC<WidgetProps> = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());
  const [frames, setFrames] = useState<VisualFrame[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);
  useEffect(() => telemetryStore.subscribe(setTelemetry), []);

  const track =
    projSnap.project.tracks.find((t) => t.id === projSnap.selectedTrackId) ??
    projSnap.project.tracks[0];
  const clip =
    track?.clips.find((c) => c.id === projSnap.selectedClipId) ?? track?.clips[0] ?? null;
  const asset = clip ? projSnap.project.assets[clip.sourceId] : null;

  const generateTimeline = async () => {
    if (!window.vbApi || !asset?.absolutePath) return;
    setStatus(null);
    const allLyrics = projSnap.project.lyrics.sections
      .flatMap((s) => s.lines.map((l) => l.text))
      .filter((t) => t.trim().length > 0)
      .join('\n');
    try {
      const res = (await window.vbApi.aiRequest('POST', '/visuals/timeline', {
        wav_path: asset.absolutePath,
        lyrics_text: allLyrics
      })) as { duration_sec: number; frames: VisualFrame[] };
      setFrames(res.frames || []);
      setStatus(`Synced ${res.frames.length} audio-reactive frames (${res.duration_sec.toFixed(1)}s).`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Visualizer analysis failed.');
    }
  };

  useEffect(() => {
    const cvs = canvasRef.current;
    if (!cvs) return;
    const ctx = cvs.getContext('2d');
    if (!ctx) return;

    const w = cvs.width;
    const h = cvs.height;
    const playSec = telemetry.playheadSamples / Math.max(1, telemetry.sampleRate || 48000);
    const frameIdx = Math.min(Math.max(0, Math.floor(playSec * 10)), Math.max(0, frames.length - 1));
    const curFrame = frames[frameIdx];

    const liveLevel = Math.min(1, Math.max(telemetry.masterPeakL, telemetry.masterPeakR));
    const energy = Math.max(liveLevel, curFrame?.energy ?? 0.2);

    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#1B1130');
    grad.addColorStop(1, '#311A4C');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Glow halo driven by real RMS/peak energy
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, 24 + energy * 42, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(241, 140, 203, ${0.18 + energy * 0.35})`;
    ctx.fill();

    // Spectrum bars
    const bars = 24;
    for (let i = 0; i < bars; i++) {
      const wave = 0.4 + 0.6 * Math.abs(Math.sin(i * 0.45 + playSec * 4));
      const bh = Math.max(6, energy * (h * 0.45) * wave);
      const bx = (i / bars) * (w - 24) + 12;
      ctx.fillStyle = i % 2 === 0 ? '#A66BE8' : '#77D9E8';
      ctx.fillRect(bx, h - bh - 12, (w - 24) / bars - 3, bh);
    }

    // Center Lyric Line
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 15px sans-serif';
    ctx.textAlign = 'center';
    const text = curFrame?.lyric || projSnap.project.songTitle || 'Vocal Bitch Live Visualizer';
    ctx.fillText(text, w / 2, h / 2 + 5, w - 32);
  }, [frames, telemetry, projSnap.project.songTitle]);

  const exportFramePng = () => {
    const cvs = canvasRef.current;
    if (!cvs) return;
    const url = cvs.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `${projSnap.project.name || 'vocal_visual'}.png`;
    a.click();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', fontSize: 12 }}>
      <div style={{ display: 'flex', gap: 6 }}>
        <button className="vb-btn vb-btn-primary" disabled={!asset?.absolutePath} onClick={() => void generateTimeline()}>
          <Film size={13} /> Build Lyric Visualizer
        </button>
        <button className="vb-btn" onClick={exportFramePng}>
          <Camera size={13} /> Save Cover PNG
        </button>
      </div>
      {status && <div style={{ fontSize: 11.5, color: 'var(--vb-text-secondary)' }}>{status}</div>}
      <canvas
        ref={canvasRef}
        width={480}
        height={200}
        style={{ width: '100%', flex: 1, minHeight: 140, borderRadius: 12, border: '1px solid var(--vb-border)' }}
      />
    </div>
  );
};
