import React, { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';

export const ExportWidget: React.FC<WidgetProps> = ({ complexity }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [format, setFormat] = useState<'wav' | 'flac' | 'ogg' | 'mp3'>('wav');
  const [targetLufs, setTargetLufs] = useState<number>(0);
  const [bitDepth, setBitDepth] = useState<16 | 24 | 32>(24);
  const [sampleRate, setSampleRate] = useState(() => projectStore.getSnapshot().project.sampleRate || 48000);
  const [channels, setChannels] = useState<1 | 2>(2);
  const [applyDither, setApplyDither] = useState(true);
  const [rangeMode, setRangeMode] = useState<'full' | 'loop'>('full');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; tone: 'ok' | 'warn' | 'err' } | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const safeBaseName = (raw: string) =>
    (raw || 'VocalBitch_Mix').replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^_+/, '') || 'VocalBitch_Mix';

  const handleExport = async () => {
    if (!window.vbApi || busy) return;
    setStatus(null);
    const p = projSnap.project;
    if (rangeMode === 'loop' && p.loopEndSamples <= p.loopStartSamples) {
      setStatus({ text: 'Loop range is empty (set Loop End > Loop Start in Transport first).', tone: 'err' });
      return;
    }

    setBusy(true);
    let tempWavPath: string | null = null;
    try {
      const filters =
        format === 'wav'
          ? [{ name: 'WAV Audio', extensions: ['wav'] }]
          : [{ name: `${format.toUpperCase()} Audio`, extensions: [format] }];
      const pickedPath = await window.vbApi.exportWavDialog(`${safeBaseName(p.name)}.${format}`, filters);
      if (!pickedPath) return;

      const finalOut =
        pickedPath.toLowerCase().endsWith(`.${format}`) ? pickedPath : `${pickedPath}.${format}`;
      const wavTarget =
        format === 'wav'
          ? finalOut
          : `${finalOut}.vb_tmp_${Date.now().toString(36)}.wav`;
      if (format !== 'wav') tempWavPath = wavTarget;

      const res = (await window.vbApi.engineCall('audio.exportMastered', {
        outputPath: wavTarget,
        sampleRate,
        bitDepth,
        channels,
        applyDither: bitDepth === 16 && applyDither,
        startSample: rangeMode === 'loop' ? p.loopStartSamples : 0,
        endSample: rangeMode === 'loop' ? p.loopEndSamples : -1,
        targetLufs,
        ceilingDb: Number.isFinite(p.mastering?.limiter.ceilingDb) ? p.mastering.limiter.ceilingDb : -1.0
      })) as { outputPath: string; framesExported?: number; durationSeconds?: number };

      const durStr = Number.isFinite(res?.durationSeconds) ? res.durationSeconds!.toFixed(2) : '0.00';
      const framesStr = Number.isFinite(res?.framesExported) ? res.framesExported!.toLocaleString() : '0';

      if (format === 'wav') {
        setStatus({
          text: `Exported ${durStr}s (${framesStr} frames) WAV to ${res.outputPath}`,
          tone: 'ok'
        });
      } else {
        const tr = (await window.vbApi.aiRequest('POST', '/audio/transcode', {
          input_wav_path: res.outputPath,
          output_path: finalOut,
          format,
          bit_depth: bitDepth,
          bitrate_kbps: 320,
          metadata: { title: p.songTitle || p.name, artist: p.artist || '' }
        })) as { ok?: boolean; status?: string; output_path?: string; message?: string };
        if (tr.ok && tr.output_path) {
          setStatus({
            text: `Exported ${durStr}s ${format.toUpperCase()} to ${tr.output_path}`,
            tone: 'ok'
          });
        } else {
          setStatus({
            text: tr.message || `${format.toUpperCase()} transcoding returned: ${tr.status ?? 'unknown'}`,
            tone: 'warn'
          });
        }
      }
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'Export failed.', tone: 'err' });
    } finally {
      if (tempWavPath) {
        await window.vbApi.deleteTempFile?.(tempWavPath).catch(() => undefined);
      }
      setBusy(false);
    }
  };

  const handleBatchExport = async () => {
    if (!window.vbApi || busy) return;
    setStatus(null);
    setBusy(true);
    try {
      const p = projSnap.project;
      let outDir: string | null = null;
      if (window.vbApi.openDirectoryDialog) {
        const base = await window.vbApi.openDirectoryDialog('Select Folder for Batch Stem Export');
        if (!base) return;
        const sep = base.includes('\\') ? '\\' : '/';
        const trimmed = base.replace(/[\\/]+$/, '');
        outDir = `${trimmed}${sep}${safeBaseName(p.name)}_Stems`;
      } else {
        const picked = await window.vbApi.exportWavDialog(`${safeBaseName(p.name)}_Stems`);
        if (!picked) return;
        const slash = Math.max(picked.lastIndexOf('\\'), picked.lastIndexOf('/'));
        const parent = slash > 0 ? picked.slice(0, slash) : '.';
        outDir = `${parent}/${safeBaseName(p.name)}_Stems`;
      }

      const res = (await window.vbApi.engineCall('audio.batchExportStems', {
        outputDir: outDir,
        sampleRate,
        bitDepth,
        targetLufs
      })) as { outputDir: string; exportedFiles?: string[] };
      const count = Array.isArray(res?.exportedFiles) ? res.exportedFiles.length : 0;
      setStatus({
        text: `Batch exported ${count} WAV file(s) (stems + MASTER.wav) to ${res.outputDir}`,
        tone: 'ok'
      });
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'Batch stem export failed.', tone: 'err' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 6 }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <span style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>Format</span>
          <select
            className="vb-select"
            value={format}
            onChange={(e) => setFormat(e.target.value as 'wav' | 'flac' | 'ogg' | 'mp3')}
          >
            <option value="wav">WAV (PCM / Float)</option>
            <option value="flac">FLAC (Lossless)</option>
            <option value="ogg">OGG Vorbis</option>
            <option value="mp3">MP3 (320k FFmpeg)</option>
          </select>
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <span style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>Loudness Target</span>
          <select
            className="vb-select"
            value={targetLufs}
            onChange={(e) => setTargetLufs(Number(e.target.value))}
          >
            <option value={0}>Off (As Mixed)</option>
            <option value={-14}>Streaming (-14 LUFS)</option>
            <option value={-9}>Loud Pop/Club (-9 LUFS)</option>
            <option value={-16}>Podcast/Spoken (-16 LUFS)</option>
          </select>
        </label>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 6 }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <span style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>Bit Depth</span>
          <select
            className="vb-select"
            value={bitDepth}
            onChange={(e) => setBitDepth(Number(e.target.value) as 16 | 24 | 32)}
          >
            <option value={16}>16-bit PCM (CD)</option>
            <option value={24}>24-bit PCM (Studio)</option>
            <option value={32}>32-bit Float</option>
          </select>
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <span style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>Sample Rate</span>
          <select
            className="vb-select"
            value={sampleRate}
            onChange={(e) => setSampleRate(Number(e.target.value))}
          >
            {[44100, 48000, 88200, 96000].map((r) => (
              <option key={r} value={r}>
                {r} Hz
              </option>
            ))}
          </select>
        </label>
      </div>

      {complexity !== 'simple' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 6 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <span style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>Channels</span>
            <select
              className="vb-select"
              value={channels}
              onChange={(e) => setChannels(Number(e.target.value) as 1 | 2)}
            >
              <option value={2}>Stereo</option>
              <option value={1}>Mono</option>
            </select>
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <span style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>Range</span>
            <select
              className="vb-select"
              value={rangeMode}
              onChange={(e) => setRangeMode(e.target.value as 'full' | 'loop')}
            >
              <option value="full">Full Song</option>
              <option value="loop">Loop Region</option>
            </select>
          </label>
        </div>
      )}

      {bitDepth === 16 && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5 }}>
          <input
            type="checkbox"
            checked={applyDither}
            onChange={(e) => setApplyDither(e.target.checked)}
          />
          Apply TPDF dithering for 16-bit conversion
        </label>
      )}

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button
          className="vb-btn vb-btn-primary"
          disabled={busy}
          onClick={() => void handleExport()}
          style={{ flex: '1 1 160px' }}
        >
          <Download size={14} /> {busy ? `Rendering ${format.toUpperCase()}...` : `Export ${format.toUpperCase()} Mixdown`}
        </button>
        <button
          className="vb-btn"
          disabled={busy}
          onClick={() => void handleBatchExport()}
          title="Render every active track stem + MASTER.wav"
        >
          Batch Stems
        </button>
      </div>

      {status && (
        <div
          style={{
            fontSize: 11.5,
            wordBreak: 'break-word',
            color:
              status.tone === 'err'
                ? 'var(--vb-danger)'
                : status.tone === 'ok'
                ? 'var(--vb-success)'
                : 'var(--vb-warning)'
          }}
        >
          {status.text}
        </div>
      )}
    </div>
  );
};
