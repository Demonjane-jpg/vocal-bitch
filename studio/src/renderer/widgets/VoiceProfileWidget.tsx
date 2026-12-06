import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AudioWaveform, RefreshCw, ShieldCheck, Sparkles, Trash2, UserPlus, Users } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';

interface VoiceProfile {
  id: string;
  name: string;
  style_variant: string;
  consent_confirmed: boolean;
  reference_wav_path?: string;
  acoustic_summary?: {
    duration_sec?: number;
    median_f0_hz?: number | null;
    midi_range?: string | null;
    snr_estimate_db?: number;
    warnings?: string[];
  };
}

interface SyntheticVocalist {
  id: string;
  name: string;
  character: string;
  register: string;
  description?: string;
  techniques?: string[];
}

interface StatusMsg {
  text: string;
  tone: 'info' | 'success' | 'warning' | 'error';
}

function fmtNum(v: unknown, digits = 1): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : 'N/A';
}

export const VoiceProfileWidget: React.FC<WidgetProps> = ({ linkedTrackId }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [profiles, setProfiles] = useState<VoiceProfile[]>([]);
  const [vocalists, setVocalists] = useState<SyntheticVocalist[]>([]);
  const [name, setName] = useState('');
  const [variant, setVariant] = useState('natural');
  const [consent, setConsent] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [convertTargetId, setConvertTargetId] = useState('');
  const [pitchShift, setPitchShift] = useState(0);
  const [convertAck, setConvertAck] = useState(false);
  const [status, setStatus] = useState<StatusMsg | null>(null);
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
  const selectedTrack =
    projSnap.project.tracks.find((t) => t.id === targetTrackId) ??
    projSnap.project.tracks[0];
  const selectedClip =
    selectedTrack?.clips.find((c) => c.id === projSnap.selectedClipId) ??
    selectedTrack?.clips[0] ??
    null;
  const selectedAsset = selectedClip ? projSnap.project.assets[selectedClip.sourceId] ?? null : null;

  const refresh = useCallback(async (showFeedback = false) => {
    if (!window.vbApi) return;
    setBusyKey('refresh');
    try {
      const [pRes, vRes] = (await Promise.all([
        window.vbApi.aiRequest('GET', '/voice-profiles'),
        window.vbApi.aiRequest('GET', '/synthetic-vocalists')
      ])) as [{ profiles?: VoiceProfile[] }, { vocalists?: SyntheticVocalist[] }];
      if (!mountedRef.current) return;
      const pList = Array.isArray(pRes?.profiles) ? pRes.profiles : [];
      const vList = Array.isArray(vRes?.vocalists) ? vRes.vocalists : [];
      setProfiles(pList);
      setVocalists(vList);
      setConvertTargetId((curr) => {
        if (curr && (pList.some((p) => p.id === curr) || vList.some((v) => v.id === curr))) return curr;
        return pList[0]?.id ?? vList[0]?.id ?? '';
      });
      if (showFeedback) {
        setStatus({ text: `Loaded ${pList.length} profile(s) and ${vList.length} synthetic vocalist(s).`, tone: 'info' });
      }
    } catch (e) {
      if (!mountedRef.current) return;
      setStatus({ text: e instanceof Error ? e.message : 'AI worker offline.', tone: 'error' });
    } finally {
      if (mountedRef.current) setBusyKey((k) => (k === 'refresh' ? null : k));
    }
  }, []);

  useEffect(() => {
    void refresh(false);
  }, [refresh]);

  const createProfile = async () => {
    if (!window.vbApi || !name.trim() || !consent || busyKey) return;
    const trimmed = name.trim();
    setBusyKey('create');
    setStatus(null);
    try {
      await window.vbApi.aiRequest('POST', '/voice-profiles', {
        name: trimmed,
        style_variant: variant,
        consent_confirmed: true,
        owner_declaration: 'I am the vocal owner or have explicit written authorization.'
      });
      if (!mountedRef.current) return;
      setName('');
      setConsent(false); // Require explicit per-profile consent attestation
      setStatus({ text: `Created voice profile '${trimmed}'.`, tone: 'success' });
      await refresh(false);
    } catch (e) {
      if (!mountedRef.current) return;
      setStatus({
        text: e instanceof Error ? e.message : 'Failed to create voice profile.',
        tone: 'error'
      });
    } finally {
      if (mountedRef.current) setBusyKey(null);
    }
  };

  const analyzeSelectedClip = async (profileId: string) => {
    if (!window.vbApi || !selectedAsset?.absolutePath || busyKey) return;
    setBusyKey(`analyze:${profileId}`);
    setStatus({ text: `Profiling acoustic F0 & SNR from '${selectedAsset.name}'...`, tone: 'info' });
    try {
      await window.vbApi.aiRequest(
        'POST',
        `/voice-profiles/${encodeURIComponent(profileId)}/analyze-reference`,
        { wav_path: selectedAsset.absolutePath }
      );
      if (!mountedRef.current) return;
      setStatus({
        text: `Profiled acoustic F0 & SNR from '${selectedAsset.name}'.`,
        tone: 'success'
      });
      await refresh(false);
    } catch (e) {
      if (!mountedRef.current) return;
      setStatus({
        text: e instanceof Error ? e.message : 'Failed to analyze reference clip.',
        tone: 'error'
      });
    } finally {
      if (mountedRef.current) setBusyKey(null);
    }
  };

  const deleteProfile = async (profileId: string, profileName: string) => {
    if (!window.vbApi || busyKey) return;
    setBusyKey(`delete:${profileId}`);
    setConfirmDeleteId(null);
    setStatus(null);
    try {
      await window.vbApi.aiRequest('DELETE', `/voice-profiles/${encodeURIComponent(profileId)}`);
      if (!mountedRef.current) return;
      setStatus({ text: `Deleted voice profile '${profileName}'.`, tone: 'info' });
      await refresh(false);
    } catch (e) {
      if (!mountedRef.current) return;
      setStatus({
        text: e instanceof Error ? e.message : 'Failed to delete voice profile.',
        tone: 'error'
      });
    } finally {
      if (mountedRef.current) setBusyKey(null);
    }
  };

  const runCharacterTransform = async () => {
    if (!window.vbApi || !selectedAsset?.absolutePath || !selectedClip || !convertTargetId || busyKey) return;
    setBusyKey('transform');
    setStatus({ text: 'Applying local acoustic formant & character transform...', tone: 'info' });
    try {
      const snap = projectStore.getSnapshot();
      const target = window.vbApi.prepareDerivedAudioPath
        ? await window.vbApi.prepareDerivedAudioPath(snap.projectDir, 'renders', `voice_${convertTargetId}`, 'wav')
        : await window.vbApi.prepareRecordingPath(snap.projectDir, `voice_${convertTargetId}`);

      const res = (await window.vbApi.aiRequest('POST', '/voice-profiles/transform', {
        source_wav_path: selectedAsset.absolutePath,
        target_id: convertTargetId,
        output_path: target.filePath,
        pitch_shift_semitones: Math.max(-24, Math.min(24, Math.round(pitchShift)))
      })) as {
        accepted?: boolean;
        output_path?: string;
        target_name?: string;
        formant_shift_semitones?: number;
        sample_rate?: number;
        frame_count?: number;
        message?: string;
      };
      if (!mountedRef.current) return;
      if (!res?.accepted || !res.output_path) {
        setStatus({ text: res?.message || 'Voice character transform failed.', tone: 'warning' });
        return;
      }
      const loaded = (await window.vbApi.engineCall('audio.loadSource', {
        sourceId: target.sourceId,
        filePath: res.output_path
      })) as { frameCount?: number; originalSampleRate?: number } | null;
      const freshSr = projectStore.getSnapshot().project.sampleRate || 48000;
      const label = `${selectedClip.name} → ${res.target_name || convertTargetId}`;
      projectStore.addTrackWithAssetAndClip(
        label,
        'lead_vocal',
        {
          sourceId: target.sourceId,
          name: label,
          relativePath: target.relativePath,
          absolutePath: res.output_path,
          sampleRate: freshSr,
          originalSampleRate: loaded?.originalSampleRate || res.sample_rate || freshSr,
          frameCount: Math.max(1, Math.round(loaded?.frameCount || res.frame_count || selectedAsset.frameCount)),
          isOriginalRecording: false,
          createdAt: new Date().toISOString()
        },
        selectedClip.timelineStartSamples,
        label,
        { armed: false }
      );
      setStatus({
        text: `Added '${label}' (formant ${(res.formant_shift_semitones ?? 0) >= 0 ? '+' : ''}${res.formant_shift_semitones ?? 0} st, local DSP character transform).`,
        tone: 'success'
      });
    } catch (e) {
      if (!mountedRef.current) return;
      setStatus({ text: e instanceof Error ? e.message : 'Character transform failed.', tone: 'error' });
    } finally {
      if (mountedRef.current) setBusyKey(null);
    }
  };

  const submitConversion = async () => {
    if (!window.vbApi || !selectedAsset?.absolutePath || !convertTargetId || busyKey) return;
    setBusyKey('convert');
    setStatus({ text: 'Submitting voice conversion request...', tone: 'info' });
    try {
      const res = (await window.vbApi.aiRequest('POST', '/voice-profiles/convert', {
        source_wav_path: selectedAsset.absolutePath,
        target_id: convertTargetId,
        model_id: 'seed-vc-singing',
        pitch_shift_semitones: Math.max(-24, Math.min(24, Math.round(pitchShift))),
        acknowledge_non_commercial: convertAck
      })) as { accepted?: boolean; status?: string; job_id?: string; message?: string };
      if (!mountedRef.current) return;
      if (res?.accepted) {
        setStatus({
          text: res.message || `Voice conversion queued${res.job_id ? ` (Job ${res.job_id})` : ''}.`,
          tone: 'success'
        });
      } else {
        setStatus({
          text: res?.message || `Conversion status: ${res?.status ?? 'not_accepted'}`,
          tone: 'warning'
        });
      }
    } catch (e) {
      if (!mountedRef.current) return;
      setStatus({
        text: e instanceof Error ? e.message : 'Voice conversion request failed.',
        tone: 'error'
      });
    } finally {
      if (mountedRef.current) setBusyKey(null);
    }
  };

  const anyBusy = busyKey !== null;
  const statusColor =
    status?.tone === 'error'
      ? 'var(--vb-danger)'
      : status?.tone === 'warning'
      ? 'var(--vb-warning)'
      : status?.tone === 'success'
      ? 'var(--vb-success)'
      : 'var(--vb-text-secondary)';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', minWidth: 0, fontSize: 12 }}>
      <div
        style={{
          padding: 8,
          borderRadius: 10,
          background: 'var(--vb-surface-muted)',
          border: '1px solid var(--vb-border)',
          display: 'flex',
          flexDirection: 'column',
          gap: 6
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
          <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 5 }}>
            <ShieldCheck size={14} style={{ color: 'var(--vb-accent-primary)', flexShrink: 0 }} /> Create Authorized Personal Voice Profile
          </div>
          <button
            className="vb-btn"
            disabled={anyBusy}
            onClick={() => void refresh(true)}
            title="Refresh profiles and synthetic vocalists from AI worker"
          >
            <RefreshCw size={12} /> Refresh
          </button>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <input
            className="vb-input"
            placeholder="Voice profile name (e.g. My Rock Voice)..."
            value={name}
            onChange={(e) => setName(e.target.value)}
            style={{ flex: 1, minWidth: 140 }}
          />
          <select className="vb-select" value={variant} onChange={(e) => setVariant(e.target.value)}>
            <option value="natural">Natural Singing</option>
            <option value="intimate">Soft &amp; Intimate</option>
            <option value="gothic">Gothic Singing</option>
            <option value="rock">Aggressive Rock</option>
            <option value="metal_harsh">Metal Screaming / Harsh</option>
          </select>
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          I confirm this is my own voice or I have explicit authorization (required).
        </label>
        <button
          className="vb-btn vb-btn-primary"
          disabled={anyBusy || !name.trim() || !consent}
          onClick={() => void createProfile()}
        >
          <UserPlus size={13} /> {busyKey === 'create' ? 'Creating...' : 'Create Voice Profile'}
        </button>
      </div>

      {status && (
        <div style={{ fontSize: 11.5, color: statusColor, overflowWrap: 'anywhere' }}>{status.text}</div>
      )}

      <div className="vb-scroll" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {/* Voice Conversion Panel (POST /voice-profiles/convert) */}
        <div
          style={{
            padding: 8,
            borderRadius: 9,
            background: 'var(--vb-surface-muted)',
            border: '1px solid var(--vb-border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
            fontSize: 11.5
          }}
        >
          <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 5 }}>
            <Sparkles size={13} style={{ color: 'var(--vb-accent-primary)' }} /> Convert Selected Vocal Clip
          </div>
          <div style={{ fontSize: 11, color: 'var(--vb-text-secondary)', overflowWrap: 'anywhere' }}>
            Source: <strong>{selectedAsset ? selectedAsset.name : 'Select a vocal clip in Timeline'}</strong>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <select
              className="vb-select"
              aria-label="Target voice profile or synthetic vocalist"
              value={convertTargetId}
              onChange={(e) => setConvertTargetId(e.target.value)}
              style={{ flex: 1, minWidth: 140 }}
            >
              {profiles.length === 0 && vocalists.length === 0 && (
                <option value="">No target voices loaded</option>
              )}
              {profiles.length > 0 && (
                <optgroup label="Personal Voice Profiles">
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.style_variant})
                    </option>
                  ))}
                </optgroup>
              )}
              {vocalists.length > 0 && (
                <optgroup label="Synthetic Vocalists">
                  {vocalists.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} ({v.register})
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
              Pitch: {pitchShift > 0 ? `+${pitchShift}` : pitchShift} st
              <input
                type="range"
                min={-12}
                max={12}
                step={1}
                value={pitchShift}
                onChange={(e) => setPitchShift(Number(e.target.value))}
                style={{ width: 80 }}
              />
            </label>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10.5 }}>
            <input
              type="checkbox"
              checked={convertAck}
              onChange={(e) => setConvertAck(e.target.checked)}
            />
            Acknowledge model license terms if non-commercial weights are selected.
          </label>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button
              className="vb-btn vb-btn-primary"
              disabled={anyBusy || !selectedAsset?.absolutePath || !convertTargetId}
              onClick={() => void runCharacterTransform()}
              title="Immediate offline formant, pitch, EQ & grit shaping matched to the chosen vocalist/profile (non-destructive)"
            >
              <Sparkles size={12} /> {busyKey === 'transform' ? 'Transforming...' : 'Transform Character (Instant DSP)'}
            </button>
            <button
              className="vb-btn"
              disabled={anyBusy || !selectedAsset?.absolutePath || !convertTargetId}
              onClick={() => void submitConversion()}
              title="Requires optional neural Seed-VC checkpoint & runtime"
            >
              {busyKey === 'convert' ? 'Submitting...' : 'Seed-VC Neural (Optional)'}
            </button>
          </div>
        </div>

        <div style={{ fontWeight: 700, marginTop: 2 }}>Personal Voice Profiles ({profiles.length})</div>
        {profiles.length === 0 && (
          <div style={{ color: 'var(--vb-text-muted)', fontSize: 11 }}>
            No personal voice profiles created yet.
          </div>
        )}
        {profiles.map((p) => {
          const summary = p.acoustic_summary;
          const warns = Array.isArray(summary?.warnings) ? summary!.warnings : [];
          const isAnalyzing = busyKey === `analyze:${p.id}`;
          const isConfirmingDel = confirmDeleteId === p.id;
          return (
            <div
              key={p.id}
              style={{
                padding: 7,
                borderRadius: 9,
                background: 'var(--vb-surface-muted)',
                border: '1px solid var(--vb-border)',
                fontSize: 11.5,
                display: 'flex',
                flexDirection: 'column',
                gap: 4
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  <strong>{p.name}</strong> ({p.style_variant})
                </span>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  <button
                    className="vb-btn"
                    disabled={anyBusy || !selectedAsset?.absolutePath}
                    onClick={() => void analyzeSelectedClip(p.id)}
                    title={
                      selectedAsset?.absolutePath
                        ? `Analyze '${selectedAsset.name}' for F0 & SNR`
                        : 'Select a vocal clip in the timeline first'
                    }
                  >
                    <AudioWaveform size={12} /> {isAnalyzing ? 'Analyzing...' : 'Analyze Clip'}
                  </button>
                  {isConfirmingDel ? (
                    <>
                      <button
                        className="vb-btn"
                        style={{ background: 'var(--vb-danger)', color: '#FFFFFF' }}
                        disabled={anyBusy}
                        onClick={() => void deleteProfile(p.id, p.name)}
                      >
                        Confirm
                      </button>
                      <button className="vb-btn" onClick={() => setConfirmDeleteId(null)}>
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      className="vb-btn-icon"
                      disabled={anyBusy}
                      onClick={() => setConfirmDeleteId(p.id)}
                      title="Delete voice profile"
                      aria-label={`Delete voice profile ${p.name}`}
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </div>
              </div>
              {summary && (
                <div style={{ color: 'var(--vb-text-secondary)', fontSize: 11, fontVariantNumeric: 'tabular-nums' }}>
                  {fmtNum(summary.duration_sec, 1)}s · Range {summary.midi_range ?? 'N/A'} · Median{' '}
                  {typeof summary.median_f0_hz === 'number' && Number.isFinite(summary.median_f0_hz)
                    ? `${summary.median_f0_hz.toFixed(1)} Hz`
                    : 'N/A'}{' '}
                  · SNR {fmtNum(summary.snr_estimate_db, 1)} dB
                  {warns.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 3 }}>
                      {warns.map((w, idx) => (
                        <div key={idx} style={{ color: 'var(--vb-warning)' }}>
                          • {w}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

        <div style={{ fontWeight: 700, marginTop: 4, display: 'flex', alignItems: 'center', gap: 5 }}>
          <Users size={13} /> Synthetic Vocalist Library ({vocalists.length})
        </div>
        {vocalists.map((v) => {
          const techs = Array.isArray(v.techniques) ? v.techniques : [];
          return (
            <div
              key={v.id}
              style={{
                padding: 6,
                borderRadius: 9,
                background: 'var(--vb-surface-muted)',
                border: '1px solid var(--vb-border)',
                fontSize: 11,
                display: 'flex',
                flexDirection: 'column',
                gap: 2
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 4 }}>
                <span>
                  <strong>{v.name}</strong> — {v.character} ({v.register})
                </span>
                <button
                  className="vb-btn"
                  style={{ padding: '2px 7px', fontSize: 10.5 }}
                  onClick={() => setConvertTargetId(v.id)}
                >
                  Select Target
                </button>
              </div>
              {v.description && <div style={{ color: 'var(--vb-text-secondary)' }}>{v.description}</div>}
              {techs.length > 0 && (
                <div style={{ color: 'var(--vb-text-muted)' }}>Techniques: {techs.join(', ')}</div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
