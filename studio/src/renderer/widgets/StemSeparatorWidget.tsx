import React, { useEffect, useState } from 'react';
import { Split } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';

export const StemSeparatorWidget: React.FC<WidgetProps> = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [mode, setMode] = useState<'dsp_fast' | 'bs_roformer'>('dsp_fast');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const track =
    projSnap.project.tracks.find((t) => t.id === projSnap.selectedTrackId) ??
    projSnap.project.tracks[0];
  const clip =
    track?.clips.find((c) => c.id === projSnap.selectedClipId) ?? track?.clips[0] ?? null;
  const asset = clip ? projSnap.project.assets[clip.sourceId] : null;
  const sr = projSnap.project.sampleRate || 48000;

  const runSeparation = async () => {
    if (!window.vbApi || !asset?.absolutePath || !clip) return;
    setBusy(true);
    setStatus(null);
    try {
      const target = await window.vbApi.prepareRecordingPath(projSnap.projectDir, 'stems_out');
      const slashIdx = Math.max(target.filePath.lastIndexOf('\\'), target.filePath.lastIndexOf('/'));
      const outDir = `${target.filePath.slice(0, slashIdx)}\\stems_${Date.now().toString(36)}`;

      const res = (await window.vbApi.aiRequest('POST', '/stems/separate', {
        source_wav_path: asset.absolutePath,
        output_dir: outDir,
        mode
      })) as {
        accepted: boolean;
        status: string;
        message?: string;
        stems?: Record<string, string>;
      };

      if (!res.accepted || !res.stems) {
        setStatus(res.message || `Stem separation returned: ${res.status}`);
        return;
      }

      const roleMap: Record<string, 'lead_vocal' | 'instrumental' | 'backing_vocal'> = {
        vocals: 'lead_vocal',
        bass: 'instrumental',
        drums: 'instrumental',
        other: 'backing_vocal'
      };

      let added = 0;
      for (const [stemName, stemPath] of Object.entries(res.stems)) {
        const stemSourceId = `stem_${stemName}_${Date.now().toString(36)}`;
        const loaded = (await window.vbApi.engineCall('audio.loadSource', {
          sourceId: stemSourceId,
          filePath: stemPath
        })) as { frameCount: number; originalSampleRate: number };

        const newTrackId = projectStore.addTrack(
          `${clip.name} [${stemName}]`,
          roleMap[stemName] ?? 'instrumental'
        );
        projectStore.addAssetAndClip(
          newTrackId,
          {
            sourceId: stemSourceId,
            name: `${stemName}.wav`,
            relativePath: stemPath,
            absolutePath: stemPath,
            sampleRate: sr,
            originalSampleRate: loaded.originalSampleRate,
            frameCount: loaded.frameCount,
            isOriginalRecording: false,
            createdAt: new Date().toISOString()
          },
          clip.timelineStartSamples
        );
        added++;
      }
      setStatus(`Separated ${added} playable WAV stems onto new tracks (${mode}).`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Stem separation failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
      <div style={{ fontSize: 11.5, color: 'var(--vb-text-secondary)' }}>
        Selected Clip: <strong>{clip ? clip.name : 'None (select a clip in Timeline)'}</strong>
      </div>

      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span>Separation Engine</span>
        <select
          className="vb-select"
          value={mode}
          onChange={(e) => setMode(e.target.value as 'dsp_fast' | 'bs_roformer')}
        >
          <option value="dsp_fast">Local Spectral 4-Stem DSP (Offline Instant)</option>
          <option value="bs_roformer">BS-RoFormer Neural (Requires Local Weights)</option>
        </select>
      </label>

      <button
        className="vb-btn vb-btn-primary"
        disabled={!asset?.absolutePath || busy}
        onClick={() => void runSeparation()}
      >
        <Split size={13} /> {busy ? 'Separating Stems...' : 'Separate into 4 Tracks'}
      </button>

      {status && <div style={{ fontSize: 11.5, color: 'var(--vb-text-secondary)' }}>{status}</div>}
    </div>
  );
};
