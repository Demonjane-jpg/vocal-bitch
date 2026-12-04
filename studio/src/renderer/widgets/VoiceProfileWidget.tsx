import React, { useCallback, useEffect, useState } from 'react';
import { AudioWaveform, ShieldCheck, Trash2, UserPlus, Users } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';

interface VoiceProfile {
  id: string;
  name: string;
  style_variant: string;
  consent_confirmed: boolean;
  reference_wav_path?: string;
  acoustic_summary?: {
    duration_sec: number;
    median_f0_hz: number | null;
    midi_range: string | null;
    snr_estimate_db: number;
    warnings: string[];
  };
}

interface SyntheticVocalist {
  id: string;
  name: string;
  character: string;
  register: string;
  techniques: string[];
}

export const VoiceProfileWidget: React.FC<WidgetProps> = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [profiles, setProfiles] = useState<VoiceProfile[]>([]);
  const [vocalists, setVocalists] = useState<SyntheticVocalist[]>([]);
  const [name, setName] = useState('');
  const [variant, setVariant] = useState('natural');
  const [consent, setConsent] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const selectedTrack =
    projSnap.project.tracks.find((t) => t.id === projSnap.selectedTrackId) ??
    projSnap.project.tracks[0];
  const selectedClip =
    selectedTrack?.clips.find((c) => c.id === projSnap.selectedClipId) ??
    selectedTrack?.clips[0] ??
    null;
  const selectedAsset = selectedClip ? projSnap.project.assets[selectedClip.sourceId] : null;

  const refresh = useCallback(async () => {
    if (!window.vbApi) return;
    try {
      const [pRes, vRes] = (await Promise.all([
        window.vbApi.aiRequest('GET', '/voice-profiles'),
        window.vbApi.aiRequest('GET', '/synthetic-vocalists')
      ])) as [{ profiles: VoiceProfile[] }, { vocalists: SyntheticVocalist[] }];
      setProfiles(pRes.profiles || []);
      setVocalists(vRes.vocalists || []);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'AI worker offline.');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const createProfile = async () => {
    if (!window.vbApi || !name.trim()) return;
    setStatus(null);
    try {
      await window.vbApi.aiRequest('POST', '/voice-profiles', {
        name: name.trim(),
        style_variant: variant,
        consent_confirmed: consent,
        owner_declaration: 'I am the vocal owner or have explicit written authorization.'
      });
      setName('');
      await refresh();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Failed to create voice profile.');
    }
  };

  const analyzeSelectedClip = async (profileId: string) => {
    if (!window.vbApi || !selectedAsset?.absolutePath) return;
    setStatus(null);
    try {
      await window.vbApi.aiRequest('POST', `/voice-profiles/${profileId}/analyze-reference`, {
        wav_path: selectedAsset.absolutePath
      });
      setStatus(`Profiled acoustic F0 & SNR from '${selectedAsset.name}'.`);
      await refresh();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Failed to analyze reference clip.');
    }
  };

  const deleteProfile = async (profileId: string) => {
    if (!window.vbApi) return;
    setStatus(null);
    try {
      await window.vbApi.aiRequest('DELETE', `/voice-profiles/${profileId}`);
      await refresh();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Failed to delete voice profile.');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', fontSize: 12 }}>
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
        <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 5 }}>
          <ShieldCheck size={14} style={{ color: 'var(--vb-accent-primary)' }} /> Create Authorized Personal Voice Profile
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            className="vb-input"
            placeholder="Voice profile name (e.g. My Rock Voice)..."
            value={name}
            onChange={(e) => setName(e.target.value)}
            style={{ flex: 1 }}
          />
          <select className="vb-select" value={variant} onChange={(e) => setVariant(e.target.value)}>
            <option value="natural">Natural Singing</option>
            <option value="intimate">Soft & Intimate</option>
            <option value="gothic">Gothic Singing</option>
            <option value="rock">Aggressive Rock</option>
            <option value="metal_harsh">Metal Screaming / Harsh</option>
          </select>
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          I confirm this is my own voice or I have explicit authorization (required).
        </label>
        <button className="vb-btn vb-btn-primary" onClick={() => void createProfile()}>
          <UserPlus size={13} /> Create Voice Profile
        </button>
      </div>

      {status && <div style={{ fontSize: 11.5, color: 'var(--vb-warning)' }}>{status}</div>}

      <div className="vb-scroll" style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ fontWeight: 700 }}>Personal Voice Profiles ({profiles.length})</div>
        {profiles.map((p) => (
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
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <span>
                <strong>{p.name}</strong> ({p.style_variant})
              </span>
              <div style={{ display: 'flex', gap: 4 }}>
                <button
                  className="vb-btn"
                  disabled={!selectedAsset?.absolutePath}
                  onClick={() => void analyzeSelectedClip(p.id)}
                  title={
                    selectedAsset?.absolutePath
                      ? `Analyze '${selectedAsset.name}' for F0 & SNR`
                      : 'Select a vocal clip in the timeline first'
                  }
                >
                  <AudioWaveform size={12} /> Analyze Selected Clip
                </button>
                <button
                  className="vb-btn-icon"
                  onClick={() => void deleteProfile(p.id)}
                  title="Delete voice profile"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
            {p.acoustic_summary && (
              <div style={{ color: 'var(--vb-text-secondary)', fontSize: 11 }}>
                {p.acoustic_summary.duration_sec.toFixed(1)}s · Range {p.acoustic_summary.midi_range ?? 'N/A'} · Median{' '}
                {p.acoustic_summary.median_f0_hz ? `${p.acoustic_summary.median_f0_hz.toFixed(1)} Hz` : 'N/A'} · SNR{' '}
                {p.acoustic_summary.snr_estimate_db.toFixed(1)} dB
                {p.acoustic_summary.warnings.length > 0 && (
                  <div style={{ color: 'var(--vb-warning)', marginTop: 2 }}>
                    {p.acoustic_summary.warnings[0]}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}

        <div style={{ fontWeight: 700, marginTop: 4, display: 'flex', alignItems: 'center', gap: 5 }}>
          <Users size={13} /> Synthetic Vocalist Library ({vocalists.length})
        </div>
        {vocalists.map((v) => (
          <div
            key={v.id}
            style={{
              padding: 6,
              borderRadius: 9,
              background: 'var(--vb-surface-muted)',
              border: '1px solid var(--vb-border)',
              fontSize: 11
            }}
          >
            <strong>{v.name}</strong> — {v.character} ({v.register}) · {v.techniques.join(', ')}
          </div>
        ))}
      </div>
    </div>
  );
};
