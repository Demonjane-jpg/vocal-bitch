import React, { useEffect, useState } from 'react';
import { CheckCircle2, Circle, Music2 } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';

const ROOT_NOTES = [
  { label: 'A3', midi: 57 },
  { label: 'B3', midi: 59 },
  { label: 'C4', midi: 60 },
  { label: 'D4', midi: 62 },
  { label: 'E4', midi: 64 },
  { label: 'F4', midi: 65 },
  { label: 'G4', midi: 67 }
];

const GUIDED_CHECKLIST = [
  '1. Configure Audio Setup & test latency (< 15 ms).',
  '2. Run a 30-second vocal warm-up scale below.',
  '3. Record 2–3 lead takes targeting -12 to -6 dBFS peaks.',
  '4. Open Takes & Comping + Pitch Editor to refine pitch & phrasing.',
  '5. Polish tone in Effects Rack, balance Master LUFS (-14), & Export.'
];

export const VocalPracticeWidget: React.FC<WidgetProps> = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [pattern, setPattern] = useState('five_tone');
  const [rootMidi, setRootMidi] = useState(60);
  const [tempoBpm, setTempoBpm] = useState(105);
  const [checked, setChecked] = useState<Record<number, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const generateWarmup = async () => {
    if (!window.vbApi) return;
    setBusy(true);
    setStatus(null);
    try {
      const target = await window.vbApi.prepareRecordingPath(projSnap.projectDir, 'warmup_guide');
      const res = (await window.vbApi.engineCall('vocal.generateWarmupWav', {
        rootMidi,
        pattern,
        tempoBpm,
        sampleRate: projSnap.project.sampleRate || 48000,
        outputPath: target.filePath
      })) as { outputPath: string; frameCount: number };

      await window.vbApi.engineCall('audio.loadSource', {
        sourceId: target.sourceId,
        filePath: res.outputPath
      });

      const trackId = projectStore.addTrack(`Warm-Up (${pattern})`, 'reference');
      projectStore.addAssetAndClip(
        trackId,
        {
          sourceId: target.sourceId,
          name: `Warm-Up ${pattern}`,
          relativePath: target.relativePath,
          absolutePath: res.outputPath,
          sampleRate: projSnap.project.sampleRate || 48000,
          originalSampleRate: projSnap.project.sampleRate || 48000,
          frameCount: res.frameCount,
          isOriginalRecording: false,
          createdAt: new Date().toISOString()
        },
        0
      );
      setStatus('Generated playable warm-up guide track — press Play and sing along!');
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Warm-up synthesis failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', fontSize: 12 }}>
      <div
        style={{
          padding: 8,
          borderRadius: 10,
          background: 'var(--vb-surface-muted)',
          border: '1px solid var(--vb-border)',
          display: 'flex',
          flexDirection: 'column',
          gap: 6
        }}
      >
        <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 5 }}>
          <Music2 size={14} style={{ color: 'var(--vb-accent-primary)' }} /> Vocal Warm-Up Scale Synthesizer
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 80px 80px', gap: 6 }}>
          <select className="vb-select" value={pattern} onChange={(e) => setPattern(e.target.value)}>
            <option value="five_tone">5-Tone Vocal Scale (1-2-3-4-5-4-3-2-1)</option>
            <option value="major_scale">Full Major Scale</option>
            <option value="minor_scale">Natural Minor Scale</option>
            <option value="octave_arpeggio">Octave Arpeggio (1-3-5-8)</option>
          </select>
          <select className="vb-select" value={rootMidi} onChange={(e) => setRootMidi(Number(e.target.value))}>
            {ROOT_NOTES.map((r) => (
              <option key={r.midi} value={r.midi}>
                {r.label}
              </option>
            ))}
          </select>
          <input
            type="number"
            className="vb-input"
            min={50}
            max={180}
            value={tempoBpm}
            onChange={(e) => setTempoBpm(Number(e.target.value))}
          />
        </div>
        <button className="vb-btn vb-btn-primary" disabled={busy} onClick={() => void generateWarmup()}>
          {busy ? 'Synthesizing...' : 'Generate Warm-Up Guide Track'}
        </button>
      </div>

      {status && <div style={{ fontSize: 11.5, color: 'var(--vb-success)' }}>{status}</div>}

      <div className="vb-scroll" style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ fontWeight: 700 }}>Guided Beginner Song Workflow</div>
        {GUIDED_CHECKLIST.map((step, idx) => {
          const done = Boolean(checked[idx]);
          return (
            <button
              key={idx}
              className="vb-btn"
              onClick={() => setChecked((prev) => ({ ...prev, [idx]: !prev[idx] }))}
              style={{
                justifyContent: 'flex-start',
                textAlign: 'left',
                opacity: done ? 0.72 : 1,
                textDecoration: done ? 'line-through' : 'none'
              }}
            >
              {done ? (
                <CheckCircle2 size={13} style={{ color: 'var(--vb-success)', flexShrink: 0 }} />
              ) : (
                <Circle size={13} style={{ flexShrink: 0 }} />
              )}
              <span>{step}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
