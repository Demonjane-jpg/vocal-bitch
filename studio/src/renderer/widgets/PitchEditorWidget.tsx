import React, { useEffect, useRef, useState } from 'react';
import { Music, Wand2 } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';
import { workspaceStore } from '../stores/workspaceStore';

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

interface StatusMsg {
  text: string;
  tone: 'info' | 'success' | 'error';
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

const CANVAS_HEIGHT = 136;
const LABEL_W = 36;
const PAD_Y = 9;
const MIN_MIDI = 40; // E2
const MAX_MIDI = 84; // C6
const MIDI_SPAN = MAX_MIDI - MIN_MIDI;

export function midiToNoteName(midi: number): string {
  if (!Number.isFinite(midi)) return '—';
  const rounded = Math.round(midi);
  const name = KEY_NAMES[((rounded % 12) + 12) % 12];
  const oct = Math.floor(rounded / 12) - 1;
  return `${name}${oct}`;
}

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

export const PitchEditorWidget: React.FC<WidgetProps> = ({ complexity, linkedTrackId }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [themeRev, setThemeRev] = useState(0);
  const [canvasWidth, setCanvasWidth] = useState(540);
  const [notes, setNotes] = useState<DetectedNote[]>([]);
  const [curve, setCurve] = useState<PitchCurvePoint[]>([]);
  const [selectedNoteId, setSelectedNoteId] = useState<number | null>(null);
  const [overrides, setOverrides] = useState<Record<number, NoteOverride>>({});
  const [keyRoot, setKeyRoot] = useState(0);
  const [scaleMask, setScaleMask] = useState(0x05ad);
  const [strength, setStrength] = useState(0.55);
  const [retuneSpeedMs, setRetuneSpeedMs] = useState(55);
  const [humanize, setHumanize] = useState(0.35);
  const [vibratoScale, setVibratoScale] = useState(1.0);
  const [formantShift, setFormantShift] = useState(0);
  const [preserveFormants, setPreserveFormants] = useState(true);
  const [muteOriginal, setMuteOriginal] = useState(true);
  const [status, setStatus] = useState<StatusMsg | null>(null);
  const [busy, setBusy] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const canvasWrapRef = useRef<HTMLDivElement>(null);
  const reqIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const unsubProj = projectStore.subscribe(setProjSnap);
    const unsubWs = workspaceStore.subscribe(() => setThemeRev((r) => r + 1));
    return () => {
      mountedRef.current = false;
      unsubProj();
      unsubWs();
    };
  }, []);

  useEffect(() => {
    const el = canvasWrapRef.current;
    if (!el) return;
    const update = () => {
      const next = Math.max(240, Math.round(el.clientWidth || 540));
      setCanvasWidth((prev) => (prev === next ? prev : next));
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const targetTrackId = linkedTrackId ?? projSnap.selectedTrackId;
  const track =
    projSnap.project.tracks.find((t) => t.id === targetTrackId) ??
    projSnap.project.tracks[0];
  const clip =
    track?.clips.find((c) => c.id === projSnap.selectedClipId) ?? track?.clips[0] ?? null;
  const asset = clip ? projSnap.project.assets[clip.sourceId] ?? null : null;
  const sr = Math.max(1, projSnap.project.sampleRate || 48000);

  // Clear stale pitch analysis & note overrides whenever the active clip changes
  useEffect(() => {
    reqIdRef.current += 1;
    setNotes([]);
    setCurve([]);
    setSelectedNoteId(null);
    setOverrides({});
    setStatus(null);
  }, [clip?.id, clip?.sourceId]);

  const analyzeClip = async () => {
    if (!window.vbApi || !clip || !asset) return;
    const reqId = ++reqIdRef.current;
    setBusy(true);
    setOverrides({});
    setSelectedNoteId(null);
    setStatus({ text: `Analyzing pitch for '${clip.name}'...`, tone: 'info' });
    try {
      const res = (await window.vbApi.engineCall('vocal.analyzePitch', {
        sourceId: clip.sourceId
      })) as {
        detectedKeyRoot?: number;
        detectedIsMinor?: boolean;
        notes?: DetectedNote[];
        pitchCurve?: PitchCurvePoint[];
      };
      if (!mountedRef.current || reqId !== reqIdRef.current) return;
      const detectedNotes = Array.isArray(res?.notes) ? res.notes : [];
      const detectedCurve = Array.isArray(res?.pitchCurve) ? res.pitchCurve : [];
      const rawRoot = Number.isFinite(res?.detectedKeyRoot) ? Math.round(res.detectedKeyRoot!) : 0;
      const safeRoot = ((rawRoot % 12) + 12) % 12;
      const isMinor = Boolean(res?.detectedIsMinor);

      setNotes(detectedNotes);
      setCurve(detectedCurve);
      setKeyRoot(safeRoot);
      setScaleMask(isMinor ? 0x05ad : 0x0ab5);
      setSelectedNoteId(detectedNotes[0]?.id ?? null);
      setStatus({
        text: `Detected ${detectedNotes.length} note(s) · Est. Key: ${KEY_NAMES[safeRoot]} ${
          isMinor ? 'Minor' : 'Major'
        }`,
        tone: 'success'
      });
    } catch (e) {
      if (!mountedRef.current || reqId !== reqIdRef.current) return;
      setStatus({
        text: e instanceof Error ? e.message : 'Pitch analysis failed.',
        tone: 'error'
      });
    } finally {
      if (mountedRef.current && reqId === reqIdRef.current) {
        setBusy(false);
      }
    }
  };

  const renderPitchCorrection = async () => {
    if (!window.vbApi || !track || !clip || !asset) return;
    const reqId = ++reqIdRef.current;
    const snapTrackId = track.id;
    const snapClip = { ...clip };
    const snapAssetSr = asset.sampleRate || sr;
    setBusy(true);
    setStatus({ text: 'Rendering pitch-corrected vocal...', tone: 'info' });
    try {
      const dir = projectStore.getSnapshot().projectDir;
      const target = window.vbApi.prepareDerivedAudioPath
        ? await window.vbApi.prepareDerivedAudioPath(dir, 'renders', `${track.name}_tuned`, 'wav')
        : await window.vbApi.prepareRecordingPath(dir, `${track.name}_tuned`);

      const res = (await window.vbApi.engineCall('vocal.renderPitchCorrection', {
        sourceId: snapClip.sourceId,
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
      })) as { outputPath?: string; frameCount?: number };

      const outPath = res?.outputPath || target.filePath;
      const loaded = (await window.vbApi.engineCall('audio.loadSource', {
        sourceId: target.sourceId,
        filePath: outPath
      })) as { frameCount?: number; originalSampleRate?: number } | null;

      if (!mountedRef.current || reqId !== reqIdRef.current) return;

      const freshSnap = projectStore.getSnapshot();
      const freshSr = Math.max(1, freshSnap.project.sampleRate || 48000);
      const finalFrames =
        typeof loaded?.frameCount === 'number' && loaded.frameCount > 0
          ? loaded.frameCount
          : Math.max(1, Math.round(res?.frameCount ?? snapAssetSr));
      const srcOffset = Math.max(0, Math.min(snapClip.sourceOffsetSamples, Math.max(0, finalFrames - 1)));
      const clipDur = Math.max(1, Math.min(snapClip.durationSamples, finalFrames - srcOffset));

      const destTrack = freshSnap.project.tracks.find((t) => t.id === snapTrackId);
      const assetEntry = {
        sourceId: target.sourceId,
        name: `${snapClip.name} (Tuned)`,
        relativePath: target.relativePath,
        absolutePath: outPath,
        sampleRate: freshSr,
        originalSampleRate:
          typeof loaded?.originalSampleRate === 'number' && loaded.originalSampleRate > 0
            ? loaded.originalSampleRate
            : snapAssetSr,
        frameCount: finalFrames,
        isOriginalRecording: false,
        createdAt: new Date().toISOString()
      };

      if (destTrack) {
        if (muteOriginal && destTrack.clips.some((c) => c.id === snapClip.id)) {
          projectStore.updateClip(snapTrackId, snapClip.id, { muted: true }, true);
        }
        projectStore.addAssetAndClip(
          snapTrackId,
          assetEntry,
          snapClip.timelineStartSamples,
          `${snapClip.name} (Tuned)`,
          {
            sourceOffsetSamples: srcOffset,
            durationSamples: clipDur,
            fadeInSamples: Math.min(snapClip.fadeInSamples, clipDur),
            fadeOutSamples: Math.min(snapClip.fadeOutSamples, clipDur)
          }
        );
      } else {
        projectStore.addTrackWithAssetAndClip(
          `${snapClip.name} (Tuned)`,
          'lead_vocal',
          assetEntry,
          snapClip.timelineStartSamples,
          `${snapClip.name} (Tuned)`,
          { armed: false },
          { sourceOffsetSamples: srcOffset, durationSamples: clipDur }
        );
      }

      setStatus({
        text: muteOriginal
          ? 'Rendered pitch-corrected vocal (original clip muted and preserved in audio/originals/).'
          : 'Rendered pitch-corrected vocal onto new clip (original preserved).',
        tone: 'success'
      });
    } catch (e) {
      if (!mountedRef.current || reqId !== reqIdRef.current) return;
      setStatus({
        text: e instanceof Error ? e.message : 'Pitch render failed.',
        tone: 'error'
      });
    } finally {
      if (mountedRef.current && reqId === reqIdRef.current) {
        setBusy(false);
      }
    }
  };

  // Render Piano-Roll Blobs + Pitch Curve (HiDPI + theme-aware)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const w = canvasWidth;
    const h = CANVAS_HEIGHT;
    const backingW = Math.max(1, Math.floor(w * dpr));
    const backingH = Math.max(1, Math.floor(h * dpr));
    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const css = getComputedStyle(document.documentElement);
    const bg = css.getPropertyValue('--vb-timeline-bg').trim() || 'rgba(255,255,255,0.45)';
    const grid = css.getPropertyValue('--vb-timeline-grid').trim() || 'rgba(128,108,184,0.18)';
    const accent = css.getPropertyValue('--vb-accent-primary').trim() || '#7B3AC8';
    const accent2 = css.getPropertyValue('--vb-accent-secondary').trim() || '#B53584';
    const textPrimary = css.getPropertyValue('--vb-text-primary').trim() || '#30234E';
    const textMuted = css.getPropertyValue('--vb-text-muted').trim() || '#5A4982';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const plotH = h - PAD_Y * 2;
    const toY = (midi: number) =>
      PAD_Y + plotH - ((Math.max(MIN_MIDI, Math.min(MAX_MIDI, midi)) - MIN_MIDI) / MIDI_SPAN) * plotH;

    ctx.font = '10px Segoe UI, sans-serif';
    for (let m = MIN_MIDI; m <= MAX_MIDI; m += 1) {
      const isOctOrA4 = m % 12 === 0 || m === 69;
      if (m % 2 !== 0 && !isOctOrA4) continue;
      const y = toY(m);
      ctx.strokeStyle = grid;
      ctx.lineWidth = isOctOrA4 ? 1.25 : 0.75;
      ctx.beginPath();
      ctx.moveTo(LABEL_W, y);
      ctx.lineTo(w, y);
      ctx.stroke();
      if (isOctOrA4) {
        ctx.fillStyle = textMuted;
        ctx.fillText(midiToNoteName(m), 3, y + 3);
      }
    }

    const totalFrames = Math.max(1, asset?.frameCount ?? sr * 4);
    const plotW = Math.max(1, w - LABEL_W - 6);
    const toX = (sample: number) => LABEL_W + (sample / totalFrames) * plotW;

    // Detected Note Blobs
    for (const n of notes) {
      const ov = overrides[n.id];
      const dispMidi = n.meanMidiNote + (ov ? ov.pitchShiftSemitones + ov.fineCents * 0.01 : 0);
      const x0 = toX(n.startSample);
      const x1 = Math.max(x0 + 6, toX(n.endSample));
      const y = toY(dispMidi);
      const isSel = n.id === selectedNoteId;

      ctx.save();
      if (ov?.bypass) {
        ctx.fillStyle = textMuted;
        ctx.globalAlpha = 0.35;
      } else if (isSel) {
        ctx.fillStyle = accent2;
        ctx.globalAlpha = 0.92;
      } else {
        ctx.fillStyle = accent;
        ctx.globalAlpha = 0.74;
      }
      drawRoundedRectPath(ctx, x0, y - 6, x1 - x0, 12, 5);
      ctx.fill();
      ctx.globalAlpha = 1;
      if (isSel) {
        ctx.strokeStyle = textPrimary;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
      ctx.restore();
    }

    // Raw Pitch Curve (drawn in theme's high-contrast --vb-text-primary so visible on light & dark themes)
    if (curve.length > 1) {
      ctx.save();
      ctx.strokeStyle = textPrimary;
      ctx.globalAlpha = 0.88;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      let started = false;
      for (const pt of curve) {
        if (
          !pt.voiced ||
          !Number.isFinite(pt.midiNote) ||
          pt.midiNote < MIN_MIDI ||
          pt.midiNote > MAX_MIDI
        ) {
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
      ctx.restore();
    }

    ctx.restore();
  }, [notes, curve, overrides, selectedNoteId, asset, sr, canvasWidth, themeRev]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || !asset || asset.frameCount <= 0) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (x < LABEL_W) return;

    const plotW = Math.max(1, rect.width - LABEL_W - 6);
    const plotH = rect.height - PAD_Y * 2;
    const toX = (sample: number) => LABEL_W + (sample / asset.frameCount) * plotW;
    const toY = (midi: number) =>
      PAD_Y + plotH - ((Math.max(MIN_MIDI, Math.min(MAX_MIDI, midi)) - MIN_MIDI) / MIDI_SPAN) * plotH;

    let exactHit: DetectedNote | null = null;
    let xOnlyHit: DetectedNote | null = null;
    let bestDy = Infinity;
    for (const n of notes) {
      const x0 = toX(n.startSample);
      const x1 = Math.max(x0 + 6, toX(n.endSample));
      if (x >= x0 - 2 && x <= x1 + 2) {
        const ov = overrides[n.id];
        const dispMidi = n.meanMidiNote + (ov ? ov.pitchShiftSemitones + ov.fineCents * 0.01 : 0);
        const ny = toY(dispMidi);
        const dy = Math.abs(y - ny);
        if (dy <= 10 && dy < bestDy) {
          bestDy = dy;
          exactHit = n;
        }
        if (!xOnlyHit) xOnlyHit = n;
      }
    }
    const chosen = exactHit ?? xOnlyHit;
    setSelectedNoteId(chosen ? chosen.id : null);
  };

  const selectedNote = notes.find((n) => n.id === selectedNoteId) ?? null;
  const selectedOv: NoteOverride = selectedNote
    ? overrides[selectedNote.id] ?? {
        noteId: selectedNote.id,
        pitchShiftSemitones: 0,
        fineCents: 0,
        vibratoDepthScale: vibratoScale,
        formantShiftSemitones: 0,
        bypass: false
      }
    : {
        noteId: 0,
        pitchShiftSemitones: 0,
        fineCents: 0,
        vibratoDepthScale: vibratoScale,
        formantShiftSemitones: 0,
        bypass: false
      };

  const updateSelectedOv = (patch: Partial<NoteOverride>) => {
    if (!selectedNote) return;
    const noteId = selectedNote.id;
    const fallbackVib = vibratoScale;
    setOverrides((prev) => {
      const base: NoteOverride = prev[noteId] ?? {
        noteId,
        pitchShiftSemitones: 0,
        fineCents: 0,
        vibratoDepthScale: fallbackVib,
        formantShiftSemitones: 0,
        bypass: false
      };
      return {
        ...prev,
        [noteId]: { ...base, ...patch, noteId }
      };
    });
  };

  const statusColor =
    status?.tone === 'error'
      ? 'var(--vb-danger)'
      : status?.tone === 'success'
      ? 'var(--vb-success)'
      : 'var(--vb-text-secondary)';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', minWidth: 0, fontSize: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <button className="vb-btn" disabled={!clip || !asset || busy} onClick={() => void analyzeClip()}>
          <Music size={13} /> {busy ? 'Working...' : 'Analyze Pitch'}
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
          disabled={!clip || !asset || busy}
          onClick={() => void renderPitchCorrection()}
        >
          <Wand2 size={13} /> Render Pitch Edit
        </button>
      </div>

      <div ref={canvasWrapRef} style={{ width: '100%', flexShrink: 0, minWidth: 0 }}>
        <canvas
          ref={canvasRef}
          onClick={handleCanvasClick}
          style={{
            display: 'block',
            width: '100%',
            height: CANVAS_HEIGHT,
            borderRadius: 10,
            border: '1px solid var(--vb-border)',
            cursor: 'pointer'
          }}
        />
      </div>

      {/* Global Auto-Tune Controls */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 11 }}>
        <button
          className="vb-btn"
          style={{ padding: '2px 7px', fontSize: 10.5 }}
          onClick={() => {
            setStrength(0.45);
            setRetuneSpeedMs(70);
            setHumanize(0.45);
            setVibratoScale(1.0);
          }}
        >
          Natural
        </button>
        <button
          className="vb-btn"
          style={{ padding: '2px 7px', fontSize: 10.5 }}
          onClick={() => {
            setStrength(0.68);
            setRetuneSpeedMs(38);
            setHumanize(0.25);
            setVibratoScale(0.95);
          }}
        >
          Modern Pop
        </button>
        <button
          className="vb-btn"
          style={{ padding: '2px 7px', fontSize: 10.5 }}
          onClick={() => {
            setStrength(0.95);
            setRetuneSpeedMs(8);
            setHumanize(0.05);
            setVibratoScale(0.65);
          }}
        >
          Tight / Hard Tune
        </button>
      </div>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', fontSize: 11.5 }}>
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
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <input type="checkbox" checked={muteOriginal} onChange={(e) => setMuteOriginal(e.target.checked)} />
              Mute Original Clip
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
            Note #{selectedNote.id} ({midiToNoteName(selectedNote.meanMidiNote)} · conf{' '}
            {Math.round((Number.isFinite(selectedNote.confidence) ? selectedNote.confidence : 0) * 100)}%)
          </strong>
          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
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
          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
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
          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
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
          {complexity === 'advanced' && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              Formant: {selectedOv.formantShiftSemitones > 0 ? `+${selectedOv.formantShiftSemitones}` : selectedOv.formantShiftSemitones} st
              <input
                type="range"
                min={-6}
                max={6}
                step={0.5}
                value={selectedOv.formantShiftSemitones}
                onChange={(e) => updateSelectedOv({ formantShiftSemitones: Number(e.target.value) })}
              />
            </label>
          )}
          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input
              type="checkbox"
              checked={selectedOv.bypass}
              onChange={(e) => updateSelectedOv({ bypass: e.target.checked })}
            />
            Bypass Note
          </label>
        </div>
      )}

      {status && <div style={{ fontSize: 11.5, color: statusColor }}>{status.text}</div>}
    </div>
  );
};
