import React, { useEffect, useState } from 'react';
import { AudioWaveform, Music, Plus, Trash2 } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';

export interface MidiNoteUI {
  noteNumber: number;
  velocity: number;
  startSec: number;
  durationSec: number;
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export function formatMidiNote(n: number): string {
  const safe = Number.isFinite(n) ? n : 60;
  const clamped = Math.max(0, Math.min(127, Math.round(safe)));
  return `${NAMES[clamped % 12]}${Math.floor(clamped / 12) - 1}`;
}

export const MidiStudioWidget: React.FC<WidgetProps> = ({ complexity, linkedTrackId }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [notes, setNotes] = useState<MidiNoteUI[]>([
    { noteNumber: 60, velocity: 100, startSec: 0.0, durationSec: 0.5 },
    { noteNumber: 64, velocity: 100, startSec: 0.5, durationSec: 0.5 },
    { noteNumber: 67, velocity: 105, startSec: 1.0, durationSec: 0.5 },
    { noteNumber: 72, velocity: 110, startSec: 1.5, durationSec: 0.75 }
  ]);
  const [instrument, setInstrument] = useState<'piano' | 'synth_pad' | 'bass' | 'pluck'>('piano');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; isError: boolean } | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const track =
    (linkedTrackId != null ? projSnap.project.tracks.find((t) => t.id === linkedTrackId) : undefined) ??
    projSnap.project.tracks.find((t) => t.id === projSnap.selectedTrackId) ??
    projSnap.project.tracks[0];
  const clip =
    track?.clips.find((c) => c.id === projSnap.selectedClipId) ?? track?.clips[0] ?? null;

  const extractFromClip = async () => {
    if (!window.vbApi || !clip || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const target = window.vbApi.prepareDerivedAudioPath
        ? await window.vbApi.prepareDerivedAudioPath(projSnap.projectDir, 'midi', 'extracted_midi', '.mid')
        : await window.vbApi.prepareRecordingPath(projSnap.projectDir, 'extracted_midi');
      const midPath = target.filePath.toLowerCase().endsWith('.mid')
        ? target.filePath
        : target.filePath.replace(/\.wav$/i, '') + '.mid';

      const res = (await window.vbApi.engineCall('midi.extractFromSource', {
        sourceId: clip.sourceId,
        outputMidiPath: midPath,
        tempoBpm: projSnap.project.tempoBpm || 120
      })) as { outputMidiPath: string; notes?: MidiNoteUI[] };

      const list = Array.isArray(res?.notes) ? res.notes : [];
      setNotes(list);
      setStatus({
        text: `Transcribed ${list.length} note(s) and wrote Standard MIDI File to ${res.outputMidiPath}`,
        isError: false
      });
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'Audio-to-MIDI failed.', isError: true });
    } finally {
      setBusy(false);
    }
  };

  const renderToTrack = async () => {
    if (!window.vbApi || notes.length === 0 || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const sanitizedNotes = notes.map((n) => ({
        noteNumber: Number.isFinite(n.noteNumber) ? Math.max(24, Math.min(108, Math.round(n.noteNumber))) : 60,
        velocity: Number.isFinite(n.velocity) ? Math.max(1, Math.min(127, Math.round(n.velocity))) : 100,
        startSec: Number.isFinite(n.startSec) ? Math.max(0, n.startSec) : 0,
        durationSec: Number.isFinite(n.durationSec) ? Math.max(0.02, Math.min(60, n.durationSec)) : 0.5
      }));
      const target = window.vbApi.prepareDerivedAudioPath
        ? await window.vbApi.prepareDerivedAudioPath(projSnap.projectDir, 'renders', `midi_${instrument}`, '.wav')
        : await window.vbApi.prepareRecordingPath(projSnap.projectDir, `midi_${instrument}`);
      const sr = projSnap.project.sampleRate || 48000;
      const res = (await window.vbApi.engineCall('midi.renderToWav', {
        notes: sanitizedNotes,
        instrument,
        sampleRate: sr,
        outputPath: target.filePath
      })) as { outputPath: string; frameCount: number };

      const loaded = (await window.vbApi.engineCall('audio.loadSource', {
        sourceId: target.sourceId,
        filePath: res.outputPath
      })) as { frameCount?: number; originalSampleRate?: number };

      projectStore.addTrackWithAssetAndClip(
        `MIDI ${instrument}`,
        'instrumental',
        {
          sourceId: target.sourceId,
          name: `MIDI (${instrument})`,
          relativePath: target.relativePath,
          absolutePath: res.outputPath,
          sampleRate: sr,
          originalSampleRate: loaded?.originalSampleRate ?? sr,
          frameCount: Number.isFinite(loaded?.frameCount) ? loaded.frameCount! : res.frameCount,
          isOriginalRecording: false,
          createdAt: new Date().toISOString()
        },
        0
      );
      setStatus({
        text: `Rendered ${sanitizedNotes.length} MIDI note(s) using ${instrument} synth onto new track.`,
        isError: false
      });
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'MIDI render failed.', isError: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', fontSize: 12 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button className="vb-btn" disabled={!clip || busy} onClick={() => void extractFromClip()}>
          <AudioWaveform size={13} /> {busy ? 'Working...' : 'Extract MIDI from Clip'}
        </button>
        <select
          aria-label="Synth instrument"
          className="vb-select"
          value={instrument}
          onChange={(e) => setInstrument(e.target.value as 'piano' | 'synth_pad' | 'bass' | 'pluck')}
        >
          <option value="piano">Guide Piano</option>
          <option value="synth_pad">Warm Synth Pad</option>
          <option value="bass">Sub/Harmonic Bass</option>
          <option value="pluck">Pluck Lead</option>
        </select>
        <button className="vb-btn vb-btn-primary" disabled={notes.length === 0 || busy} onClick={() => void renderToTrack()}>
          <Music size={13} /> Render Synth Track
        </button>
      </div>

      {status && (
        <div
          style={{
            fontSize: 11.5,
            color: status.isError ? 'var(--vb-danger)' : 'var(--vb-success)',
            wordBreak: 'break-word'
          }}
        >
          {status.text}
        </div>
      )}

      <div className="vb-scroll" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {notes.map((n, idx) => (
          <div
            key={idx}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              flexWrap: 'wrap',
              padding: 5,
              borderRadius: 8,
              background: 'var(--vb-surface-muted)',
              border: '1px solid var(--vb-border)',
              fontSize: 11
            }}
          >
            <strong style={{ minWidth: 32 }}>{formatMidiNote(n.noteNumber)}</strong>
            <input
              type="number"
              className="vb-input"
              min={24}
              max={108}
              value={n.noteNumber}
              onChange={(e) => {
                const raw = Number(e.target.value);
                if (!Number.isFinite(raw)) return;
                const clamped = Math.max(24, Math.min(108, Math.round(raw)));
                setNotes((prev) => prev.map((x, i) => (i === idx ? { ...x, noteNumber: clamped } : x)));
              }}
              style={{ width: 54 }}
              title="MIDI Note (24-108)"
            />
            {complexity === 'advanced' ? (
              <>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                  <span>@</span>
                  <input
                    type="number"
                    className="vb-input"
                    min={0}
                    step={0.05}
                    value={n.startSec}
                    onChange={(e) => {
                      const raw = Number(e.target.value);
                      if (!Number.isFinite(raw)) return;
                      setNotes((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, startSec: Math.max(0, raw) } : x))
                      );
                    }}
                    style={{ width: 54 }}
                    title="Start (sec)"
                  />
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                  <span>dur</span>
                  <input
                    type="number"
                    className="vb-input"
                    min={0.05}
                    max={30}
                    step={0.05}
                    value={n.durationSec}
                    onChange={(e) => {
                      const raw = Number(e.target.value);
                      if (!Number.isFinite(raw)) return;
                      setNotes((prev) =>
                        prev.map((x, i) =>
                          i === idx ? { ...x, durationSec: Math.max(0.05, Math.min(30, raw)) } : x
                        )
                      );
                    }}
                    style={{ width: 54 }}
                    title="Duration (sec)"
                  />
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                  <span>vel</span>
                  <input
                    type="number"
                    className="vb-input"
                    min={1}
                    max={127}
                    value={n.velocity}
                    onChange={(e) => {
                      const raw = Number(e.target.value);
                      if (!Number.isFinite(raw)) return;
                      setNotes((prev) =>
                        prev.map((x, i) =>
                          i === idx ? { ...x, velocity: Math.max(1, Math.min(127, Math.round(raw))) } : x
                        )
                      );
                    }}
                    style={{ width: 48 }}
                    title="Velocity (1-127)"
                  />
                </label>
              </>
            ) : (
              <>
                <span>@{(Number.isFinite(n.startSec) ? n.startSec : 0).toFixed(2)}s</span>
                <span>({(Number.isFinite(n.durationSec) ? n.durationSec : 0).toFixed(2)}s)</span>
              </>
            )}
            <button
              className="vb-btn-icon"
              title="Remove note"
              onClick={() => setNotes((prev) => prev.filter((_, i) => i !== idx))}
              style={{ marginLeft: 'auto' }}
            >
              <Trash2 size={11} />
            </button>
          </div>
        ))}
        <button
          className="vb-btn"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => {
            setNotes((prev) => {
              const lastEnd = prev.reduce(
                (m, n) => Math.max(m, (Number.isFinite(n.startSec) ? n.startSec : 0) + (Number.isFinite(n.durationSec) ? n.durationSec : 0)),
                0
              );
              return [...prev, { noteNumber: 60, velocity: 100, startSec: Number(lastEnd.toFixed(2)), durationSec: 0.5 }];
            });
          }}
        >
          <Plus size={12} /> Add Note
        </button>
      </div>
    </div>
  );
};
