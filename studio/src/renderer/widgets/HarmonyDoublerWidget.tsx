import React, { useEffect, useState } from 'react';
import { Plus, Trash2, Users } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';

interface HarmonyVoiceUI {
  id: string;
  intervalSemitones: number;
  scaleAware: boolean;
  gainDb: number;
  pan: number;
  timingOffsetMs: number;
  detuneCents: number;
  formantShiftSemitones: number;
}

const KEY_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const HarmonyDoublerWidget: React.FC<WidgetProps> = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [mode, setMode] = useState<'harmony' | 'doubler' | 'choir'>('harmony');
  const [keyRoot, setKeyRoot] = useState(0);
  const [scaleMask, setScaleMask] = useState(0x0ab5);
  const [voices, setVoices] = useState<HarmonyVoiceUI[]>([
    { id: 'v1', intervalSemitones: 4, scaleAware: true, gainDb: -4, pan: -0.45, timingOffsetMs: 12, detuneCents: 6, formantShiftSemitones: 0.35 },
    { id: 'v2', intervalSemitones: 7, scaleAware: true, gainDb: -5, pan: 0.45, timingOffsetMs: 19, detuneCents: -7, formantShiftSemitones: -0.3 }
  ]);
  const [spread, setSpread] = useState(0.85);
  const [humanize, setHumanize] = useState(0.6);
  const [choirCount, setChoirCount] = useState(6);
  const [stretchRatio, setStretchRatio] = useState(1.0);
  const [refSourceId, setRefSourceId] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const track =
    projSnap.project.tracks.find((t) => t.id === projSnap.selectedTrackId) ??
    projSnap.project.tracks[0];
  const clip =
    track?.clips.find((c) => c.id === projSnap.selectedClipId) ?? track?.clips[0] ?? null;
  const sr = projSnap.project.sampleRate || 48000;
  const allOtherClips = projSnap.project.tracks.flatMap((t) =>
    t.clips
      .filter((c) => c.sourceId !== clip?.sourceId)
      .map((c) => ({ trackName: t.name, sourceId: c.sourceId, name: c.name }))
  );

  const generateLayer = async () => {
    if (!window.vbApi || !track || !clip) return;
    setBusy(true);
    setStatus(null);
    try {
      const targetTrackId = projectStore.addTrack(
        mode === 'doubler' ? `${track.name} Double` : mode === 'choir' ? `${track.name} Choir` : `${track.name} Harmony`,
        'harmony'
      );
      const target = await window.vbApi.prepareRecordingPath(projSnap.projectDir, `harmony_${mode}`);
      const res = (await window.vbApi.engineCall('vocal.generateHarmony', {
        sourceId: clip.sourceId,
        outputPath: target.filePath,
        mode,
        voices,
        spread,
        humanize,
        choirCount,
        keyRoot,
        scaleMask
      })) as { outputPath: string; frameCount: number };

      await window.vbApi.engineCall('audio.loadSource', {
        sourceId: target.sourceId,
        filePath: res.outputPath
      });

      projectStore.addAssetAndClip(
        targetTrackId,
        {
          sourceId: target.sourceId,
          name: `${clip.name} (${mode})`,
          relativePath: target.relativePath,
          absolutePath: res.outputPath,
          sampleRate: sr,
          originalSampleRate: sr,
          frameCount: res.frameCount,
          isOriginalRecording: false,
          createdAt: new Date().toISOString()
        },
        clip.timelineStartSamples
      );
      setStatus(`Generated ${mode} layer onto new Harmony track.`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Harmony generation failed.');
    } finally {
      setBusy(false);
    }
  };

  const applyTimeStretch = async () => {
    if (!window.vbApi || !track || !clip || Math.abs(stretchRatio - 1) < 0.01) return;
    setBusy(true);
    try {
      const target = await window.vbApi.prepareRecordingPath(projSnap.projectDir, `${track.name}_stretch`);
      const res = (await window.vbApi.engineCall('vocal.timeStretch', {
        sourceId: clip.sourceId,
        outputPath: target.filePath,
        stretchRatio,
        preservePitch: true
      })) as { outputPath: string; frameCount: number };

      await window.vbApi.engineCall('audio.loadSource', {
        sourceId: target.sourceId,
        filePath: res.outputPath
      });

      projectStore.addAssetAndClip(
        track.id,
        {
          sourceId: target.sourceId,
          name: `${clip.name} (${stretchRatio.toFixed(2)}x)`,
          relativePath: target.relativePath,
          absolutePath: res.outputPath,
          sampleRate: sr,
          originalSampleRate: sr,
          frameCount: res.frameCount,
          isOriginalRecording: false,
          createdAt: new Date().toISOString()
        },
        clip.timelineStartSamples
      );
      setStatus(`Time-stretched clip ${stretchRatio.toFixed(2)}x with pitch preserved.`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Time stretch failed.');
    } finally {
      setBusy(false);
    }
  };

  const alignToReference = async () => {
    const referenceId = refSourceId || allOtherClips[0]?.sourceId;
    if (!window.vbApi || !track || !clip || !referenceId) return;
    setBusy(true);
    setStatus(null);
    try {
      const target = await window.vbApi.prepareRecordingPath(projSnap.projectDir, `${track.name}_aligned`);
      const res = (await window.vbApi.engineCall('vocal.alignToReference', {
        targetSourceId: clip.sourceId,
        referenceSourceId: referenceId,
        outputPath: target.filePath
      })) as { outputPath: string; frameCount: number; estimatedShiftMs: number };

      await window.vbApi.engineCall('audio.loadSource', {
        sourceId: target.sourceId,
        filePath: res.outputPath
      });

      projectStore.addAssetAndClip(
        track.id,
        {
          sourceId: target.sourceId,
          name: `${clip.name} (Aligned)`,
          relativePath: target.relativePath,
          absolutePath: res.outputPath,
          sampleRate: sr,
          originalSampleRate: sr,
          frameCount: res.frameCount,
          isOriginalRecording: false,
          createdAt: new Date().toISOString()
        },
        clip.timelineStartSamples
      );
      setStatus(`Aligned vocal to reference (${res.estimatedShiftMs.toFixed(1)} ms offset corrected).`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Alignment failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {(['harmony', 'doubler', 'choir'] as const).map((m) => (
          <button
            key={m}
            className={`vb-btn ${mode === m ? 'vb-btn-primary' : ''}`}
            onClick={() => setMode(m)}
          >
            {m === 'harmony' ? 'Harmonies' : m === 'doubler' ? 'Stereo Doubler' : 'Choir Ensemble'}
          </button>
        ))}
        <select
          className="vb-select"
          value={keyRoot}
          onChange={(e) => setKeyRoot(Number(e.target.value))}
          title="Harmony Key Root"
        >
          {KEY_NAMES.map((k, idx) => (
            <option key={k} value={idx}>
              Key: {k}
            </option>
          ))}
        </select>
        <select
          className="vb-select"
          value={scaleMask}
          onChange={(e) => setScaleMask(Number(e.target.value))}
          title="Harmony Scale"
        >
          <option value={0x0ab5}>Major</option>
          <option value={0x05ad}>Natural Minor</option>
          <option value={0x0fff}>Chromatic</option>
        </select>
      </div>

      {mode === 'harmony' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {voices.map((v, idx) => (
            <div
              key={v.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                flexWrap: 'wrap',
                padding: 6,
                borderRadius: 9,
                background: 'var(--vb-surface-muted)',
                border: '1px solid var(--vb-border)',
                fontSize: 11
              }}
            >
              <strong>V{idx + 1}</strong>
              <select
                className="vb-select"
                value={v.intervalSemitones}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setVoices((prev) => prev.map((x) => (x.id === v.id ? { ...x, intervalSemitones: val } : x)));
                }}
              >
                <option value={-12}>Octave Down (-12)</option>
                <option value={-5}>4th Down (-5)</option>
                <option value={3}>Minor 3rd (+3)</option>
                <option value={4}>Major 3rd (+4)</option>
                <option value={7}>Fifth (+7)</option>
                <option value={12}>Octave Up (+12)</option>
              </select>
              <label>
                Pan {v.pan.toFixed(1)}
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.1}
                  value={v.pan}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    setVoices((prev) => prev.map((x) => (x.id === v.id ? { ...x, pan: val } : x)));
                  }}
                  style={{ width: 65 }}
                />
              </label>
              <label>
                Formant {v.formantShiftSemitones.toFixed(1)}
                <input
                  type="range"
                  min={-3}
                  max={3}
                  step={0.1}
                  value={v.formantShiftSemitones}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    setVoices((prev) =>
                      prev.map((x) => (x.id === v.id ? { ...x, formantShiftSemitones: val } : x))
                    );
                  }}
                  style={{ width: 60 }}
                />
              </label>
              <button
                className="vb-btn-icon"
                onClick={() => setVoices((prev) => prev.filter((x) => x.id !== v.id))}
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}
          <button
            className="vb-btn"
            style={{ alignSelf: 'flex-start' }}
            onClick={() =>
              setVoices((prev) => [
                ...prev,
                {
                  id: `v_${Date.now().toString(36)}`,
                  intervalSemitones: 12,
                  scaleAware: true,
                  gainDb: -6,
                  pan: 0,
                  timingOffsetMs: 16,
                  detuneCents: 8,
                  formantShiftSemitones: 0.4
                }
              ])
            }
          >
            <Plus size={12} /> Add Harmony Voice
          </button>
        </div>
      )}

      {mode !== 'harmony' && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 11.5 }}>
          <label>
            Stereo Spread: {Math.round(spread * 100)}%
            <input type="range" min={0} max={1} step={0.05} value={spread} onChange={(e) => setSpread(Number(e.target.value))} />
          </label>
          {mode === 'doubler' ? (
            <label>
              Humanize: {Math.round(humanize * 100)}%
              <input type="range" min={0} max={1} step={0.05} value={humanize} onChange={(e) => setHumanize(Number(e.target.value))} />
            </label>
          ) : (
            <label>
              Ensemble Voices: {choirCount}
              <input type="range" min={2} max={8} step={1} value={choirCount} onChange={(e) => setChoirCount(Number(e.target.value))} />
            </label>
          )}
        </div>
      )}

      <button className="vb-btn vb-btn-primary" disabled={!clip || busy} onClick={() => void generateLayer()}>
        <Users size={13} /> {busy ? 'Rendering...' : `Render ${mode} Track`}
      </button>

      {/* Pitch-Preserving Time Stretch */}
      <div
        style={{
          padding: 7,
          borderRadius: 10,
          background: 'var(--vb-surface-muted)',
          border: '1px solid var(--vb-border)',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
          fontSize: 11.5
        }}
      >
        <span>Time Stretch: {stretchRatio.toFixed(2)}x</span>
        <input
          type="range"
          min={0.5}
          max={1.75}
          step={0.05}
          value={stretchRatio}
          onChange={(e) => setStretchRatio(Number(e.target.value))}
        />
        <button className="vb-btn" disabled={!clip || busy} onClick={() => void applyTimeStretch()}>
          Apply Stretch (Keep Pitch)
        </button>
        {allOtherClips.length > 0 && (
          <>
            <select
              className="vb-select"
              value={refSourceId || allOtherClips[0].sourceId}
              onChange={(e) => setRefSourceId(e.target.value)}
              title="Reference Clip for Timing Alignment"
            >
              {allOtherClips.map((c) => (
                <option key={c.sourceId} value={c.sourceId}>
                  Ref: {c.trackName} — {c.name}
                </option>
              ))}
            </select>
            <button className="vb-btn" disabled={!clip || busy} onClick={() => void alignToReference()}>
              Align Track to Reference
            </button>
          </>
        )}
      </div>

      {status && <div style={{ fontSize: 11.5, color: 'var(--vb-text-secondary)' }}>{status}</div>}
    </div>
  );
};
