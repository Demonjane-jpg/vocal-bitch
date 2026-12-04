import React, { useEffect, useState } from 'react';
import { AudioLines, MessageSquare } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';

export const SoundSpeechWidget: React.FC<WidgetProps> = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [sfxPreset, setSfxPreset] = useState('drum_loop');
  const [sfxDur, setSfxDur] = useState(4.0);
  const [speechText, setSpeechText] = useState('');
  const [speechRate, setSpeechRate] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const importGeneratedWav = async (label: string, path: string, role: 'instrumental' | 'ad_lib') => {
    if (!window.vbApi) return;
    const sid = `m6_${Date.now().toString(36)}`;
    const loaded = (await window.vbApi.engineCall('audio.loadSource', {
      sourceId: sid,
      filePath: path
    })) as { frameCount: number; originalSampleRate: number };
    const trackId = projectStore.addTrack(label, role);
    projectStore.addAssetAndClip(
      trackId,
      {
        sourceId: sid,
        name: label,
        relativePath: path,
        absolutePath: path,
        sampleRate: projSnap.project.sampleRate || 48000,
        originalSampleRate: loaded.originalSampleRate,
        frameCount: loaded.frameCount,
        isOriginalRecording: false,
        createdAt: new Date().toISOString()
      },
      0
    );
  };

  const generateSfx = async () => {
    if (!window.vbApi) return;
    setBusy(true);
    setStatus(null);
    try {
      const target = await window.vbApi.prepareRecordingPath(projSnap.projectDir, `sfx_${sfxPreset}`);
      const res = (await window.vbApi.aiRequest('POST', '/sounds/generate', {
        preset: sfxPreset,
        duration_sec: sfxDur,
        tempo_bpm: projSnap.project.tempoBpm || 120,
        output_path: target.filePath,
        mode: 'procedural_dsp'
      })) as { accepted: boolean; output_path?: string; message?: string };
      if (!res.accepted || !res.output_path) {
        setStatus(res.message || 'Sound generation did not complete.');
        return;
      }
      await importGeneratedWav(`Loop/SFX (${sfxPreset})`, res.output_path, 'instrumental');
      setStatus(`Generated local '${sfxPreset}' WAV (${sfxDur}s) onto new track.`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Sound synthesis failed.');
    } finally {
      setBusy(false);
    }
  };

  const generateSpeech = async () => {
    if (!window.vbApi || !speechText.trim()) return;
    setBusy(true);
    setStatus(null);
    try {
      const target = await window.vbApi.prepareRecordingPath(projSnap.projectDir, 'spoken_tts');
      const res = (await window.vbApi.aiRequest('POST', '/speech/synthesize', {
        text: speechText.trim(),
        output_path: target.filePath,
        rate: speechRate,
        mode: 'system_tts'
      })) as { accepted: boolean; output_path?: string; message?: string };
      if (!res.accepted || !res.output_path) {
        setStatus(res.message || 'Speech synthesis did not complete.');
        return;
      }
      await importGeneratedWav('Spoken Vocal / Intro', res.output_path, 'ad_lib');
      setStatus('Synthesized offline spoken WAV onto new vocal track.');
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Speech synthesis failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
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
          <AudioLines size={14} style={{ color: 'var(--vb-accent-primary)' }} /> SFX & Beat Loop Generator
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <select className="vb-select" value={sfxPreset} onChange={(e) => setSfxPreset(e.target.value)} style={{ flex: 1 }}>
            <option value="drum_loop">Tempo-Synced Drum Loop</option>
            <option value="sub_drop">Sub Bass Impact Drop</option>
            <option value="riser">Transition Synth/Noise Riser</option>
            <option value="ambient_drone">Ambient Pad Drone</option>
            <option value="vinyl_crackle">Lo-Fi Vinyl Texture</option>
          </select>
          <input
            type="number"
            className="vb-input"
            min={1}
            max={16}
            value={sfxDur}
            onChange={(e) => setSfxDur(Number(e.target.value))}
            style={{ width: 65 }}
          />
          <span style={{ alignSelf: 'center', fontSize: 11 }}>s</span>
        </div>
        <button className="vb-btn vb-btn-primary" disabled={busy} onClick={() => void generateSfx()}>
          Generate WAV & Add Track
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
          <MessageSquare size={14} style={{ color: 'var(--vb-accent-primary)' }} /> Offline Spoken Tag / Producer Intro
        </div>
        <input
          className="vb-input"
          placeholder="Type spoken tag, skit, or narrator line..."
          value={speechText}
          onChange={(e) => setSpeechText(e.target.value)}
        />
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <span style={{ fontSize: 11 }}>Rate ({speechRate})</span>
          <input
            type="range"
            min={-5}
            max={5}
            step={1}
            value={speechRate}
            onChange={(e) => setSpeechRate(Number(e.target.value))}
            style={{ flex: 1 }}
          />
          <button className="vb-btn vb-btn-primary" disabled={busy || !speechText.trim()} onClick={() => void generateSpeech()}>
            Synthesize Speech
          </button>
        </div>
      </div>

      {status && <div style={{ fontSize: 11.5, color: 'var(--vb-text-secondary)' }}>{status}</div>}
    </div>
  );
};
