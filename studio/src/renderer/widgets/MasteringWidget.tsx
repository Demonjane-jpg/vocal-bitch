import React, { useEffect, useState } from 'react';
import { Activity, Disc3, Headphones, SlidersHorizontal } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { MASTERING_PRESETS, type MasteringParams } from '../../shared/projectTypes';
import type { EngineTelemetryPayload } from '../../shared/ipcTypes';
import { projectStore } from '../stores/projectStore';
import { telemetryStore } from '../stores/telemetryStore';

export const MasteringWidget: React.FC<WidgetProps> = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());
  const [presetId, setPresetId] = useState('streaming_balanced');

  useEffect(() => projectStore.subscribe(setProjSnap), []);
  useEffect(() => telemetryStore.subscribe(setTelemetry), []);

  const m = projSnap.project.mastering;
  const update = (next: MasteringParams, undo = false) => projectStore.updateMastering(next, undo);

  const hasRefTrack = projSnap.project.tracks.some((t) => t.isReference || t.role === 'reference');

  const importReferenceTrack = async () => {
    if (!window.vbApi) return;
    const imported = await window.vbApi.importWavDialog(
      projSnap.projectDir,
      projSnap.project.sampleRate || 48000
    );
    if (!imported) return;
    const refId =
      projSnap.project.tracks.find((t) => t.isReference || t.role === 'reference')?.id ??
      projectStore.addTrack('Reference Track', 'reference');
    projectStore.addAssetAndClip(
      refId,
      {
        sourceId: imported.sourceId,
        name: imported.name,
        relativePath: imported.relativePath,
        absolutePath: imported.filePath,
        sampleRate: projSnap.project.sampleRate || 48000,
        originalSampleRate: imported.originalSampleRate,
        frameCount: imported.frameCount,
        isOriginalRecording: false,
        createdAt: new Date().toISOString()
      },
      0
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', fontSize: 12 }}>
      {/* Top Preset & Reference A/B Row */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <select
          className="vb-select"
          value={presetId}
          onChange={(e) => {
            setPresetId(e.target.value);
            projectStore.applyMasteringPreset(e.target.value);
          }}
          style={{ flex: 1, minWidth: 160 }}
        >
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

        {hasRefTrack ? (
          <button
            className={`vb-btn ${projSnap.project.referenceAuditionActive ? 'vb-btn-primary' : ''}`}
            onClick={() => projectStore.toggleReferenceAudition()}
            title="Switch instantly between mastered mix (A) and raw Reference Track (B)"
          >
            <Headphones size={13} /> {projSnap.project.referenceAuditionActive ? 'Listening: Ref B' : 'A/B Reference'}
          </button>
        ) : (
          <button className="vb-btn" onClick={() => void importReferenceTrack()}>
            <Disc3 size={13} /> Add Ref Track
          </button>
        )}
      </div>

      {/* Live K-Weighted LUFS & True-Peak Telemetry */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, 1fr)',
          gap: 6,
          padding: 7,
          borderRadius: 10,
          background: 'var(--vb-surface-muted)',
          border: '1px solid var(--vb-border)',
          fontFamily: 'Consolas, monospace',
          fontSize: 11
        }}
      >
        <div>
          <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>Momentary</div>
          <strong>{(telemetry.masterMomentaryLufs ?? -70).toFixed(1)} LUFS</strong>
        </div>
        <div>
          <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>Short-Term</div>
          <strong>{(telemetry.masterShortTermLufs ?? -70).toFixed(1)} LUFS</strong>
        </div>
        <div>
          <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>True Peak</div>
          <strong style={{ color: (telemetry.masterTruePeakDb ?? -90) > -0.3 ? 'var(--vb-danger)' : undefined }}>
            {(telemetry.masterTruePeakDb ?? -90).toFixed(1)} dBTP
          </strong>
        </div>
        <div>
          <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>Limiter GR</div>
          <strong>-{(telemetry.masterLimiterGrDb ?? 0).toFixed(1)} dB</strong>
        </div>
      </div>

      {/* Mastering Modules */}
      <div className="vb-scroll" style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 7 }}>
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
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, fontSize: 11 }}>
            <label>
              Low Shelf ({m.eq.lowShelf.gainDb.toFixed(1)} dB)
              <input
                type="range"
                min={-6}
                max={6}
                step={0.2}
                value={m.eq.lowShelf.gainDb}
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
                onChange={(e) =>
                  update({
                    ...m,
                    eq: { ...m.eq, highShelf: { ...m.eq.highShelf, gainDb: Number(e.target.value) } }
                  })
                }
                style={{ width: '100%' }}
              />
            </label>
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
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong>3-Band Multiband Glue & Stereo Width</strong>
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
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, fontSize: 11 }}>
            <label>
              Stereo Width ({Math.round(m.imager.width * 100)}%)
              <input
                type="range"
                min={0}
                max={1.8}
                step={0.05}
                value={m.imager.width}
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
                onChange={(e) =>
                  update({ ...m, imager: { ...m.imager, monoBassHz: Number(e.target.value) } })
                }
                style={{ width: '100%' }}
              />
            </label>
          </div>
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
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6, fontSize: 11 }}>
            <label>
              Drive (+{m.limiter.driveDb.toFixed(1)} dB)
              <input
                type="range"
                min={0}
                max={12}
                step={0.2}
                value={m.limiter.driveDb}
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
