import React, { useEffect, useState } from 'react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import type { EngineTelemetryPayload } from '../../shared/ipcTypes';
import { projectStore } from '../stores/projectStore';
import { telemetryStore } from '../stores/telemetryStore';

function linToMeterPct(lin: number): number {
  if (lin <= 1e-5) return 0;
  const db = 20 * Math.log10(lin);
  return Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
}

export const MixerWidget: React.FC<WidgetProps> = ({ complexity }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());

  useEffect(() => projectStore.subscribe(setProjSnap), []);
  useEffect(() => telemetryStore.subscribe(setTelemetry), []);

  return (
    <div style={{ display: 'flex', gap: 10, height: '100%', overflowX: 'auto', alignItems: 'stretch' }}>
      {projSnap.project.tracks.map((track) => {
        const meter = telemetry.trackMeters.find((m) => m.trackId === track.id);
        const pctL = linToMeterPct(meter?.peakL ?? 0);
        const pctR = linToMeterPct(meter?.peakR ?? 0);

        return (
          <div
            key={track.id}
            onClick={() => projectStore.selectTrack(track.id)}
            style={{
              width: complexity === 'simple' ? 92 : 112,
              flexShrink: 0,
              padding: 8,
              borderRadius: 12,
              background:
                projSnap.selectedTrackId === track.id
                  ? 'var(--vb-surface-elevated)'
                  : 'var(--vb-surface-muted)',
              border: `1px solid ${
                projSnap.selectedTrackId === track.id ? 'var(--vb-accent-primary)' : 'var(--vb-border)'
              }`,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 6
            }}
          >
            <div
              style={{
                fontSize: 11.5,
                fontWeight: 700,
                width: '100%',
                textAlign: 'center',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                borderBottom: `2px solid ${track.color}`,
                paddingBottom: 3
              }}
            >
              {track.name}
            </div>

            <div style={{ display: 'flex', gap: 4 }}>
              <button
                className="vb-btn"
                style={{
                  padding: '2px 6px',
                  fontSize: 10.5,
                  background: track.mute ? 'var(--vb-warning)' : undefined,
                  color: track.mute ? '#fff' : undefined
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  projectStore.updateTrack(track.id, { mute: !track.mute }, true);
                }}
              >
                M
              </button>
              <button
                className="vb-btn"
                style={{
                  padding: '2px 6px',
                  fontSize: 10.5,
                  background: track.solo ? 'var(--vb-accent-primary)' : undefined,
                  color: track.solo ? '#fff' : undefined
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  projectStore.updateTrack(track.id, { solo: !track.solo }, true);
                }}
              >
                S
              </button>
            </div>

            {/* Pan */}
            {complexity !== 'simple' && (
              <label style={{ width: '100%', fontSize: 10.5, textAlign: 'center' }}>
                Pan {track.pan === 0 ? 'C' : track.pan < 0 ? `L${Math.round(-track.pan * 100)}` : `R${Math.round(track.pan * 100)}`}
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.05}
                  value={track.pan}
                  onChange={(e) => projectStore.updateTrack(track.id, { pan: Number(e.target.value) }, false)}
                  style={{ width: '100%' }}
                />
              </label>
            )}

            {/* Fader + Live Stereo Meter */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minHeight: 70 }}>
              <input
                type="range"
                min={-60}
                max={12}
                step={0.5}
                value={track.volumeDb}
                onChange={(e) =>
                  projectStore.updateTrack(track.id, { volumeDb: Number(e.target.value) }, false)
                }
                style={{
                  writingMode: 'vertical-lr',
                  direction: 'rtl',
                  height: '100%',
                  minHeight: 65
                }}
              />

              <div style={{ display: 'flex', gap: 3, height: '100%', minHeight: 65, alignItems: 'flex-end' }}>
                {[pctL, pctR].map((pct, idx) => (
                  <div
                    key={idx}
                    style={{
                      width: 7,
                      height: '100%',
                      background: 'var(--vb-timeline-bg)',
                      borderRadius: 4,
                      overflow: 'hidden',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'flex-end',
                      border: '1px solid var(--vb-border)'
                    }}
                  >
                    <div
                      style={{
                        width: '100%',
                        height: `${pct}%`,
                        background:
                          pct > 95
                            ? 'var(--vb-meter-red)'
                            : pct > 78
                            ? 'var(--vb-meter-yellow)'
                            : 'var(--vb-meter-green)',
                        transition: 'height 40ms linear'
                      }}
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* Aux Sends & Quick Volume Automation */}
            {complexity !== 'simple' && (
              <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 2, fontSize: 9.5 }}>
                <label title="Aux Reverb Send">
                  Rev {Math.round((track.sendReverb ?? 0) * 100)}%
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={track.sendReverb ?? 0}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) =>
                      projectStore.setTrackSends(track.id, { sendReverb: Number(e.target.value) }, false)
                    }
                    style={{ width: '100%' }}
                  />
                </label>
                <label title="Aux Delay Send">
                  Dly {Math.round((track.sendDelay ?? 0) * 100)}%
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={track.sendDelay ?? 0}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) =>
                      projectStore.setTrackSends(track.id, { sendDelay: Number(e.target.value) }, false)
                    }
                    style={{ width: '100%' }}
                  />
                </label>
                <button
                  className="vb-btn"
                  style={{ padding: '1px 4px', fontSize: 9.5 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    const sr = projSnap.project.sampleRate || 48000;
                    const cur = track.automation.find((a) => a.param === 'volumeDb');
                    if (!cur) {
                      projectStore.setTrackAutomation(track.id, {
                        param: 'volumeDb',
                        points: [
                          { samplePos: 0, value: -18 },
                          { samplePos: sr * 2, value: track.volumeDb }
                        ]
                      });
                    } else if (cur.points[0]?.value < 0 && cur.points[cur.points.length - 1]?.value >= -3) {
                      projectStore.setTrackAutomation(track.id, {
                        param: 'volumeDb',
                        points: [
                          { samplePos: 0, value: track.volumeDb },
                          { samplePos: sr * 4, value: -24 }
                        ]
                      });
                    } else {
                      projectStore.setTrackAutomation(track.id, { param: 'volumeDb', points: [] });
                    }
                  }}
                  title="Cycle Volume Automation: Fade-In -> Fade-Out -> Off"
                >
                  {track.automation.some((a) => a.param === 'volumeDb') ? 'Vol Auto: ON' : 'Vol Auto'}
                </button>
              </div>
            )}

            <div style={{ fontSize: 11, fontFamily: 'Consolas, monospace', color: 'var(--vb-text-secondary)' }}>
              {track.volumeDb.toFixed(1)} dB
            </div>
          </div>
        );
      })}
    </div>
  );
};
