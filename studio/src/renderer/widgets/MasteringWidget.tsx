import React, { useEffect, useState } from 'react';
import { Activity, Disc3, Headphones, SlidersHorizontal } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { MASTERING_PRESETS, type MasteringParams } from '../../shared/projectTypes';
import type { EngineTelemetryPayload } from '../../shared/ipcTypes';
import { projectStore } from '../stores/projectStore';
import { telemetryStore } from '../stores/telemetryStore';

function safeNum(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export const MasteringWidget: React.FC<WidgetProps> = ({ complexity }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());
  const [presetId, setPresetId] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; isError: boolean } | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);
  useEffect(() => telemetryStore.subscribe(setTelemetry), []);

  const m = projSnap.project.mastering;
  const update = (next: MasteringParams, undo = false) => projectStore.updateMastering(next, undo);
  const beginSliderEdit = () => projectStore.pushUndoCheckpoint();

  const refTrack = projSnap.project.tracks.find((t) => t.isReference || t.role === 'reference');
  const hasRefAudio = Boolean(refTrack && refTrack.clips.length > 0);

  const importReferenceTrack = async () => {
    if (!window.vbApi || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const sr = projSnap.project.sampleRate || 48000;
      const imported = await window.vbApi.importWavDialog(projSnap.projectDir, sr);
      if (!imported) return;
      const asset = {
        sourceId: imported.sourceId,
        name: imported.name,
        relativePath: imported.relativePath,
        absolutePath: imported.filePath,
        sampleRate: sr,
        originalSampleRate: imported.originalSampleRate,
        frameCount: imported.frameCount,
        isOriginalRecording: false,
        createdAt: new Date().toISOString()
      };
      if (refTrack) {
        // Replace existing reference clips cleanly so A/B compares one reference track
        projectStore.updateTrack(refTrack.id, { clips: [] }, true);
        projectStore.addAssetAndClip(refTrack.id, asset, 0);
      } else {
        projectStore.addTrackWithAssetAndClip('Reference Track', 'reference', asset, 0);
      }
      setStatus({ text: `Loaded reference track '${imported.name}'.`, isError: false });
    } catch (e) {
      setStatus({
        text: e instanceof Error ? e.message : 'Failed to import reference WAV.',
        isError: true
      });
    } finally {
      setBusy(false);
    }
  };

  const momentary = safeNum(telemetry.masterMomentaryLufs, -70);
  const shortTerm = safeNum(telemetry.masterShortTermLufs, -70);
  const truePeak = safeNum(telemetry.masterTruePeakDb, -90);
  const limGr = safeNum(telemetry.masterLimiterGrDb, 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', fontSize: 12 }}>
      {/* Top Preset & Reference A/B Row */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <select
          aria-label="Mastering preset"
          className="vb-select"
          value={presetId}
          onChange={(e) => {
            const val = e.target.value;
            if (!val) return;
            setPresetId(val);
            projectStore.applyMasteringPreset(val);
            const found = MASTERING_PRESETS.find((p) => p.id === val);
            if (found) setStatus({ text: `Applied '${found.name}'.`, isError: false });
          }}
          style={{ flex: '1 1 150px', minWidth: 130 }}
        >
          <option value="" disabled>
            Apply Mastering Preset...
          </option>
          {MASTERING_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>

        <button
          className={`vb-btn ${m.bypassAll ? 'vb-btn-primary' : ''}`}
          onClick={() => update({ ...m, bypassAll: !m.bypassAll }, true)}
        >
          {m.bypassAll ? 'Bypassed' : 'Master Active'}
        </button>

        {hasRefAudio && (
          <button
            className={`vb-btn ${projSnap.project.referenceAuditionActive ? 'vb-btn-primary' : ''}`}
            onClick={() => projectStore.toggleReferenceAudition()}
            title="Switch instantly between mastered mix (A) and raw Reference Track (B)"
          >
            <Headphones size={13} />{' '}
            {projSnap.project.referenceAuditionActive ? 'Listening: Ref B' : 'A/B Reference'}
          </button>
        )}

        <button className="vb-btn" disabled={busy} onClick={() => void importReferenceTrack()}>
          <Disc3 size={13} /> {hasRefAudio ? 'Replace Ref' : 'Add Ref Track'}
        </button>
      </div>

      {status && (
        <div style={{ fontSize: 11, color: status.isError ? 'var(--vb-danger)' : 'var(--vb-success)' }}>
          {status.text}
        </div>
      )}

      {/* Live K-Weighted LUFS & True-Peak Telemetry */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(85px, 1fr))',
          gap: 6,
          padding: 7,
          borderRadius: 10,
          background: 'var(--vb-surface-muted)',
          border: '1px solid var(--vb-border)',
          fontFamily: 'Consolas, monospace',
          fontSize: 11,
          fontVariantNumeric: 'tabular-nums'
        }}
      >
        <div>
          <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>Momentary</div>
          <strong>{momentary.toFixed(1)} LUFS</strong>
        </div>
        <div>
          <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>Short-Term</div>
          <strong>{shortTerm.toFixed(1)} LUFS</strong>
        </div>
        <div>
          <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>True Peak</div>
          <strong style={{ color: truePeak > -0.3 ? 'var(--vb-danger)' : undefined }}>
            {truePeak.toFixed(1)} dBTP
          </strong>
        </div>
        <div>
          <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>Limiter GR</div>
          <strong>-{limGr.toFixed(1)} dB</strong>
        </div>
      </div>

      {/* Mastering Modules */}
      <div className="vb-scroll" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 7 }}>
        {/* Master EQ */}
        <div
          style={{
            padding: 7,
            borderRadius: 10,
            background: 'var(--vb-surface-muted)',
            border: '1px solid var(--vb-border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 5
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <SlidersHorizontal size={13} /> Master EQ
            </strong>
            <input
              type="checkbox"
              checked={m.eq.enabled}
              onChange={(e) => update({ ...m, eq: { ...m.eq, enabled: e.target.checked } }, true)}
            />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(115px, 1fr))', gap: 6, fontSize: 11 }}>
            <label>
              Low Shelf ({m.eq.lowShelf.gainDb.toFixed(1)} dB)
              <input
                type="range"
                min={-6}
                max={6}
                step={0.2}
                value={m.eq.lowShelf.gainDb}
                onPointerDown={beginSliderEdit}
                onChange={(e) =>
                  update({
                    ...m,
                    eq: { ...m.eq, lowShelf: { ...m.eq.lowShelf, gainDb: Number(e.target.value) } }
                  })
                }
                style={{ width: '100%' }}
              />
            </label>
            <label>
              Air Shelf ({m.eq.highShelf.gainDb.toFixed(1)} dB)
              <input
                type="range"
                min={-6}
                max={6}
                step={0.2}
                value={m.eq.highShelf.gainDb}
                onPointerDown={beginSliderEdit}
                onChange={(e) =>
                  update({
                    ...m,
                    eq: { ...m.eq, highShelf: { ...m.eq.highShelf, gainDb: Number(e.target.value) } }
                  })
                }
                style={{ width: '100%' }}
              />
            </label>
            {complexity === 'advanced' && (
              <>
                <label>
                  Sub HPF ({m.eq.hpf.freqHz} Hz)
                  <input
                    type="range"
                    min={18}
                    max={80}
                    step={2}
                    value={m.eq.hpf.freqHz}
                    onPointerDown={beginSliderEdit}
                    onChange={(e) =>
                      update({
                        ...m,
                        eq: { ...m.eq, hpf: { ...m.eq.hpf, freqHz: Number(e.target.value) } }
                      })
                    }
                    style={{ width: '100%' }}
                  />
                </label>
                <label>
                  Low-Mid ({m.eq.mid1.gainDb.toFixed(1)} dB)
                  <input
                    type="range"
                    min={-6}
                    max={6}
                    step={0.2}
                    value={m.eq.mid1.gainDb}
                    onPointerDown={beginSliderEdit}
                    onChange={(e) =>
                      update({
                        ...m,
                        eq: { ...m.eq, mid1: { ...m.eq.mid1, gainDb: Number(e.target.value) } }
                      })
                    }
                    style={{ width: '100%' }}
                  />
                </label>
                <label>
                  Presence ({m.eq.mid2.gainDb.toFixed(1)} dB)
                  <input
                    type="range"
                    min={-6}
                    max={6}
                    step={0.2}
                    value={m.eq.mid2.gainDb}
                    onPointerDown={beginSliderEdit}
                    onChange={(e) =>
                      update({
                        ...m,
                        eq: { ...m.eq, mid2: { ...m.eq.mid2, gainDb: Number(e.target.value) } }
                      })
                    }
                    style={{ width: '100%' }}
                  />
                </label>
              </>
            )}
          </div>
        </div>

        {/* 3-Band Multiband & Stereo Imager */}
        <div
          style={{
            padding: 7,
            borderRadius: 10,
            background: 'var(--vb-surface-muted)',
            border: '1px solid var(--vb-border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 5
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
            <strong>3-Band Multiband & Stereo Width</strong>
            <div style={{ display: 'flex', gap: 10, fontSize: 11 }}>
              <label>
                <input
                  type="checkbox"
                  checked={m.multiband.enabled}
                  onChange={(e) =>
                    update({ ...m, multiband: { ...m.multiband, enabled: e.target.checked } }, true)
                  }
                />{' '}
                MB Comp
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={m.imager.enabled}
                  onChange={(e) =>
                    update({ ...m, imager: { ...m.imager, enabled: e.target.checked } }, true)
                  }
                />{' '}
                Imager
              </label>
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(115px, 1fr))', gap: 6, fontSize: 11 }}>
            <label>
              Stereo Width ({Math.round(m.imager.width * 100)}%)
              <input
                type="range"
                min={0}
                max={1.8}
                step={0.05}
                value={m.imager.width}
                onPointerDown={beginSliderEdit}
                onChange={(e) =>
                  update({ ...m, imager: { ...m.imager, width: Number(e.target.value) } })
                }
                style={{ width: '100%' }}
              />
            </label>
            <label>
              Mono Sub ({m.imager.monoBassHz} Hz)
              <input
                type="range"
                min={40}
                max={240}
                step={5}
                value={m.imager.monoBassHz}
                onPointerDown={beginSliderEdit}
                onChange={(e) =>
                  update({ ...m, imager: { ...m.imager, monoBassHz: Number(e.target.value) } })
                }
                style={{ width: '100%' }}
              />
            </label>
          </div>
          {complexity === 'advanced' && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(100px, 1fr))', gap: 6, fontSize: 10.5, marginTop: 2 }}>
              {(['low', 'mid', 'high'] as const).map((band) => (
                <label key={band}>
                  {band.toUpperCase()} Thresh ({m.multiband[band].thresholdDb} dB)
                  <input
                    type="range"
                    min={-36}
                    max={0}
                    step={1}
                    value={m.multiband[band].thresholdDb}
                    onPointerDown={beginSliderEdit}
                    onChange={(e) =>
                      update({
                        ...m,
                        multiband: {
                          ...m.multiband,
                          [band]: { ...m.multiband[band], thresholdDb: Number(e.target.value) }
                        }
                      })
                    }
                    style={{ width: '100%' }}
                  />
                </label>
              ))}
            </div>
          )}
        </div>

        {/* Lookahead True-Peak Limiter */}
        <div
          style={{
            padding: 7,
            borderRadius: 10,
            background: 'var(--vb-surface-muted)',
            border: '1px solid var(--vb-border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 5
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <Activity size={13} /> True-Peak Limiter
            </strong>
            <input
              type="checkbox"
              checked={m.limiter.enabled}
              onChange={(e) =>
                update({ ...m, limiter: { ...m.limiter, enabled: e.target.checked } }, true)
              }
            />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(95px, 1fr))', gap: 6, fontSize: 11 }}>
            <label>
              Drive (+{m.limiter.driveDb.toFixed(1)} dB)
              <input
                type="range"
                min={0}
                max={12}
                step={0.2}
                value={m.limiter.driveDb}
                onPointerDown={beginSliderEdit}
                onChange={(e) =>
                  update({ ...m, limiter: { ...m.limiter, driveDb: Number(e.target.value) } })
                }
                style={{ width: '100%' }}
              />
            </label>
            <label>
              Ceiling ({m.limiter.ceilingDb.toFixed(1)} dBTP)
              <input
                type="range"
                min={-6}
                max={-0.1}
                step={0.1}
                value={m.limiter.ceilingDb}
                onPointerDown={beginSliderEdit}
                onChange={(e) =>
                  update({ ...m, limiter: { ...m.limiter, ceilingDb: Number(e.target.value) } })
                }
                style={{ width: '100%' }}
              />
            </label>
            <label>
              Release ({m.limiter.releaseMs} ms)
              <input
                type="range"
                min={10}
                max={200}
                step={5}
                value={m.limiter.releaseMs}
                onPointerDown={beginSliderEdit}
                onChange={(e) =>
                  update({ ...m, limiter: { ...m.limiter, releaseMs: Number(e.target.value) } })
                }
                style={{ width: '100%' }}
              />
            </label>
          </div>
        </div>
      </div>
    </div>
  );
};
