import React, { useEffect, useRef, useState } from 'react';
import { Music, Wand2 } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';

interface DetectedNote {
  id: number;
  startSample: number;
  endSample: number;
  meanMidiNote: number;
  pitchDriftCents: number;
  vibratoRateHz: number;
  vibratoDepthCents: number;
  confidence: number;
}

interface PitchCurvePoint {
  samplePos: number;
  freqHz: number;
  midiNote: number;
  confidence: number;
  voiced: boolean;
}

interface NoteOverride {
  noteId: number;
  pitchShiftSemitones: number;
  fineCents: number;
  vibratoDepthScale: number;
  formantShiftSemitones: number;
  bypass: boolean;
}

const KEY_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const SCALES = [
  { label: 'Chromatic', mask: 0x0fff },
  { label: 'Major', mask: 0x0ab5 },
  { label: 'Natural Minor', mask: 0x05ad },
  { label: 'Harmonic Minor', mask: 0x09ad },
  { label: 'Pentatonic Major', mask: 0x0295 },
  { label: 'Pentatonic Minor', mask: 0x04a9 }
];

export function midiToNoteName(midi: number): string {
  const rounded = Math.round(midi);
  const name = KEY_NAMES[((rounded % 12) + 12) % 12];
  const oct = Math.floor(rounded / 12) - 1;
  return `${name}${oct}`;
}

export const PitchEditorWidget: React.FC<WidgetProps> = ({ complexity }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [notes, setNotes] = useState<DetectedNote[]>([]);
  const [curve, setCurve] = useState<PitchCurvePoint[]>([]);
  const [selectedNoteId, setSelectedNoteId] = useState<number | null>(null);
  const [overrides, setOverrides] = useState<Record<number, NoteOverride>>({});
  const [keyRoot, setKeyRoot] = useState(0);
  const [scaleMask, setScaleMask] = useState(0x05ad);
  const [strength, setStrength] = useState(0.85);
  const [retuneSpeedMs, setRetuneSpeedMs] = useState(25);
  const [humanize, setHumanize] = useState(0.25);
  const [vibratoScale, setVibratoScale] = useState(1.0);
  const [formantShift, setFormantShift] = useState(0);
  const [preserveFormants, setPreserveFormants] = useState(true);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const track =
    projSnap.project.tracks.find((t) => t.id === projSnap.selectedTrackId) ??
    projSnap.project.tracks[0];
  const clip =
    track?.clips.find((c) => c.id === projSnap.selectedClipId) ?? track?.clips[0] ?? null;
  const asset = clip ? projSnap.project.assets[clip.sourceId] : null;
  const sr = projSnap.project.sampleRate || 48000;

  const analyzeClip = async () => {
    if (!window.vbApi || !clip) return;
    setBusy(true);
    setStatus(null);
    try {
      const res = (await window.vbApi.engineCall('vocal.analyzePitch', {
        sourceId: clip.sourceId
      })) as {
        detectedKeyRoot: number;
        detectedIsMinor: boolean;
        notes: DetectedNote[];
        pitchCurve: PitchCurvePoint[];
      };
      setNotes(res.notes);
      setCurve(res.pitchCurve);
      setKeyRoot(res.detectedKeyRoot);
      setScaleMask(res.detectedIsMinor ? 0x05ad : 0x0ab5);
      setSelectedNoteId(res.notes[0]?.id ?? null);
      setStatus(
        `Detected ${res.notes.length} note(s) · Est. Key: ${KEY_NAMES[res.detectedKeyRoot]} ${
          res.detectedIsMinor ? 'Minor' : 'Major'
        }`
      );
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Pitch analysis failed.');
    } finally {
      setBusy(false);
    }
  };

  const renderPitchCorrection = async () => {
    if (!window.vbApi || !track || !clip || !asset) return;
    setBusy(true);
    setStatus(null);
    try {
      const target = await window.vbApi.prepareRecordingPath(projSnap.projectDir, `${track.name}_tuned`);
      const res = (await window.vbApi.engineCall('vocal.renderPitchCorrection', {
        sourceId: clip.sourceId,
        outputPath: target.filePath,
        config: {
          keyRoot,
          scaleMask,
          strength,
          retuneSpeedMs,
          humanize,
          formantShiftSemitones: formantShift,
          preserveFormants,
          vibratoScale,
          noteEdits: Object.values(overrides)
        }
      })) as { outputPath: string; frameCount: number };

      await window.vbApi.engineCall('audio.loadSource', {
        sourceId: target.sourceId,
        filePath: res.outputPath
      });

      projectStore.addAssetAndClip(
        track.id,
        {
          sourceId: target.sourceId,
          name: `${clip.name} (Tuned)`,
          relativePath: target.relativePath,
          absolutePath: res.outputPath,
          sampleRate: sr,
          originalSampleRate: asset.sampleRate,
          frameCount: res.frameCount,
          isOriginalRecording: false,
          createdAt: new Date().toISOString()
        },
        clip.timelineStartSamples
      );
      setStatus('Rendered pitch-corrected vocal onto new clip (original preserved).');
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Pitch render failed.');
    } finally {
      setBusy(false);
    }
  };

  // Render Piano-Roll Blobs + Pitch Curve
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const css = getComputedStyle(document.documentElement);
    const bg = css.getPropertyValue('--vb-timeline-bg').trim() || 'rgba(255,255,255,0.45)';
    const grid = css.getPropertyValue('--vb-timeline-grid').trim() || 'rgba(128,108,184,0.18)';
    const accent = css.getPropertyValue('--vb-accent-primary').trim() || '#A66BE8';
    const accent2 = css.getPropertyValue('--vb-accent-secondary').trim() || '#F18CCB';
    const textMuted = css.getPropertyValue('--vb-text-muted').trim() || '#6D5E94';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const minMidi = 40; // E2
    const maxMidi = 84; // C6
    const midiSpan = maxMidi - minMidi;
    const labelW = 34;

    ctx.font = '10px Segoe UI, sans-serif';
    for (let m = minMidi; m <= maxMidi; m += 2) {
      const y = h - ((m - minMidi) / midiSpan) * h;
      ctx.strokeStyle = grid;
      ctx.beginPath();
      ctx.moveTo(labelW, y);
      ctx.lineTo(w, y);
      ctx.stroke();
      if (m % 12 === 0 || m === 69) {
        ctx.fillStyle = textMuted;
        ctx.fillText(midiToNoteName(m), 3, y + 3);
      }
    }

    const totalFrames = Math.max(1, asset?.frameCount ?? sr * 4);
    const toX = (sample: number) => labelW + (sample / totalFrames) * (w - labelW - 6);
    const toY = (midi: number) => h - ((Math.max(minMidi, Math.min(maxMidi, midi)) - minMidi) / midiSpan) * h;

    // Detected Note Blobs
    for (const n of notes) {
      const ov = overrides[n.id];
      const dispMidi = n.meanMidiNote + (ov ? ov.pitchShiftSemitones + ov.fineCents * 0.01 : 0);
      const x0 = toX(n.startSample);
      const x1 = Math.max(x0 + 6, toX(n.endSample));
      const y = toY(dispMidi);
      const isSel = n.id === selectedNoteId;

      ctx.fillStyle = ov?.bypass ? `${textMuted}55` : isSel ? accent2 : `${accent}bb`;
      ctx.beginPath();
      ctx.roundRect(x0, y - 6, x1 - x0, 12, 5);
      ctx.fill();
      if (isSel) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }

    // Raw Pitch Curve
    if (curve.length > 1) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      let started = false;
      for (const pt of curve) {
        if (!pt.voiced || pt.midiNote < minMidi || pt.midiNote > maxMidi) {
          started = false;
          continue;
        }
        const x = toX(pt.samplePos);
        const y = toY(pt.midiNote);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }
  }, [notes, curve, overrides, selectedNoteId, asset, sr]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || !asset) return;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const labelW = 34;
    const sample = ((x - labelW) / (canvas.width - labelW - 6)) * asset.frameCount;
    const hit = notes.find((n) => sample >= n.startSample && sample <= n.endSample);
    if (hit) setSelectedNoteId(hit.id);
  };

  const selectedNote = notes.find((n) => n.id === selectedNoteId) ?? null;
  const selectedOv: NoteOverride = selectedNote
    ? overrides[selectedNote.id] ?? {
        noteId: selectedNote.id,
        pitchShiftSemitones: 0,
        fineCents: 0,
        vibratoDepthScale: 1,
        formantShiftSemitones: 0,
        bypass: false
      }
    : {
        noteId: 0,
        pitchShiftSemitones: 0,
        fineCents: 0,
        vibratoDepthScale: 1,
        formantShiftSemitones: 0,
        bypass: false
      };

  const updateSelectedOv = (patch: Partial<NoteOverride>) => {
    if (!selectedNote) return;
    setOverrides((prev) => ({
      ...prev,
      [selectedNote.id]: { ...selectedOv, ...patch, noteId: selectedNote.id }
    }));
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', fontSize: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <button className="vb-btn" disabled={!clip || busy} onClick={() => void analyzeClip()}>
          <Music size={13} /> Analyze Pitch
        </button>

        <select className="vb-select" value={keyRoot} onChange={(e) => setKeyRoot(Number(e.target.value))}>
          {KEY_NAMES.map((k, idx) => (
            <option key={k} value={idx}>
              Key: {k}
            </option>
          ))}
        </select>

        <select className="vb-select" value={scaleMask} onChange={(e) => setScaleMask(Number(e.target.value))}>
          {SCALES.map((s) => (
            <option key={s.label} value={s.mask}>
              {s.label}
            </option>
          ))}
        </select>

        <button
          className="vb-btn vb-btn-primary"
          disabled={!clip || busy}
          onClick={() => void renderPitchCorrection()}
        >
          <Wand2 size={13} /> Render Pitch Edit
        </button>
      </div>

      <canvas
        ref={canvasRef}
        width={540}
        height={165}
        onClick={handleCanvasClick}
        style={{
          width: '100%',
          height: 165,
          borderRadius: 10,
          border: '1px solid var(--vb-border)',
          cursor: 'pointer'
        }}
      />

      {/* Global Auto-Tune Controls */}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 11.5 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          Strength: {Math.round(strength * 100)}%
          <input type="range" min={0} max={1} step={0.02} value={strength} onChange={(e) => setStrength(Number(e.target.value))} />
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          Retune: {retuneSpeedMs}ms
          <input type="range" min={0} max={150} step={1} value={retuneSpeedMs} onChange={(e) => setRetuneSpeedMs(Number(e.target.value))} />
        </label>
        {complexity !== 'simple' && (
          <>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              Humanize: {Math.round(humanize * 100)}%
              <input type="range" min={0} max={1} step={0.05} value={humanize} onChange={(e) => setHumanize(Number(e.target.value))} />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              Vibrato: {Math.round(vibratoScale * 100)}%
              <input type="range" min={0} max={2} step={0.05} value={vibratoScale} onChange={(e) => setVibratoScale(Number(e.target.value))} />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              Formant: {formantShift > 0 ? `+${formantShift}` : formantShift} st
              <input type="range" min={-6} max={6} step={0.5} value={formantShift} onChange={(e) => setFormantShift(Number(e.target.value))} />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <input type="checkbox" checked={preserveFormants} onChange={(e) => setPreserveFormants(e.target.checked)} />
              Preserve Formants
            </label>
          </>
        )}
      </div>

      {/* Selected Note Manual Editor */}
      {complexity !== 'simple' && selectedNote && (
        <div
          style={{
            padding: 7,
            borderRadius: 10,
            background: 'var(--vb-surface-muted)',
            border: '1px solid var(--vb-border)',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
            fontSize: 11
          }}
        >
          <strong>
            Note #{selectedNote.id} ({midiToNoteName(selectedNote.meanMidiNote)} · conf {Math.round(selectedNote.confidence * 100)}%)
          </strong>
          <label>
            Semi: {selectedOv.pitchShiftSemitones}
            <input
              type="range"
              min={-12}
              max={12}
              step={1}
              value={selectedOv.pitchShiftSemitones}
              onChange={(e) => updateSelectedOv({ pitchShiftSemitones: Number(e.target.value) })}
            />
          </label>
          <label>
            Cents: {selectedOv.fineCents}
            <input
              type="range"
              min={-100}
              max={100}
              step={1}
              value={selectedOv.fineCents}
              onChange={(e) => updateSelectedOv({ fineCents: Number(e.target.value) })}
            />
          </label>
          <label>
            Vib: {Math.round(selectedOv.vibratoDepthScale * 100)}%
            <input
              type="range"
              min={0}
              max={2}
              step={0.05}
              value={selectedOv.vibratoDepthScale}
              onChange={(e) => updateSelectedOv({ vibratoDepthScale: Number(e.target.value) })}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={selectedOv.bypass}
              onChange={(e) => updateSelectedOv({ bypass: e.target.checked })}
            />{' '}
            Bypass Note
          </label>
        </div>
      )}

      {status && <div style={{ fontSize: 11.5, color: 'var(--vb-text-secondary)' }}>{status}</div>}
    </div>
  );
};
