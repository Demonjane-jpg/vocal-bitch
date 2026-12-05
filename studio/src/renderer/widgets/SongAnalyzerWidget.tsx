import React, { useEffect, useRef, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, Sparkles } from 'lucide-react';
import { MASTERING_PRESETS } from '../../shared/projectTypes';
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

function fmt(v: unknown, digits = 1): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : 'N/A';
}

export const SongAnalyzerWidget: React.FC<WidgetProps> = ({ linkedTrackId }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [report, setReport] = useState<SongDiagnostics | null>(null);
  const [analyzedTarget, setAnalyzedTarget] = useState<string | null>(null);
  const [busyMode, setBusyMode] = useState<'clip' | 'mix' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const reqIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const unsub = projectStore.subscribe(setProjSnap);
    return () => {
      mountedRef.current = false;
      unsub();
    };
  }, []);

  const targetTrackId = linkedTrackId ?? projSnap.selectedTrackId;
  const track =
    projSnap.project.tracks.find((t) => t.id === targetTrackId) ??
    projSnap.project.tracks[0];
  const clip =
    track?.clips.find((c) => c.id === projSnap.selectedClipId) ?? track?.clips[0] ?? null;

  const analyzeClip = async () => {
    if (!window.vbApi || !clip) return;
    const reqId = ++reqIdRef.current;
    const clipLabel = `Clip: ${clip.name}`;
    setBusyMode('clip');
    setError(null);
    setNotice(null);
    try {
      const res = (await window.vbApi.engineCall('audio.analyzeSong', {
        sourceId: clip.sourceId
      })) as SongDiagnostics;
      if (!mountedRef.current || reqId !== reqIdRef.current) return;
      setReport(res);
      setAnalyzedTarget(clipLabel);
    } catch (e) {
      if (!mountedRef.current || reqId !== reqIdRef.current) return;
      setError(e instanceof Error ? e.message : 'Song analysis failed.');
    } finally {
      if (mountedRef.current && reqId === reqIdRef.current) {
        setBusyMode(null);
      }
    }
  };

  const analyzeFullMix = async () => {
    if (!window.vbApi) return;
    const reqId = ++reqIdRef.current;
    setBusyMode('mix');
    setError(null);
    setNotice(null);
    try {
      const res = (await window.vbApi.engineCall('audio.measureMixLoudness')) as SongDiagnostics;
      if (!mountedRef.current || reqId !== reqIdRef.current) return;
      setReport(res);
      setAnalyzedTarget('Full Mix (Master Output)');
    } catch (e) {
      if (!mountedRef.current || reqId !== reqIdRef.current) return;
      setError(e instanceof Error ? e.message : 'Full mix analysis failed.');
    } finally {
      if (mountedRef.current && reqId === reqIdRef.current) {
        setBusyMode(null);
      }
    }
  };

  const busy = busyMode !== null;
  const warnings = Array.isArray(report?.warnings) ? report.warnings : [];
  const rawKey =
    typeof report?.detectedKeyRoot === 'number' && Number.isFinite(report.detectedKeyRoot)
      ? Math.round(report.detectedKeyRoot)
      : null;
  const keyName = rawKey !== null ? KEYS[((rawKey % 12) + 12) % 12] : 'N/A';
  const suggestedPreset = report
    ? MASTERING_PRESETS.find((p) => p.id === report.suggestedMasterPreset) ?? null
    : null;
  const clipCount =
    typeof report?.clippingSamples === 'number' && Number.isFinite(report.clippingSamples)
      ? Math.round(report.clippingSamples)
      : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', minWidth: 0, fontSize: 12 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <button className="vb-btn vb-btn-primary" disabled={!clip || busy} onClick={() => void analyzeClip()}>
          <Activity size={13} /> {busyMode === 'clip' ? 'Analyzing...' : 'Analyze Selected Clip'}
        </button>
        <button className="vb-btn" disabled={busy} onClick={() => void analyzeFullMix()}>
          {busyMode === 'mix' ? 'Measuring...' : 'Measure Full Mix Loudness'}
        </button>
      </div>

      <div style={{ fontSize: 11, color: 'var(--vb-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        Active Clip: <strong>{clip ? clip.name : 'None'}</strong>
        {analyzedTarget ? ` · Report: ${analyzedTarget}` : ''}
      </div>

      {error && <div style={{ color: 'var(--vb-danger)', fontSize: 11.5 }}>{error}</div>}
      {notice && <div style={{ color: 'var(--vb-success)', fontSize: 11.5 }}>{notice}</div>}

      {report && (
        <div className="vb-scroll" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(115px, 1fr))',
              gap: 6,
              padding: 8,
              borderRadius: 10,
              background: 'var(--vb-surface-muted)',
              border: '1px solid var(--vb-border)',
              fontFamily: 'Consolas, monospace',
              fontVariantNumeric: 'tabular-nums',
              fontSize: 11.5
            }}
          >
            <div>
              <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>Tempo & Key</div>
              <strong>
                {fmt(report.estimatedBpm, 1)} BPM · {keyName}{' '}
                {rawKey !== null ? (report.detectedIsMinor ? 'Min' : 'Maj') : ''}
              </strong>
            </div>
            <div>
              <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>Integrated LUFS</div>
              <strong>{fmt(report.integratedLufs, 1)} LUFS</strong>
            </div>
            <div>
              <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>Max Short-Term</div>
              <strong>{fmt(report.maxShortTermLufs, 1)} LUFS</strong>
            </div>
            <div>
              <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>True Peak / Crest</div>
              <strong>
                {fmt(report.truePeakDb, 1)} dBTP ({fmt(report.crestFactorDb, 1)} dB)
              </strong>
            </div>
            <div>
              <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>Phase Corr</div>
              <strong>{fmt(report.stereoCorrelation, 2)}</strong>
            </div>
            <div>
              <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>Hum 50/60 Hz</div>
              <strong>{fmt(report.hum5060RatioDb, 1)} dB</strong>
            </div>
            <div>
              <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>Sibilance Ratio</div>
              <strong>{fmt(report.sibilanceRatioDb, 1)} dB</strong>
            </div>
            <div>
              <div style={{ color: 'var(--vb-text-muted)', fontSize: 10 }}>Clipping Samples</div>
              <strong style={{ color: clipCount > 0 ? 'var(--vb-danger)' : undefined }}>{clipCount}</strong>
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
              Sub (20–120 Hz): {fmt(report.bandSubDb, 1)} dB · Low-Mid: {fmt(report.bandLowMidDb, 1)} dB ·
              High-Mid: {fmt(report.bandHighMidDb, 1)} dB · Air: {fmt(report.bandAirDb, 1)} dB
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
            <span style={{ fontSize: 11.5 }}>
              Suggested Mastering Preset:{' '}
              <strong>{suggestedPreset?.name ?? (report.suggestedMasterPreset || 'None')}</strong>
            </span>
            <button
              className="vb-btn vb-btn-primary"
              disabled={!suggestedPreset}
              onClick={() => {
                if (!suggestedPreset) return;
                projectStore.applyMasteringPreset(suggestedPreset.id);
                setNotice(`Applied mastering preset '${suggestedPreset.name}'.`);
              }}
            >
              <Sparkles size={12} /> Apply Master Preset
            </button>
          </div>

          {warnings.length === 0 ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--vb-success)', fontSize: 11.5 }}>
              <CheckCircle2 size={14} /> No hum, clipping, or phase issues detected.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {warnings.map((w, i) => (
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
                  <AlertTriangle size={13} style={{ flexShrink: 0 }} /> <span>{w}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
