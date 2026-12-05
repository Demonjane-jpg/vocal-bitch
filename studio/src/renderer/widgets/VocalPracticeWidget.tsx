import React, { useEffect, useState } from 'react';
import { CheckCircle2, Circle, Music2 } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';

interface StatusMsg {
  text: string;
  tone: 'success' | 'error';
}

const CHECKLIST_STORAGE_KEY = 'vb_practice_checklist_v1';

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
  '2. Run a quick vocal warm-up scale below (enable Loop to repeat).',
  '3. Record 2–3 lead takes targeting -12 to -6 dBFS peaks.',
  '4. Open Takes & Comping + Pitch Editor to refine pitch & phrasing.',
  '5. Polish tone in Effects Rack, balance Master LUFS (-14), & Export.'
];

function parseClampedBpm(raw: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 105;
  return Math.max(50, Math.min(180, Math.round(n)));
}

function loadSavedChecklist(): Record<number, boolean> {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(CHECKLIST_STORAGE_KEY) : null;
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<number, boolean>) : {};
  } catch {
    return {};
  }
}

export const VocalPracticeWidget: React.FC<WidgetProps> = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [pattern, setPattern] = useState('five_tone');
  const [rootMidi, setRootMidi] = useState(60);
  const [tempoDraft, setTempoDraft] = useState('105');
  const [checked, setChecked] = useState<Record<number, boolean>>(() => loadSavedChecklist());
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<StatusMsg | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const toggleStep = (idx: number) => {
    setChecked((prev) => {
      const next = { ...prev, [idx]: !prev[idx] };
      try {
        localStorage.setItem(CHECKLIST_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota/privacy errors
      }
      return next;
    });
  };

  const generateWarmup = async () => {
    if (!window.vbApi || busy) return;
    const safeBpm = parseClampedBpm(tempoDraft);
    setTempoDraft(String(safeBpm));
    setBusy(true);
    setStatus(null);
    try {
      const snap = projectStore.getSnapshot();
      const targetSr = Math.max(1, snap.project.sampleRate || 48000);
      const target = window.vbApi.prepareDerivedAudioPath
        ? await window.vbApi.prepareDerivedAudioPath(snap.projectDir, 'renders', 'warmup_guide', 'wav')
        : await window.vbApi.prepareRecordingPath(snap.projectDir, 'warmup_guide');

      const res = (await window.vbApi.engineCall('vocal.generateWarmupWav', {
        rootMidi,
        pattern,
        tempoBpm: safeBpm,
        sampleRate: targetSr,
        outputPath: target.filePath
      })) as { outputPath?: string; frameCount?: number };

      const outPath = res?.outputPath || target.filePath;
      const loaded = (await window.vbApi.engineCall('audio.loadSource', {
        sourceId: target.sourceId,
        filePath: outPath
      })) as { frameCount?: number; originalSampleRate?: number } | null;

      const freshSr = Math.max(1, projectStore.getSnapshot().project.sampleRate || 48000);
      const frameCount =
        typeof loaded?.frameCount === 'number' && loaded.frameCount > 0
          ? Math.round(loaded.frameCount)
          : Math.max(1, Math.round(res?.frameCount ?? freshSr));
      const origSr =
        typeof loaded?.originalSampleRate === 'number' && loaded.originalSampleRate > 0
          ? loaded.originalSampleRate
          : targetSr;

      // Use 'instrumental' (NOT 'reference') so the warm-up scale plays audibly during normal playback!
      projectStore.addTrackWithAssetAndClip(
        `Warm-Up (${pattern})`,
        'instrumental',
        {
          sourceId: target.sourceId,
          name: `Warm-Up ${pattern}`,
          relativePath: target.relativePath,
          absolutePath: outPath,
          sampleRate: freshSr,
          originalSampleRate: origSr,
          frameCount,
          isOriginalRecording: false,
          createdAt: new Date().toISOString()
        },
        0,
        `Warm-Up ${pattern}`,
        { armed: false }
      );
      setStatus({
        text: `Generated playable warm-up guide track (${(frameCount / freshSr).toFixed(1)}s @ ${safeBpm} BPM) — press Play and sing along!`,
        tone: 'success'
      });
    } catch (e) {
      setStatus({
        text: e instanceof Error ? e.message : 'Warm-up synthesis failed.',
        tone: 'error'
      });
    } finally {
      setBusy(false);
    }
  };

  void projSnap;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', minWidth: 0, fontSize: 12 }}>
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
          <Music2 size={14} style={{ color: 'var(--vb-accent-primary)', flexShrink: 0 }} /> Vocal Warm-Up Scale Synthesizer
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <select
            className="vb-select"
            aria-label="Scale pattern"
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            style={{ flex: 1, minWidth: 150 }}
          >
            <option value="five_tone">5-Tone Vocal Scale (1-2-3-4-5-4-3-2-1)</option>
            <option value="major_scale">Full Major Scale</option>
            <option value="minor_scale">Natural Minor Scale</option>
            <option value="octave_arpeggio">Octave Arpeggio (1-3-5-8)</option>
          </select>
          <select
            className="vb-select"
            aria-label="Root note"
            value={rootMidi}
            onChange={(e) => setRootMidi(Number(e.target.value))}
            style={{ width: 72 }}
          >
            {ROOT_NOTES.map((r) => (
              <option key={r.midi} value={r.midi}>
                {r.label}
              </option>
            ))}
          </select>
          <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
            <span>BPM</span>
            <input
              type="number"
              className="vb-input"
              aria-label="Warm-up tempo in BPM"
              title="Tempo in BPM (50–180)"
              min={50}
              max={180}
              value={tempoDraft}
              onChange={(e) => setTempoDraft(e.target.value)}
              onBlur={() => setTempoDraft(String(parseClampedBpm(tempoDraft)))}
              style={{ width: 64 }}
            />
          </label>
        </div>
        <button className="vb-btn vb-btn-primary" disabled={busy} onClick={() => void generateWarmup()}>
          {busy ? 'Synthesizing...' : 'Generate Warm-Up Guide Track'}
        </button>
      </div>

      {status && (
        <div
          style={{
            fontSize: 11.5,
            color: status.tone === 'error' ? 'var(--vb-danger)' : 'var(--vb-success)'
          }}
        >
          {status.text}
        </div>
      )}

      <div className="vb-scroll" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ fontWeight: 700 }}>Guided Beginner Song Workflow</div>
        {GUIDED_CHECKLIST.map((step, idx) => {
          const done = Boolean(checked[idx]);
          return (
            <button
              key={idx}
              className="vb-btn"
              onClick={() => toggleStep(idx)}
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
