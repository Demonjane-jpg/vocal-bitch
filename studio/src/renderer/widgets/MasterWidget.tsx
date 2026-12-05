import React, { useEffect, useState } from 'react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import type { EngineTelemetryPayload } from '../../shared/ipcTypes';
import { projectStore } from '../stores/projectStore';
import { telemetryStore } from '../stores/telemetryStore';

function linToDb(lin: number): string {
  if (!Number.isFinite(lin) || lin <= 1e-5) return '-inf';
  return `${(20 * Math.log10(lin)).toFixed(1)} dB`;
}

function linToPct(lin: number): number {
  if (!Number.isFinite(lin) || lin <= 1e-5) return 0;
  return Math.max(0, Math.min(100, ((20 * Math.log10(lin) + 60) / 60) * 100));
}

export const MasterWidget: React.FC<WidgetProps> = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());
  const [clipLatched, setClipLatched] = useState(false);

  useEffect(() => projectStore.subscribe(setProjSnap), []);
  useEffect(() => {
    return telemetryStore.subscribe((t) => {
      setTelemetry(t);
      if (t.masterClipping) setClipLatched(true);
    });
  }, []);

  const peakL = Number.isFinite(telemetry.masterPeakL) ? telemetry.masterPeakL : 0;
  const peakR = Number.isFinite(telemetry.masterPeakR) ? telemetry.masterPeakR : 0;
  const pctL = linToPct(peakL);
  const pctR = linToPct(peakR);
  const masterDb = Number.isFinite(projSnap.project.masterVolumeDb)
    ? projSnap.project.masterVolumeDb
    : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, margin: 'auto 0', minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <span style={{ fontSize: 12, fontWeight: 700 }}>Master Bus</span>
        <button
          className="vb-btn"
          style={{
            padding: '2px 8px',
            fontSize: 11,
            fontVariantNumeric: 'tabular-nums',
            background: clipLatched ? 'var(--vb-danger)' : undefined,
            color: clipLatched ? '#fff' : undefined
          }}
          onClick={() => setClipLatched(false)}
          title="Click to clear clip indicator"
        >
          {clipLatched ? 'CLIP' : linToDb(Math.max(peakL, peakR))}
        </button>
      </div>

      {/* Horizontal L/R Meters */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        {[
          { label: 'L', pct: pctL },
          { label: 'R', pct: pctR }
        ].map((ch) => (
          <div key={ch.label} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ width: 12, fontSize: 11, fontWeight: 700, color: 'var(--vb-text-muted)' }}>
              {ch.label}
            </span>
            <div
              style={{
                flex: 1,
                minWidth: 0,
                height: 11,
                borderRadius: 999,
                background: 'var(--vb-timeline-bg)',
                border: '1px solid var(--vb-border)',
                overflow: 'hidden'
              }}
            >
              <div
                style={{
                  width: `${ch.pct}%`,
                  height: '100%',
                  background:
                    ch.pct > 95
                      ? 'var(--vb-meter-red)'
                      : ch.pct > 78
                      ? 'var(--vb-meter-yellow)'
                      : 'linear-gradient(90deg, var(--vb-meter-green), var(--vb-accent-secondary))',
                  transition: 'width 40ms linear'
                }}
              />
            </div>
          </div>
        ))}
      </div>

      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, minWidth: 0 }}>
        <span style={{ fontWeight: 600, flexShrink: 0 }}>Output:</span>
        <input
          type="range"
          min={-60}
          max={6}
          step={0.5}
          value={masterDb}
          onPointerDown={() => projectStore.pushUndoCheckpoint()}
          onChange={(e) =>
            projectStore.setTransportSettings({ masterVolumeDb: Number(e.target.value) })
          }
          style={{ flex: 1, minWidth: 0 }}
        />
        <span
          style={{
            fontFamily: 'Consolas, monospace',
            fontVariantNumeric: 'tabular-nums',
            width: 54,
            textAlign: 'right',
            flexShrink: 0
          }}
        >
          {masterDb.toFixed(1)} dB
        </span>
      </label>
    </div>
  );
};
