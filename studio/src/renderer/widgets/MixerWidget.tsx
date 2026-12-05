import React, { useEffect, useState } from 'react';
import { Headphones } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import type { EngineTelemetryPayload } from '../../shared/ipcTypes';
import { projectStore } from '../stores/projectStore';
import { telemetryStore } from '../stores/telemetryStore';

function linToMeterPct(lin: number): number {
  if (!Number.isFinite(lin) || lin <= 1e-5) return 0;
  const db = 20 * Math.log10(lin);
  return Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
}

export const MixerWidget: React.FC<WidgetProps> = ({ complexity, linkedTrackId }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());

  useEffect(() => projectStore.subscribe(setProjSnap), []);
  useEffect(() => telemetryStore.subscribe(setTelemetry), []);

  const visibleTracks =
    linkedTrackId != null
      ? projSnap.project.tracks.filter((t) => t.id === linkedTrackId)
      : projSnap.project.tracks;

  const beginSliderEdit = () => projectStore.pushUndoCheckpoint();

  return (
    <div
      className="vb-scroll"
      style={{ display: 'flex', gap: 8, height: '100%', overflowX: 'auto', overflowY: 'auto', alignItems: 'flex-start' }}
    >
      {visibleTracks.map((track) => {
        const meter = telemetry.trackMeters.find((m) => m.trackId === track.id);
        const pctL = linToMeterPct(meter?.peakL ?? 0);
        const pctR = linToMeterPct(meter?.peakR ?? 0);
        const rmsL = linToMeterPct(meter?.rmsL ?? 0);
        const rmsR = linToMeterPct(meter?.rmsR ?? 0);
        const volLane = track.automation.find((a) => a.param === 'volumeDb');
        const autoState: 'off' | 'fade_in' | 'fade_out' = !volLane || volLane.points.length < 2
          ? 'off'
          : volLane.points[volLane.points.length - 1].value > volLane.points[0].value
          ? 'fade_in'
          : 'fade_out';

        return (
          <div
            key={track.id}
            onClick={() => projectStore.selectTrack(track.id)}
            style={{
              width: complexity === 'simple' ? 92 : 122,
              flexShrink: 0,
              minHeight: '100%',
              padding: '6px 7px',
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
              gap: 4
            }}
          >
            <div
              title={track.name}
              style={{
                fontSize: 11.5,
                fontWeight: 700,
                lineHeight: 1.25,
                width: '100%',
                flexShrink: 0,
                textAlign: 'center',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                borderBottom: `2px solid ${track.color}`,
                paddingBottom: 2
              }}
            >
              {track.name}
            </div>

            <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap', justifyContent: 'center', flexShrink: 0 }}>
              <button
                className="vb-btn"
                title="Mute track"
                style={{
                  padding: '2px 5px',
                  fontSize: 10,
                  background: track.mute ? 'var(--vb-warning)' : undefined,
                  color: track.mute ? 'var(--vb-on-accent-text)' : undefined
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
                title="Solo track"
                style={{
                  padding: '2px 5px',
                  fontSize: 10,
                  background: track.solo ? 'var(--vb-accent-primary)' : undefined,
                  color: track.solo ? 'var(--vb-on-accent-text)' : undefined
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  projectStore.updateTrack(track.id, { solo: !track.solo }, true);
                }}
              >
                S
              </button>
              {!track.isReference && (
                <>
                  <button
                    className="vb-btn"
                    title="Arm track for recording"
                    style={{
                      padding: '2px 5px',
                      fontSize: 10,
                      background: track.armed ? 'var(--vb-record)' : undefined,
                      color: track.armed ? '#fff' : undefined
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      projectStore.updateTrack(track.id, { armed: !track.armed }, true);
                    }}
                  >
                    R
                  </button>
                  {complexity !== 'simple' && (
                    <button
                      className="vb-btn"
                      title="Toggle live input monitoring"
                      style={{
                        padding: '2px 4px',
                        fontSize: 10,
                        background: track.monitorInput ? 'var(--vb-accent-secondary)' : undefined,
                        color: track.monitorInput ? 'var(--vb-on-accent-text)' : undefined
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        projectStore.updateTrack(track.id, { monitorInput: !track.monitorInput }, true);
                      }}
                    >
                      <Headphones size={10} />
                    </button>
                  )}
                </>
              )}
            </div>

            {/* Pan */}
            {complexity !== 'simple' && (
              <label style={{ width: '100%', fontSize: 10, textAlign: 'center', flexShrink: 0 }}>
                Pan {track.pan === 0 ? 'C' : track.pan < 0 ? `L${Math.round(-track.pan * 100)}` : `R${Math.round(track.pan * 100)}`}
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.05}
                  value={track.pan}
                  onPointerDown={beginSliderEdit}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => projectStore.updateTrack(track.id, { pan: Number(e.target.value) }, false)}
                  style={{ width: '100%' }}
                />
              </label>
            )}

            {/* Vertical Fader + Live Stereo Peak/RMS Meter */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, height: 64, flexShrink: 0 }}>
              <input
                type="range"
                aria-label={`${track.name} volume`}
                min={-60}
                max={12}
                step={0.5}
                value={track.volumeDb}
                onPointerDown={beginSliderEdit}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) =>
                  projectStore.updateTrack(track.id, { volumeDb: Number(e.target.value) }, false)
                }
                style={{
                  writingMode: 'vertical-lr',
                  direction: 'rtl',
                  width: 22,
                  height: 60
                }}
              />

              <div style={{ display: 'flex', gap: 3, height: 60, alignItems: 'flex-end' }}>
                {[
                  { peak: pctL, rms: rmsL },
                  { peak: pctR, rms: rmsR }
                ].map((ch, idx) => (
                  <div
                    key={idx}
                    style={{
                      position: 'relative',
                      width: 8,
                      height: '100%',
                      background: 'var(--vb-timeline-bg)',
                      borderRadius: 4,
                      overflow: 'hidden',
                      border: '1px solid var(--vb-border)'
                    }}
                  >
                    {/* Peak translucent layer */}
                    <div
                      style={{
                        position: 'absolute',
                        bottom: 0,
                        left: 0,
                        right: 0,
                        height: `${ch.peak}%`,
                        opacity: 0.48,
                        background:
                          ch.peak > 95
                            ? 'var(--vb-meter-red)'
                            : ch.peak > 78
                            ? 'var(--vb-meter-yellow)'
                            : 'var(--vb-meter-green)',
                        transition: 'height 40ms linear'
                      }}
                    />
                    {/* RMS solid core */}
                    <div
                      style={{
                        position: 'absolute',
                        bottom: 0,
                        left: 0,
                        right: 0,
                        height: `${ch.rms}%`,
                        background:
                          ch.peak > 95
                            ? 'var(--vb-meter-red)'
                            : ch.rms > 78
                            ? 'var(--vb-meter-yellow)'
                            : 'var(--vb-meter-green)',
                        transition: 'height 60ms linear'
                      }}
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* Aux Sends & Quick Volume Automation */}
            {complexity === 'advanced' && !track.isReference && (
              <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 2, fontSize: 9.5, flexShrink: 0 }}>
                <label title="Aux Reverb Send">
                  Rev {Math.round((track.sendReverb ?? 0) * 100)}%
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={track.sendReverb ?? 0}
                    onPointerDown={beginSliderEdit}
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
                    onPointerDown={beginSliderEdit}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) =>
                      projectStore.setTrackSends(track.id, { sendDelay: Number(e.target.value) }, false)
                    }
                    style={{ width: '100%' }}
                  />
                </label>
                <button
                  className="vb-btn"
                  style={{ padding: '2px 4px', fontSize: 9.5 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    const sr = projSnap.project.sampleRate || 48000;
                    const firstStart =
                      track.clips.length > 0
                        ? Math.min(...track.clips.map((c) => c.timelineStartSamples))
                        : 0;
                    const lastEnd =
                      track.clips.length > 0
                        ? Math.max(...track.clips.map((c) => c.timelineStartSamples + c.durationSamples))
                        : sr * 4;
                    const fadeLen = Math.max(sr, Math.min(sr * 2, Math.floor((lastEnd - firstStart) / 2)));

                    if (autoState === 'off') {
                      const low = Math.min(-18, track.volumeDb - 18);
                      projectStore.setTrackAutomation(track.id, {
                        param: 'volumeDb',
                        points: [
                          { samplePos: firstStart, value: low },
                          { samplePos: firstStart + fadeLen, value: track.volumeDb }
                        ]
                      });
                    } else if (autoState === 'fade_in') {
                      const low = Math.min(-24, track.volumeDb - 24);
                      const outStart = Math.max(firstStart, lastEnd - fadeLen);
                      projectStore.setTrackAutomation(track.id, {
                        param: 'volumeDb',
                        points: [
                          { samplePos: outStart, value: track.volumeDb },
                          { samplePos: Math.max(outStart + sr / 2, lastEnd), value: low }
                        ]
                      });
                    } else {
                      projectStore.setTrackAutomation(track.id, { param: 'volumeDb', points: [] });
                    }
                  }}
                  title="Cycle Volume Automation: Fade-In -> Fade-Out -> Off"
                >
                  {autoState === 'off'
                    ? 'Vol Auto: Off'
                    : autoState === 'fade_in'
                    ? 'Auto: Fade In'
                    : 'Auto: Fade Out'}
                </button>
              </div>
            )}

            <div
              style={{
                fontSize: 10.5,
                flexShrink: 0,
                fontFamily: 'Consolas, monospace',
                fontVariantNumeric: 'tabular-nums',
                color: 'var(--vb-text-secondary)'
              }}
            >
              {(Number.isFinite(track.volumeDb) ? track.volumeDb : 0).toFixed(1)} dB
            </div>
          </div>
        );
      })}
    </div>
  );
};
