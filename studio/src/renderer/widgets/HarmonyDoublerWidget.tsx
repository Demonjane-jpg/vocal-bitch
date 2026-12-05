import React, { useEffect, useRef, useState } from 'react';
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

export const HarmonyDoublerWidget: React.FC<WidgetProps> = ({ complexity, linkedTrackId }) => {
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
  const [status, setStatus] = useState<{ text: string; isError: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const voiceSeqRef = useRef(3);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const track =
    (linkedTrackId != null ? projSnap.project.tracks.find((t) => t.id === linkedTrackId) : undefined) ??
    projSnap.project.tracks.find((t) => t.id === projSnap.selectedTrackId) ??
    projSnap.project.tracks[0];
  const clip =
    track?.clips.find((c) => c.id === projSnap.selectedClipId) ?? track?.clips[0] ?? null;
  const sr = projSnap.project.sampleRate || 48000;

  // Deduplicate by sourceId so dropdown keys and values are strictly unique
  const seenRefs = new Set<string>();
  const allOtherClips = projSnap.project.tracks.flatMap((t) =>
    t.clips
      .filter((c) => {
        if (c.sourceId === clip?.sourceId || seenRefs.has(c.sourceId)) return false;
        seenRefs.add(c.sourceId);
        return true;
      })
      .map((c) => ({ clipId: c.id, trackName: t.name, sourceId: c.sourceId, name: c.name }))
  );

  const effectiveRefId = allOtherClips.some((c) => c.sourceId === refSourceId)
    ? refSourceId
    : allOtherClips[0]?.sourceId ?? '';

  const allocDerived = async (prefix: string) => {
    if (window.vbApi?.prepareDerivedAudioPath) {
      return window.vbApi.prepareDerivedAudioPath(projSnap.projectDir, 'renders', prefix);
    }
    return window.vbApi!.prepareRecordingPath(projSnap.projectDir, prefix);
  };

  const generateLayer = async () => {
    if (!window.vbApi || !track || !clip || busy) return;
    if (mode === 'harmony' && voices.length === 0) {
      setStatus({ text: 'Add at least one harmony voice first.', isError: true });
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const target = await allocDerived(`harmony_${mode}`);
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

      const loaded = (await window.vbApi.engineCall('audio.loadSource', {
        sourceId: target.sourceId,
        filePath: res.outputPath
      })) as { frameCount?: number; originalSampleRate?: number };

      const newTrackName =
        mode === 'doubler'
          ? `${track.name} Double`
          : mode === 'choir'
          ? `${track.name} Choir`
          : `${track.name} Harmony`;

      // Add track + asset + clip atomically AFTER RPC succeeds (no empty orphan track on error!)
      projectStore.addTrackWithAssetAndClip(
        newTrackName,
        'harmony',
        {
          sourceId: target.sourceId,
          name: `${clip.name} (${mode})`,
          relativePath: target.relativePath,
          absolutePath: res.outputPath,
          sampleRate: sr,
          originalSampleRate: loaded?.originalSampleRate ?? sr,
          frameCount: Number.isFinite(loaded?.frameCount) ? loaded.frameCount! : res.frameCount,
          isOriginalRecording: false,
          createdAt: new Date().toISOString()
        },
        clip.timelineStartSamples
      );
      setStatus({ text: `Generated ${mode} layer onto new track '${newTrackName}'.`, isError: false });
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'Harmony generation failed.', isError: true });
    } finally {
      setBusy(false);
    }
  };

  const applyTimeStretch = async () => {
    if (!window.vbApi || !track || !clip || busy || Math.abs(stretchRatio - 1) < 0.01) return;
    setBusy(true);
    setStatus(null);
    try {
      const target = await allocDerived(`${track.name}_stretch`);
      const res = (await window.vbApi.engineCall('vocal.timeStretch', {
        sourceId: clip.sourceId,
        outputPath: target.filePath,
        stretchRatio,
        preservePitch: true
      })) as { outputPath: string; frameCount: number };

      const loaded = (await window.vbApi.engineCall('audio.loadSource', {
        sourceId: target.sourceId,
        filePath: res.outputPath
      })) as { frameCount?: number; originalSampleRate?: number };

      projectStore.addAssetAndClip(
        track.id,
        {
          sourceId: target.sourceId,
          name: `${clip.name} (${stretchRatio.toFixed(2)}x)`,
          relativePath: target.relativePath,
          absolutePath: res.outputPath,
          sampleRate: sr,
          originalSampleRate: loaded?.originalSampleRate ?? sr,
          frameCount: Number.isFinite(loaded?.frameCount) ? loaded.frameCount! : res.frameCount,
          isOriginalRecording: false,
          createdAt: new Date().toISOString()
        },
        clip.timelineStartSamples
      );
      setStatus({ text: `Time-stretched clip ${stretchRatio.toFixed(2)}x with pitch preserved.`, isError: false });
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'Time stretch failed.', isError: true });
    } finally {
      setBusy(false);
    }
  };

  const alignToReference = async () => {
    if (!window.vbApi || !track || !clip || !effectiveRefId || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const target = await allocDerived(`${track.name}_aligned`);
      const res = (await window.vbApi.engineCall('vocal.alignToReference', {
        targetSourceId: clip.sourceId,
        referenceSourceId: effectiveRefId,
        outputPath: target.filePath
      })) as { outputPath: string; frameCount: number; estimatedShiftMs?: number };

      const loaded = (await window.vbApi.engineCall('audio.loadSource', {
        sourceId: target.sourceId,
        filePath: res.outputPath
      })) as { frameCount?: number; originalSampleRate?: number };

      projectStore.addAssetAndClip(
        track.id,
        {
          sourceId: target.sourceId,
          name: `${clip.name} (Aligned)`,
          relativePath: target.relativePath,
          absolutePath: res.outputPath,
          sampleRate: sr,
          originalSampleRate: loaded?.originalSampleRate ?? sr,
          frameCount: Number.isFinite(loaded?.frameCount) ? loaded.frameCount! : res.frameCount,
          isOriginalRecording: false,
          createdAt: new Date().toISOString()
        },
        clip.timelineStartSamples
      );
      const shift = Number.isFinite(res.estimatedShiftMs) ? res.estimatedShiftMs!.toFixed(1) : '0.0';
      setStatus({ text: `Aligned vocal to reference (${shift} ms offset corrected).`, isError: false });
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'Alignment failed.', isError: true });
    } finally {
      setBusy(false);
    }
  };

  const isUnityStretch = Math.abs(stretchRatio - 1.0) < 0.01;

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
        {mode === 'harmony' && (
          <>
            <select
              aria-label="Harmony key root"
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
              aria-label="Harmony scale"
              className="vb-select"
              value={scaleMask}
              onChange={(e) => setScaleMask(Number(e.target.value))}
              title="Harmony Scale"
            >
              <option value={0x0ab5}>Major</option>
              <option value={0x05ad}>Natural Minor</option>
              <option value={0x0fff}>Chromatic</option>
            </select>
          </>
        )}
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
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <span>Pan {v.pan.toFixed(1)}</span>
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
                  style={{ width: 60 }}
                />
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <span>Formant {v.formantShiftSemitones.toFixed(1)}</span>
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
                  style={{ width: 56 }}
                />
              </label>
              {complexity === 'advanced' && (
                <>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <span>{v.gainDb.toFixed(0)}dB</span>
                    <input
                      type="range"
                      min={-18}
                      max={3}
                      step={1}
                      value={v.gainDb}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setVoices((prev) => prev.map((x) => (x.id === v.id ? { ...x, gainDb: val } : x)));
                      }}
                      style={{ width: 50 }}
                    />
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <span>+{v.timingOffsetMs}ms</span>
                    <input
                      type="range"
                      min={0}
                      max={45}
                      step={1}
                      value={v.timingOffsetMs}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setVoices((prev) => prev.map((x) => (x.id === v.id ? { ...x, timingOffsetMs: val } : x)));
                      }}
                      style={{ width: 50 }}
                    />
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <input
                      type="checkbox"
                      checked={v.scaleAware}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setVoices((prev) => prev.map((x) => (x.id === v.id ? { ...x, scaleAware: checked } : x)));
                      }}
                    />
                    Scale
                  </label>
                </>
              )}
              <button
                className="vb-btn-icon"
                title="Remove voice"
                onClick={() => setVoices((prev) => prev.filter((x) => x.id !== v.id))}
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}
          <button
            className="vb-btn"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => {
              const id = `v_${voiceSeqRef.current++}_${Date.now().toString(36)}`;
              setVoices((prev) => [
                ...prev,
                {
                  id,
                  intervalSemitones: 12,
                  scaleAware: true,
                  gainDb: -6,
                  pan: 0,
                  timingOffsetMs: 16,
                  detuneCents: 8,
                  formantShiftSemitones: 0.4
                }
              ]);
            }}
          >
            <Plus size={12} /> Add Harmony Voice
          </button>
        </div>
      )}

      {mode !== 'harmony' && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 11.5 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span>Stereo Spread: {Math.round(spread * 100)}%</span>
            <input type="range" min={0} max={1} step={0.05} value={spread} onChange={(e) => setSpread(Number(e.target.value))} />
          </label>
          {mode === 'doubler' ? (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span>Humanize: {Math.round(humanize * 100)}%</span>
              <input type="range" min={0} max={1} step={0.05} value={humanize} onChange={(e) => setHumanize(Number(e.target.value))} />
            </label>
          ) : (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span>Ensemble Voices: {choirCount}</span>
              <input type="range" min={2} max={8} step={1} value={choirCount} onChange={(e) => setChoirCount(Number(e.target.value))} />
            </label>
          )}
        </div>
      )}

      <button
        className="vb-btn vb-btn-primary"
        disabled={!clip || busy || (mode === 'harmony' && voices.length === 0)}
        onClick={() => void generateLayer()}
      >
        <Users size={13} /> {busy ? 'Rendering...' : `Render ${mode} Track`}
      </button>

      {/* Pitch-Preserving Time Stretch & Reference Align */}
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
        <button
          className="vb-btn"
          disabled={!clip || busy || isUnityStretch}
          onClick={() => void applyTimeStretch()}
          title={isUnityStretch ? 'Adjust stretch ratio away from 1.00x first' : 'Stretch while preserving vocal pitch'}
        >
          Apply Stretch (Keep Pitch)
        </button>
        {allOtherClips.length > 0 && (
          <>
            <select
              aria-label="Reference clip for alignment"
              className="vb-select"
              value={effectiveRefId}
              onChange={(e) => setRefSourceId(e.target.value)}
              title="Reference Clip for Timing Alignment"
            >
              {allOtherClips.map((c) => (
                <option key={`${c.clipId}_${c.sourceId}`} value={c.sourceId}>
                  Ref: {c.trackName} — {c.name}
                </option>
              ))}
            </select>
            <button className="vb-btn" disabled={!clip || !effectiveRefId || busy} onClick={() => void alignToReference()}>
              Align Track to Reference
            </button>
          </>
        )}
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
    </div>
  );
};
