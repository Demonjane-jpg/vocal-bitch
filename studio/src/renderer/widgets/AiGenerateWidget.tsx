import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, RefreshCw, Sparkles, Wand2 } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';
import { workspaceStore } from '../stores/workspaceStore';

interface ModelInfo {
  id: string;
  name: string;
  installed: boolean;
  commercial_use_allowed: boolean;
  weight_license: string;
  min_vram_gb: number;
  capabilities: string[];
}

interface JobStatus {
  id: string;
  status: string;
  stage?: string;
  progress?: number;
  error?: string | null;
  result?: {
    output_path?: string;
    sample_rate?: number;
    frame_count?: number;
    duration_sec?: number;
    device?: string;
  } | null;
}

export const AiGenerateWidget: React.FC<WidgetProps> = ({ complexity }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [selectedModel, setSelectedModel] = useState('acestep-v15-xl-turbo');
  const [prompt, setPrompt] = useState('');
  const [customLyrics, setCustomLyrics] = useState('');
  const [negativePrompt, setNegativePrompt] = useState('no robotic vocals, no excessive reverb');
  const [durationDraft, setDurationDraft] = useState('30');
  const [ackNonCommercial, setAckNonCommercial] = useState(false);
  const [activeJob, setActiveJob] = useState<JobStatus | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [statusTone, setStatusTone] = useState<'info' | 'ok' | 'err'>('info');
  const [busy, setBusy] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const importedJobRef = useRef<string | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const loadModels = useCallback(async () => {
    if (!window.vbApi) return;
    try {
      const res = (await window.vbApi.aiRequest('GET', '/models?capability=text_to_song')) as {
        models?: ModelInfo[];
      };
      const list = Array.isArray(res?.models) ? res.models : [];
      setModels(list);
      if (list.length > 0 && !list.some((m) => m.id === selectedModel)) {
        setSelectedModel(list[0].id);
      }
    } catch {
      setModels([]);
    }
  }, [selectedModel]);

  useEffect(() => {
    void loadModels();
  }, [loadModels]);

  useEffect(() => {
    setAckNonCommercial(false);
  }, [selectedModel]);

  useEffect(() => {
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, []);

  const startJobPoll = (
    jobId: string,
    targetMeta: { sourceId: string; relativePath: string; filePath: string; label: string } | null
  ) => {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      if (!window.vbApi) return;
      try {
        const j = (await window.vbApi.aiRequest('GET', `/jobs/${encodeURIComponent(jobId)}`)) as JobStatus;
        setActiveJob(j);
        if (['completed', 'failed', 'cancelled'].includes(j.status)) {
          if (pollRef.current) {
            clearInterval(pollRef.current);
            pollRef.current = null;
          }
          if (j.status === 'completed' && importedJobRef.current !== j.id) {
            importedJobRef.current = j.id;
            const outPath = j.result?.output_path || targetMeta?.filePath;
            if (outPath) {
              try {
                const srcId = targetMeta?.sourceId || `aigen_${j.id}_${Date.now().toString(36)}`;
                const loaded = (await window.vbApi.engineCall('audio.loadSource', {
                  sourceId: srcId,
                  filePath: outPath
                })) as { frameCount?: number; originalSampleRate?: number } | null;
                const frames = loaded?.frameCount ?? j.result?.frame_count ?? 0;
                if (frames > 0) {
                  const freshSr = Math.max(1, projectStore.getSnapshot().project.sampleRate || 48000);
                  const trackTitle = targetMeta?.label || `AI Song (${j.id.slice(0, 6)})`;
                  projectStore.addTrackWithAssetAndClip(
                    trackTitle,
                    'instrumental',
                    {
                      sourceId: srcId,
                      name: trackTitle,
                      relativePath: targetMeta?.relativePath || `audio/renders/${trackTitle}.wav`,
                      absolutePath: outPath,
                      sampleRate: freshSr,
                      originalSampleRate: loaded?.originalSampleRate || j.result?.sample_rate || 48000,
                      frameCount: Math.round(frames),
                      isOriginalRecording: false,
                      createdAt: new Date().toISOString()
                    },
                    0,
                    trackTitle,
                    { armed: false }
                  );
                  const durStr = j.result?.duration_sec ? `${j.result.duration_sec.toFixed(1)}s` : '';
                  const devStr = j.result?.device ? ` on ${j.result.device.toUpperCase()}` : '';
                  setStatusTone('ok');
                  setStatusMsg(`Generated ${durStr} 48 kHz WAV${devStr} and added to Timeline!`);
                  return;
                }
              } catch (loadErr) {
                setStatusTone('err');
                setStatusMsg(
                  `Generated WAV saved at ${outPath}, but failed loading into Timeline: ${
                    loadErr instanceof Error ? loadErr.message : 'unknown error'
                  }`
                );
                return;
              }
            }
          }
          setStatusTone(j.status === 'completed' ? 'ok' : 'err');
          setStatusMsg(
            j.error
              ? `Job ${j.id} ${j.status}: ${j.error}`
              : `Job ${j.id} ${j.status}${j.stage ? ` (${j.stage})` : ''}.`
          );
        }
      } catch {
        // transient poll miss
      }
    }, 1000);
  };

  const currentModel = models.find((m) => m.id === selectedModel);
  const needsConsent = Boolean(currentModel && !currentModel.commercial_use_allowed);

  const handleGenerate = async () => {
    if (!window.vbApi || busy) return;
    const parsedDur = Number(durationDraft);
    const durationSec = Number.isFinite(parsedDur)
      ? Math.max(5, Math.min(600, Math.round(parsedDur)))
      : 30;
    setDurationDraft(String(durationSec));

    if (needsConsent && !ackNonCommercial) {
      setStatusTone('err');
      setStatusMsg(`Please acknowledge the ${currentModel?.weight_license} non-commercial license before submitting.`);
      return;
    }

    setBusy(true);
    setStatusMsg(null);
    setActiveJob(null);
    try {
      const snap = projectStore.getSnapshot();
      const target = window.vbApi.prepareDerivedAudioPath
        ? await window.vbApi.prepareDerivedAudioPath(snap.projectDir, 'renders', 'ai_song', 'wav')
        : null;
      const shortPrompt = prompt.trim().slice(0, 28) || 'AI Song';
      const res = (await window.vbApi.aiRequest('POST', '/generate/song', {
        model_id: selectedModel,
        prompt: prompt.trim(),
        lyrics: customLyrics,
        negative_prompt: negativePrompt,
        duration_sec: durationSec,
        tempo_bpm: Number.isFinite(snap.project.tempoBpm) ? snap.project.tempoBpm : 120,
        musical_key: snap.project.musicalKey,
        output_path: target?.filePath,
        acknowledge_non_commercial: ackNonCommercial
      })) as { accepted?: boolean; status?: string; message?: string; job_id?: string; output_path?: string };

      if (res.status === 'model_not_installed' || res.status === 'license_acknowledgment_required') {
        setStatusTone('err');
        setStatusMsg(res.message || `Model '${selectedModel}' returned status: ${res.status}.`);
      } else if (res.job_id) {
        setStatusTone('ok');
        setStatusMsg(res.message || `Generating ${durationSec}s 48 kHz song (auto-imports to Timeline)...`);
        setActiveJob({ id: res.job_id, status: res.status || 'queued', progress: 0.02 });
        startJobPoll(
          res.job_id,
          target
            ? {
                sourceId: target.sourceId,
                relativePath: target.relativePath,
                filePath: res.output_path || target.filePath,
                label: `AI: ${shortPrompt}`
              }
            : null
        );
      } else {
        setStatusTone(res.accepted === false ? 'err' : 'info');
        setStatusMsg(res.message || `Response status: ${res.status ?? 'unknown'}.`);
      }
    } catch (e) {
      setStatusTone('err');
      setStatusMsg(e instanceof Error ? e.message : 'Generation request failed.');
    } finally {
      setBusy(false);
    }
  };

  const syncLyricsFromEditor = () => {
    const text = projSnap.project.lyrics.sections
      .map((s) => `[${s.title}]\n${s.lines.map((l) => l.text).filter(Boolean).join('\n')}`)
      .join('\n\n');
    setCustomLyrics(text);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <select
          aria-label="Generation model"
          className="vb-select"
          value={selectedModel}
          onChange={(e) => setSelectedModel(e.target.value)}
          style={{ flex: '1 1 160px' }}
        >
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} ({m.installed ? 'Installed' : 'Not Installed'})
            </option>
          ))}
          {models.length === 0 && (
            <option value="acestep-v15-xl-turbo">ACE-Step 1.5 XL Turbo (Worker Offline)</option>
          )}
        </select>

        <button className="vb-btn-icon" onClick={() => void loadModels()} title="Refresh model status">
          <RefreshCw size={13} />
        </button>

        <button
          className="vb-btn"
          onClick={() => workspaceStore.openOrFocusWidget('model_manager')}
        >
          Manage Models
        </button>
      </div>

      {currentModel && !currentModel.installed && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: 7,
            borderRadius: 9,
            background: 'rgba(217, 130, 43, 0.14)',
            border: '1px solid var(--vb-warning)',
            fontSize: 11.5
          }}
        >
          <AlertCircle size={14} style={{ color: 'var(--vb-warning)', flexShrink: 0 }} />
          <span>
            Local checkpoint not installed ({currentModel.weight_license}, needs{' '}
            {Number.isFinite(currentModel.min_vram_gb) ? currentModel.min_vram_gb : '?'}+ GB VRAM). Install in
            Model Manager before generating.
          </span>
        </div>
      )}

      {needsConsent && currentModel && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--vb-warning)' }}>
          <input
            type="checkbox"
            checked={ackNonCommercial}
            onChange={(e) => setAckNonCommercial(e.target.checked)}
          />
          I acknowledge {currentModel.name} uses a non-commercial/copyleft license ({currentModel.weight_license}).
        </label>
      )}

      <textarea
        className="vb-input"
        rows={3}
        placeholder="Describe your song (genre, mood, vocal style, instrumentation, arrangement)..."
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        style={{ resize: 'vertical', fontFamily: 'inherit' }}
      />

      {complexity !== 'simple' && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>Lyrics & Performance Tags</span>
            <button className="vb-btn" style={{ padding: '2px 8px', fontSize: 11 }} onClick={syncLyricsFromEditor}>
              Pull from Lyrics Widget
            </button>
          </div>
          <textarea
            className="vb-input"
            rows={4}
            placeholder="[Soft verse] ... [Explosive chorus] ..."
            value={customLyrics}
            onChange={(e) => setCustomLyrics(e.target.value)}
            style={{ resize: 'vertical', fontFamily: 'inherit' }}
          />
        </>
      )}

      {complexity !== 'simple' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11.5 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ color: 'var(--vb-text-secondary)' }}>Length:</span>
            <input
              type="number"
              className="vb-input"
              min={5}
              max={600}
              step={5}
              value={durationDraft}
              onChange={(e) => setDurationDraft(e.target.value)}
              onBlur={() => {
                const n = Number(durationDraft);
                const clamped = Number.isFinite(n) ? Math.max(5, Math.min(600, Math.round(n))) : 30;
                setDurationDraft(String(clamped));
              }}
              style={{ width: 72 }}
              title="Target duration (5-600 seconds)"
              aria-label="Duration in seconds"
            />
            <span>sec</span>
          </label>
          {complexity === 'advanced' && (
            <input
              className="vb-input"
              style={{ flex: 1, minWidth: 140 }}
              placeholder="Negative prompt / exclusions..."
              value={negativePrompt}
              onChange={(e) => setNegativePrompt(e.target.value)}
            />
          )}
        </div>
      )}

      <button
        className="vb-btn vb-btn-primary"
        disabled={busy || !prompt.trim() || (needsConsent && !ackNonCommercial)}
        onClick={() => void handleGenerate()}
      >
        <Wand2 size={14} /> {busy ? 'Submitting...' : 'Generate Locally & Add Track'}
      </button>

      {activeJob && ['queued', 'running'].includes(activeJob.status) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, color: 'var(--vb-text-secondary)' }}>
          <div>
            {activeJob.stage || activeJob.status} ·{' '}
            {Math.round(Math.max(0, Math.min(1, Number(activeJob.progress ?? 0))) * 100)}%
          </div>
          <div style={{ height: 6, borderRadius: 999, background: 'var(--vb-surface-muted)', overflow: 'hidden' }}>
            <div
              style={{
                width: `${Math.round(Math.max(0.03, Math.min(1, Number(activeJob.progress ?? 0))) * 100)}%`,
                height: '100%',
                background: 'var(--vb-accent-gradient)',
                transition: 'width 200ms ease'
              }}
            />
          </div>
        </div>
      )}

      {statusMsg && (
        <div
          style={{
            fontSize: 11.5,
            color:
              statusTone === 'err'
                ? 'var(--vb-danger)'
                : statusTone === 'ok'
                ? 'var(--vb-success)'
                : 'var(--vb-text-secondary)',
            display: 'flex',
            gap: 5,
            alignItems: 'flex-start',
            wordBreak: 'break-word'
          }}
        >
          <Sparkles size={13} style={{ flexShrink: 0, marginTop: 2 }} /> <span>{statusMsg}</span>
        </div>
      )}
    </div>
  );
};
