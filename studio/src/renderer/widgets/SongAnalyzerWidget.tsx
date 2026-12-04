import React, { useEffect, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, Sparkles } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';

interface SongDiagnostics {
  estimatedBpm: number;
  detectedKeyRoot: number;
  detectedIsMinor: boolean;
  integratedLufs: number;
  maxShortTermLufs: number;
  truePeakDb: number;
  crestFactorDb: number;
  stereoCorrelation: number;
  bandSubDb: number;
  bandLowMidDb: number;
  bandHighMidDb: number;
  bandAirDb: number;
  hum5060RatioDb: number;
  sibilanceRatioDb: number;
  clippingSamples: number;
  suggestedMasterPreset: string;
  warnings: string[];
}

const KEYS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const SongAnalyzerWidget: React.FC<WidgetProps> = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [report, setReport] = useState<SongDiagnostics | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const track =
    projSnap.project.tracks.find((t) => t.id === projSnap.selectedTrackId) ??
    projSnap.project.tracks[0];
  const clip =
    track?.clips.find((c) => c.id === projSnap.selectedClipId) ?? track?.clips[0] ?? null;

  const analyzeClip = async () => {
    if (!window.vbApi || !clip) return;
    setBusy(true);
    setError(null);
    try {
      const res = (await window.vbApi.engineCall('audio.analyzeSong', {
        sourceId: clip.sourceId
      })) as SongDiagnostics;
      setReport(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Song analysis failed.');
    } finally {
      setBusy(false);
    }
  };

  const analyzeFullMix = async () => {
    if (!window.vbApi) return;
    setBusy(true);
    setError(null);
    try {
      const res = (await window.vbApi.engineCall('audio.measureMixLoudness')) as SongDiagnostics;
      setReport(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Full mix analysis failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', fontSize: 12 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button className="vb-btn vb-btn-primary" disabled={!clip || busy} onClick={() => void analyzeClip()}>
          <Activity size={13} /> Analyze Selected Clip
        </button>
        <button className="vb-btn" disabled={busy} onClick={() => void analyzeFullMix()}>
          Measure Full Mix Loudness
        </button>
      </div>

      {error && <div style={{ color: 'var(--vb-warning)', fontSize: 11.5 }}>{error}</div>}

      {report && (
        <div className="vb-scroll" style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 1fr)',
              gap: 6,
              padding: 8,
              borderRadius: 10,
              background: 'var(--vb-surface-muted)',
              border: '1px solid var(--vb-border)',
              fontFamily: 'Consolas, monospace',
              fontSize: 11.5
            }}
          >
            <div>
              <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>Tempo & Key</div>
              <strong>
                {report.estimatedBpm.toFixed(1)} BPM · {KEYS[report.detectedKeyRoot]}{' '}
                {report.detectedIsMinor ? 'Min' : 'Maj'}
              </strong>
            </div>
            <div>
              <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>Integrated LUFS</div>
              <strong>{report.integratedLufs.toFixed(1)} LUFS</strong>
            </div>
            <div>
              <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>True Peak / Crest</div>
              <strong>
                {report.truePeakDb.toFixed(1)} dBTP ({report.crestFactorDb.toFixed(1)} dB)
              </strong>
            </div>
            <div>
              <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>Phase Corr</div>
              <strong>{report.stereoCorrelation.toFixed(2)}</strong>
            </div>
            <div>
              <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>Hum 50/60 Hz</div>
              <strong>{report.hum5060RatioDb.toFixed(1)} dB</strong>
            </div>
            <div>
              <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>Clipping Samples</div>
              <strong>{report.clippingSamples}</strong>
            </div>
          </div>

          <div
            style={{
              padding: 8,
              borderRadius: 10,
              background: 'var(--vb-surface-muted)',
              border: '1px solid var(--vb-border)',
              fontSize: 11
            }}
          >
            <div style={{ fontWeight: 700, marginBottom: 4 }}>4-Band Spectral Balance</div>
            <div>
              Sub (20–120 Hz): {report.bandSubDb.toFixed(1)} dB · Low-Mid: {report.bandLowMidDb.toFixed(1)} dB ·
              High-Mid: {report.bandHighMidDb.toFixed(1)} dB · Air: {report.bandAirDb.toFixed(1)} dB
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 11.5 }}>
              Suggested Mastering Preset: <strong>{report.suggestedMasterPreset}</strong>
            </span>
            <button
              className="vb-btn vb-btn-primary"
              onClick={() => projectStore.applyMasteringPreset(report.suggestedMasterPreset)}
            >
              <Sparkles size={12} /> Apply Master Preset
            </button>
          </div>

          {report.warnings.length === 0 ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--vb-success)', fontSize: 11.5 }}>
              <CheckCircle2 size={14} /> No hum, clipping, or phase issues detected.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {report.warnings.map((w, i) => (
                <div
                  key={i}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: 6,
                    borderRadius: 8,
                    background: 'var(--vb-surface-muted)',
                    color: 'var(--vb-warning)',
                    fontSize: 11.5
                  }}
                >
                  <AlertTriangle size={13} /> {w}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
