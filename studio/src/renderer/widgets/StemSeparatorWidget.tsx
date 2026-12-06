import React, { useEffect, useRef, useState } from 'react';
import { Split } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore, type StemTrackInsert } from '../stores/projectStore';

interface StatusMsg {
  text: string;
  tone: 'info' | 'success' | 'warning' | 'error';
}

interface JobRecord {
  status?: string;
  progress?: number;
  message?: string;
  error?: string;
  result?: { stems?: Record<string, string> };
}

function parentDir(filePath: string): { dir: string; sep: string } {
  const bSlash = filePath.lastIndexOf('\\');
  const fSlash = filePath.lastIndexOf('/');
  const idx = Math.max(bSlash, fSlash);
  if (idx < 0) return { dir: '.', sep: '/' };
  return { dir: filePath.slice(0, idx), sep: bSlash >= fSlash ? '\\' : '/' };
}

function baseName(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/'));
  return idx >= 0 ? filePath.slice(idx + 1) : filePath;
}

export const StemSeparatorWidget: React.FC<WidgetProps> = ({ linkedTrackId }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [mode, setMode] = useState<'hdemucs' | 'dsp_fast' | 'bs_roformer'>('hdemucs');
  const [muteOriginal, setMuteOriginal] = useState(true);
  const [busy, setBusy] = useState(false);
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
  const track =
    projSnap.project.tracks.find((t) => t.id === targetTrackId) ??
    projSnap.project.tracks[0];
  const clip =
    track?.clips.find((c) => c.id === projSnap.selectedClipId) ?? track?.clips[0] ?? null;
  const asset = clip ? projSnap.project.assets[clip.sourceId] ?? null : null;

  const waitForJobStems = async (jobId: string): Promise<Record<string, string> | null> => {
    if (!window.vbApi) return null;
    for (let attempt = 0; attempt < 180; attempt++) {
      await new Promise((r) => setTimeout(r, 1000));
      if (!mountedRef.current) return null;
      const job = (await window.vbApi.aiRequest('GET', `/jobs/${encodeURIComponent(jobId)}`)) as JobRecord;
      const st = job?.status ?? '';
      if (st === 'completed') {
        return job.result?.stems ?? null;
      }
      if (st === 'failed' || st === 'cancelled') {
        throw new Error(job.error || job.message || `Stem separation job ${st}.`);
      }
      const pct = typeof job.progress === 'number' && Number.isFinite(job.progress)
        ? ` (${Math.round(job.progress * 100)}%)`
        : '';
      setStatus({
        text: job.message ? `${job.message}${pct}` : `Neural stem separation running${pct}...`,
        tone: 'info'
      });
    }
    throw new Error('Timed out waiting for stem separation job.');
  };

  const runSeparation = async () => {
    if (!window.vbApi || !asset?.absolutePath || !clip || !track || busy) return;
    const snapTrackId = track.id;
    const snapClip = { ...clip };
    setBusy(true);
    setStatus({ text: `Separating '${clip.name}' into stems...`, tone: 'info' });

    try {
      const snap = projectStore.getSnapshot();
      const batchId = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const folderName = `stems_${batchId}`;
      const target = window.vbApi.prepareDerivedAudioPath
        ? await window.vbApi.prepareDerivedAudioPath(snap.projectDir, 'stems', 'stem_batch', 'wav')
        : await window.vbApi.prepareRecordingPath(snap.projectDir, 'stem_batch');

      const absParent = parentDir(target.filePath);
      const outDir = `${absParent.dir}${absParent.sep}${folderName}`;
      const relPosix = target.relativePath.replace(/\\/g, '/');
      const relSlash = relPosix.lastIndexOf('/');
      const relBaseDir = relSlash >= 0 ? relPosix.slice(0, relSlash) : 'audio/stems';

      const res = (await window.vbApi.aiRequest('POST', '/stems/separate', {
        source_wav_path: asset.absolutePath,
        output_dir: outDir,
        mode
      })) as {
        accepted?: boolean;
        status?: string;
        job_id?: string;
        message?: string;
        stems?: Record<string, string>;
      };

      if (!res?.accepted) {
        setStatus({
          text: res?.message || `Stem separation returned: ${res?.status ?? 'rejected'}`,
          tone: 'warning'
        });
        return;
      }

      let stems = res.stems ?? null;
      if (!stems && res.job_id) {
        setStatus({ text: `Queued neural job (${res.job_id})...`, tone: 'info' });
        stems = await waitForJobStems(res.job_id);
      }

      if (!mountedRef.current) return;
      if (!stems || Object.keys(stems).length === 0) {
        setStatus({
          text: res.message || 'Stem separation completed without playable stem files.',
          tone: 'warning'
        });
        return;
      }

      const roleMap: Record<string, 'lead_vocal' | 'instrumental' | 'backing_vocal'> = {
        vocals: 'lead_vocal',
        bass: 'instrumental',
        drums: 'instrumental',
        other: 'backing_vocal'
      };

      // Load ALL stem WAVs into vb-engine first so partial errors don't leave half-added tracks
      const freshSr = Math.max(1, projectStore.getSnapshot().project.sampleRate || 48000);
      const entries = Object.entries(stems);
      const inserts: StemTrackInsert[] = [];
      for (let i = 0; i < entries.length; i++) {
        const [stemName, stemPath] = entries[i];
        const stemSourceId = `stem_${stemName}_${i}_${batchId}`;
        const loaded = (await window.vbApi.engineCall('audio.loadSource', {
          sourceId: stemSourceId,
          filePath: stemPath
        })) as { frameCount?: number; originalSampleRate?: number } | null;

        const frames = loaded?.frameCount ?? 0;
        if (!Number.isFinite(frames) || frames <= 0) {
          throw new Error(`Stem '${stemName}' produced 0 readable frames.`);
        }
        const safeFrames = Math.round(frames);
        const srcOffset = Math.max(0, Math.min(snapClip.sourceOffsetSamples, Math.max(0, safeFrames - 1)));
        const dur = Math.max(1, Math.min(snapClip.durationSamples, safeFrames - srcOffset));
        const fileOnly = baseName(stemPath) || `${stemName}.wav`;
        const cleanRelPath = `${relBaseDir}/${folderName}/${fileOnly}`;

        inserts.push({
          name: `${snapClip.name} [${stemName}]`,
          role: roleMap[stemName] ?? 'instrumental',
          armed: false,
          timelineStartSamples: snapClip.timelineStartSamples,
          sourceOffsetSamples: srcOffset,
          durationSamples: dur,
          clipName: `${stemName}.wav`,
          asset: {
            sourceId: stemSourceId,
            name: `${stemName}.wav`,
            relativePath: cleanRelPath,
            absolutePath: stemPath,
            sampleRate: freshSr,
            originalSampleRate:
              typeof loaded?.originalSampleRate === 'number' && loaded.originalSampleRate > 0
                ? loaded.originalSampleRate
                : freshSr,
            frameCount: safeFrames,
            isOriginalRecording: false,
            createdAt: new Date().toISOString()
          }
        });
      }

      if (!mountedRef.current) return;
      projectStore.addMultipleStemTracks(
        inserts,
        muteOriginal ? { trackId: snapTrackId, clipId: snapClip.id } : undefined
      );
      setStatus({
        text: `Separated ${inserts.length} playable WAV stem(s) onto new tracks (${mode})${
          muteOriginal ? ' · original clip muted.' : '.'
        }`,
        tone: 'success'
      });
    } catch (e) {
      if (!mountedRef.current) return;
      setStatus({
        text: e instanceof Error ? e.message : 'Stem separation failed.',
        tone: 'error'
      });
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const missingAssetFile = Boolean(clip && !asset?.absolutePath);
  const statusColor =
    status?.tone === 'error'
      ? 'var(--vb-danger)'
      : status?.tone === 'warning'
      ? 'var(--vb-warning)'
      : status?.tone === 'success'
      ? 'var(--vb-success)'
      : 'var(--vb-text-secondary)';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0, fontSize: 12 }}>
      <div style={{ fontSize: 11.5, color: 'var(--vb-text-secondary)', overflowWrap: 'anywhere' }}>
        Selected Clip: <strong>{clip ? clip.name : 'None (select a clip in Timeline)'}</strong>
      </div>

      {missingAssetFile && (
        <div style={{ fontSize: 11, color: 'var(--vb-warning)' }}>
          Selected clip&apos;s audio file path is missing on disk.
        </div>
      )}

      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span>Separation Engine</span>
        <select
          className="vb-select"
          value={mode}
          onChange={(e) => setMode(e.target.value as 'hdemucs' | 'dsp_fast' | 'bs_roformer')}
        >
          <option value="hdemucs">Hybrid Demucs Neural 4-Stem (GPU Studio Quality)</option>
          <option value="dsp_fast">Local HPSS Spectral 4-Stem DSP (Offline Instant)</option>
          <option value="bs_roformer">BS-RoFormer Neural (Optional Plugin Weights)</option>
        </select>
      </label>

      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5 }}>
        <input
          type="checkbox"
          checked={muteOriginal}
          onChange={(e) => setMuteOriginal(e.target.checked)}
        />
        Mute original clip after separation (avoids +6 dB doubling)
      </label>

      <button
        className="vb-btn vb-btn-primary"
        disabled={!asset?.absolutePath || busy}
        onClick={() => void runSeparation()}
      >
        <Split size={13} /> {busy ? 'Separating Stems...' : 'Separate into 4 Tracks'}
      </button>

      {status && (
        <div style={{ fontSize: 11.5, color: statusColor, overflowWrap: 'anywhere' }}>{status.text}</div>
      )}
    </div>
  );
};
