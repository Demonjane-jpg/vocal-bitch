import React, { useEffect, useState } from 'react';
import { AudioLines, MessageSquare } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';

interface StatusMsg {
  text: string;
  tone: 'info' | 'success' | 'error';
}

function parseClampedDur(raw: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 4.0;
  return Math.max(0.5, Math.min(30.0, n));
}

export const SoundSpeechWidget: React.FC<WidgetProps> = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [sfxPreset, setSfxPreset] = useState('drum_loop');
  const [sfxDurDraft, setSfxDurDraft] = useState('4');
  const [speechText, setSpeechText] = useState('');
  const [speechRate, setSpeechRate] = useState(0);
  const [busyMode, setBusyMode] = useState<'sfx' | 'tts' | null>(null);
  const [status, setStatus] = useState<StatusMsg | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const importGeneratedWav = async (
    label: string,
    absolutePath: string,
    relativePath: string,
    sourceId: string,
    role: 'instrumental' | 'ad_lib'
  ) => {
    if (!window.vbApi) return;
    const loaded = (await window.vbApi.engineCall('audio.loadSource', {
      sourceId,
      filePath: absolutePath
    })) as { frameCount?: number; originalSampleRate?: number } | null;

    const frameCount = loaded?.frameCount ?? 0;
    if (!Number.isFinite(frameCount) || frameCount <= 0) {
      throw new Error('Generated WAV contained 0 readable audio frames.');
    }

    const freshSr = Math.max(1, projectStore.getSnapshot().project.sampleRate || 48000);
    const origSr =
      typeof loaded?.originalSampleRate === 'number' && loaded.originalSampleRate > 0
        ? loaded.originalSampleRate
        : freshSr;

    projectStore.addTrackWithAssetAndClip(
      label,
      role,
      {
        sourceId,
        name: label,
        relativePath,
        absolutePath,
        sampleRate: freshSr,
        originalSampleRate: origSr,
        frameCount: Math.round(frameCount),
        isOriginalRecording: false,
        createdAt: new Date().toISOString()
      },
      0,
      label,
      { armed: false }
    );
  };

  const generateSfx = async () => {
    if (!window.vbApi || busyMode) return;
    const safeDur = parseClampedDur(sfxDurDraft);
    setSfxDurDraft(String(safeDur));
    setBusyMode('sfx');
    setStatus({ text: `Generating '${sfxPreset}' WAV...`, tone: 'info' });
    try {
      const snap = projectStore.getSnapshot();
      const target = window.vbApi.prepareDerivedAudioPath
        ? await window.vbApi.prepareDerivedAudioPath(snap.projectDir, 'renders', `sfx_${sfxPreset}`, 'wav')
        : await window.vbApi.prepareRecordingPath(snap.projectDir, `sfx_${sfxPreset}`);

      const res = (await window.vbApi.aiRequest('POST', '/sounds/generate', {
        preset: sfxPreset,
        duration_sec: safeDur,
        tempo_bpm: snap.project.tempoBpm || 120,
        output_path: target.filePath,
        mode: 'procedural_dsp'
      })) as { accepted?: boolean; output_path?: string; duration_sec?: number; message?: string };

      if (!res?.accepted || !res.output_path) {
        setStatus({ text: res?.message || 'Sound generation did not complete.', tone: 'error' });
        return;
      }

      await importGeneratedWav(
        `Loop/SFX (${sfxPreset})`,
        res.output_path,
        target.relativePath,
        target.sourceId,
        'instrumental'
      );
      const actualDur =
        typeof res.duration_sec === 'number' && Number.isFinite(res.duration_sec)
          ? res.duration_sec
          : safeDur;
      setStatus({
        text: `Generated local '${sfxPreset}' WAV (${actualDur.toFixed(1)}s) onto new track.`,
        tone: 'success'
      });
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'Sound synthesis failed.', tone: 'error' });
    } finally {
      setBusyMode(null);
    }
  };

  const generateSpeech = async () => {
    if (!window.vbApi || !speechText.trim() || busyMode) return;
    setBusyMode('tts');
    setStatus({ text: 'Synthesizing offline spoken WAV...', tone: 'info' });
    try {
      const snap = projectStore.getSnapshot();
      const target = window.vbApi.prepareDerivedAudioPath
        ? await window.vbApi.prepareDerivedAudioPath(snap.projectDir, 'renders', 'spoken_tts', 'wav')
        : await window.vbApi.prepareRecordingPath(snap.projectDir, 'spoken_tts');

      const res = (await window.vbApi.aiRequest('POST', '/speech/synthesize', {
        text: speechText.trim(),
        output_path: target.filePath,
        rate: speechRate,
        mode: 'system_tts'
      })) as { accepted?: boolean; output_path?: string; duration_sec?: number; message?: string };

      if (!res?.accepted || !res.output_path) {
        setStatus({ text: res?.message || 'Speech synthesis did not complete.', tone: 'error' });
        return;
      }

      await importGeneratedWav(
        'Spoken Vocal / Intro',
        res.output_path,
        target.relativePath,
        target.sourceId,
        'ad_lib'
      );
      const durInfo =
        typeof res.duration_sec === 'number' && Number.isFinite(res.duration_sec)
          ? ` (${res.duration_sec.toFixed(1)}s)`
          : '';
      setStatus({
        text: `Synthesized offline spoken WAV${durInfo} onto new vocal track.`,
        tone: 'success'
      });
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'Speech synthesis failed.', tone: 'error' });
    } finally {
      setBusyMode(null);
    }
  };

  void projSnap;
  const busy = busyMode !== null;
  const statusColor =
    status?.tone === 'error'
      ? 'var(--vb-danger)'
      : status?.tone === 'success'
      ? 'var(--vb-success)'
      : 'var(--vb-text-secondary)';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0, fontSize: 12 }}>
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
          <AudioLines size={14} style={{ color: 'var(--vb-accent-primary)', flexShrink: 0 }} /> SFX & Beat Loop Generator
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <select
            className="vb-select"
            value={sfxPreset}
            onChange={(e) => setSfxPreset(e.target.value)}
            style={{ flex: 1, minWidth: 140 }}
          >
            <option value="drum_loop">Tempo-Synced Drum Loop</option>
            <option value="sub_drop">Sub Bass Impact Drop</option>
            <option value="riser">Transition Synth/Noise Riser</option>
            <option value="ambient_drone">Ambient Pad Drone</option>
            <option value="vinyl_crackle">Lo-Fi Vinyl Texture</option>
          </select>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input
              type="number"
              className="vb-input"
              aria-label="Duration in seconds"
              min={0.5}
              max={30}
              step={0.5}
              value={sfxDurDraft}
              onChange={(e) => setSfxDurDraft(e.target.value)}
              onBlur={() => setSfxDurDraft(String(parseClampedDur(sfxDurDraft)))}
              style={{ width: 68 }}
            />
            <span style={{ fontSize: 11 }}>s</span>
          </div>
        </div>
        <button className="vb-btn vb-btn-primary" disabled={busy} onClick={() => void generateSfx()}>
          {busyMode === 'sfx' ? 'Generating...' : 'Generate WAV & Add Track'}
        </button>
      </div>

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
          <MessageSquare size={14} style={{ color: 'var(--vb-accent-primary)', flexShrink: 0 }} /> Offline Spoken Tag / Producer Intro
        </div>
        <input
          className="vb-input"
          placeholder="Type spoken tag, skit, or narrator line..."
          value={speechText}
          onChange={(e) => setSpeechText(e.target.value)}
        />
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 11 }}>Rate ({speechRate})</span>
          <input
            type="range"
            min={-5}
            max={5}
            step={1}
            value={speechRate}
            onChange={(e) => setSpeechRate(Number(e.target.value))}
            style={{ flex: 1, minWidth: 80 }}
          />
          <button
            className="vb-btn vb-btn-primary"
            disabled={busy || !speechText.trim()}
            onClick={() => void generateSpeech()}
          >
            {busyMode === 'tts' ? 'Synthesizing...' : 'Synthesize Speech'}
          </button>
        </div>
      </div>

      {status && <div style={{ fontSize: 11.5, color: statusColor }}>{status.text}</div>}
    </div>
  );
};
