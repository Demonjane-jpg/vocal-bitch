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
  const clamped = Math.max(0, Math.min(127, Math.round(n)));
  return `${NAMES[clamped % 12]}${Math.floor(clamped / 12) - 1}`;
}

export const MidiStudioWidget: React.FC<WidgetProps> = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [notes, setNotes] = useState<MidiNoteUI[]>([
    { noteNumber: 60, velocity: 100, startSec: 0.0, durationSec: 0.5 },
    { noteNumber: 64, velocity: 100, startSec: 0.5, durationSec: 0.5 },
    { noteNumber: 67, velocity: 105, startSec: 1.0, durationSec: 0.5 },
    { noteNumber: 72, velocity: 110, startSec: 1.5, durationSec: 0.75 }
  ]);
  const [instrument, setInstrument] = useState<'piano' | 'synth_pad' | 'bass' | 'pluck'>('piano');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const track =
    projSnap.project.tracks.find((t) => t.id === projSnap.selectedTrackId) ??
    projSnap.project.tracks[0];
  const clip =
    track?.clips.find((c) => c.id === projSnap.selectedClipId) ?? track?.clips[0] ?? null;

  const extractFromClip = async () => {
    if (!window.vbApi || !clip) return;
    setBusy(true);
    setStatus(null);
    try {
      const target = await window.vbApi.prepareRecordingPath(projSnap.projectDir, 'extracted_midi');
      const midPath = target.filePath.replace(/\.wav$/i, '.mid');
      const res = (await window.vbApi.engineCall('midi.extractFromSource', {
        sourceId: clip.sourceId,
        outputMidiPath: midPath,
        tempoBpm: projSnap.project.tempoBpm || 120
      })) as { outputMidiPath: string; notes: MidiNoteUI[] };
      setNotes(res.notes || []);
      setStatus(`Transcribed ${res.notes.length} note(s) and wrote Standard MIDI File to ${res.outputMidiPath}`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Audio-to-MIDI failed.');
    } finally {
      setBusy(false);
    }
  };

  const renderToTrack = async () => {
    if (!window.vbApi || notes.length === 0) return;
    setBusy(true);
    setStatus(null);
    try {
      const target = await window.vbApi.prepareRecordingPath(projSnap.projectDir, `midi_${instrument}`);
      const sr = projSnap.project.sampleRate || 48000;
      const res = (await window.vbApi.engineCall('midi.renderToWav', {
        notes,
        instrument,
        sampleRate: sr,
        outputPath: target.filePath
      })) as { outputPath: string; frameCount: number };

      await window.vbApi.engineCall('audio.loadSource', {
        sourceId: target.sourceId,
        filePath: res.outputPath
      });

      const newTrackId = projectStore.addTrack(`MIDI ${instrument}`, 'instrumental');
      projectStore.addAssetAndClip(
        newTrackId,
        {
          sourceId: target.sourceId,
          name: `MIDI (${instrument})`,
          relativePath: target.relativePath,
          absolutePath: res.outputPath,
          sampleRate: sr,
          originalSampleRate: sr,
          frameCount: res.frameCount,
          isOriginalRecording: false,
          createdAt: new Date().toISOString()
        },
        0
      );
      setStatus(`Rendered ${notes.length} MIDI note(s) using ${instrument} synth onto new track.`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'MIDI render failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', fontSize: 12 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button className="vb-btn" disabled={!clip || busy} onClick={() => void extractFromClip()}>
          <AudioWaveform size={13} /> Extract MIDI from Clip
        </button>
        <select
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

      {status && <div style={{ fontSize: 11.5, color: 'var(--vb-text-secondary)' }}>{status}</div>}

      <div className="vb-scroll" style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {notes.map((n, idx) => (
          <div
            key={idx}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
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
                const v = Number(e.target.value);
                setNotes((prev) => prev.map((x, i) => (i === idx ? { ...x, noteNumber: v } : x)));
              }}
              style={{ width: 54 }}
              title="MIDI Note (24-108)"
            />
            <span>@{n.startSec.toFixed(2)}s</span>
            <span>({n.durationSec.toFixed(2)}s)</span>
            <button
              className="vb-btn-icon"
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
            const lastEnd = notes.reduce((m, n) => Math.max(m, n.startSec + n.durationSec), 0);
            setNotes((prev) => [...prev, { noteNumber: 60, velocity: 100, startSec: lastEnd, durationSec: 0.5 }]);
          }}
        >
          <Plus size={12} /> Add Note
        </button>
      </div>
    </div>
  );
};
