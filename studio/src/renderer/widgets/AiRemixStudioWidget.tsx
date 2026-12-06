import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw, Wand2 } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';

interface ModelEntry {
  id: string;
  name: string;
  weight_license: string;
  installed: boolean;
  commercial_use_allowed: boolean;
  capabilities: string[];
}

const TASK_CAPABILITY: Record<'extend' | 'inpaint' | 'cover', string> = {
  extend: 'repaint',
  inpaint: 'repaint',
  cover: 'cover'
};

export const AiRemixStudioWidget: React.FC<WidgetProps> = ({ complexity, linkedTrackId }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [task, setTask] = useState<'extend' | 'inpaint' | 'cover'>('extend');
  const [models, setModels] = useState<ModelEntry[]>([]);
  const [modelId, setModelId] = useState('acestep-v15-xl-turbo');
  const [direction, setDirection] = useState<'append' | 'prepend'>('append');
  const [durationDraft, setDurationDraft] = useState('30');
  const [startDraft, setStartDraft] = useState('10');
  const [endDraft, setEndDraft] = useState('20');
  const [styleStrength, setStyleStrength] = useState(0.65);
  const [prompt, setPrompt] = useState('');
  const [lyrics, setLyrics] = useState('');
  const [ackNonCommercial, setAckNonCommercial] = useState(false);
  const [status, setStatus] = useState<{ text: string; tone: 'ok' | 'warn' | 'err' } | null>(null);
  const [busy, setBusy] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    const unsub = projectStore.subscribe(setProjSnap);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
      unsub();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    window.vbApi
      ?.aiRequest('GET', `/models?capability=${TASK_CAPABILITY[task]}`)
      .then((res) => {
        if (cancelled) return;
        const data = res as { models?: ModelEntry[] };
        const list = Array.isArray(data?.models) ? data.models : [];
        setModels(list);
        if (list.length > 0 && !list.some((m) => m.id === modelId)) {
          setModelId(list[0].id);
        }
      })
      .catch(() => {
        if (!cancelled) setModels([]);
      });
    return () => {
      cancelled = true;
    };
  }, [task, modelId]);

  const currentModel = models.find((m) => m.id === modelId);
  const needsConsent = Boolean(currentModel && !currentModel.commercial_use_allowed);

  const track =
    (linkedTrackId != null ? projSnap.project.tracks.find((t) => t.id === linkedTrackId) : undefined) ??
    projSnap.project.tracks.find((t) => t.id === projSnap.selectedTrackId) ??
    projSnap.project.tracks[0];
  const clip =
    track?.clips.find((c) => c.id === projSnap.selectedClipId) ?? track?.clips[0] ?? null;
  const asset = clip ? projSnap.project.assets[clip.sourceId] : null;

  const submitTask = async () => {
    if (!window.vbApi || !asset?.absolutePath || busy) return;
    setStatus(null);

    const parsedDur = Number(durationDraft);
    const durationSec = Number.isFinite(parsedDur)
      ? Math.max(5, Math.min(180, Math.round(parsedDur)))
      : 30;
    const parsedStart = Number(startDraft);
    const startSec = Number.isFinite(parsedStart) ? Math.max(0, parsedStart) : 0;
    const parsedEnd = Number(endDraft);
    const endSec = Number.isFinite(parsedEnd) ? Math.max(0, parsedEnd) : startSec + 10;

    if (task === 'inpaint' && endSec <= startSec) {
      setStatus({ text: 'Inpaint End (s) must be strictly greater than Start (s).', tone: 'err' });
      return;
    }
    if (needsConsent && !ackNonCommercial) {
      setStatus({ text: 'Please acknowledge the non-commercial model license first.', tone: 'err' });
      return;
    }

    setDurationDraft(String(durationSec));
    setStartDraft(String(startSec));
    setEndDraft(String(endSec));
    setBusy(true);
    try {
      const snap = projectStore.getSnapshot();
      const target = window.vbApi.prepareDerivedAudioPath
        ? await window.vbApi.prepareDerivedAudioPath(snap.projectDir, 'renders', `ai_${task}`, 'wav')
        : null;
      const endpoint =
        task === 'extend' ? '/generate/extend' : task === 'inpaint' ? '/generate/inpaint' : '/generate/cover';
      const body =
        task === 'extend'
          ? {
              model_id: modelId,
              source_wav_path: asset.absolutePath,
              direction,
              duration_sec: durationSec,
              prompt: prompt.trim(),
              lyrics,
              output_path: target?.filePath,
              acknowledge_non_commercial: ackNonCommercial
            }
          : task === 'inpaint'
          ? {
              model_id: modelId,
              source_wav_path: asset.absolutePath,
              start_sec: startSec,
              end_sec: endSec,
              prompt: prompt.trim(),
              lyrics,
              output_path: target?.filePath,
              acknowledge_non_commercial: ackNonCommercial
            }
          : {
              model_id: modelId,
              source_wav_path: asset.absolutePath,
              style_strength: Math.max(0.1, Math.min(1.0, styleStrength)),
              prompt: prompt.trim(),
              lyrics,
              output_path: target?.filePath,
              acknowledge_non_commercial: ackNonCommercial
            };

      const res = (await window.vbApi.aiRequest('POST', endpoint, body)) as {
        accepted?: boolean;
        status: string;
        job_id?: string;
        output_path?: string;
        message?: string;
      };
      if (res.accepted && res.job_id) {
        const jid = res.job_id;
        const label = `${asset.name} (${task})`;
        setStatus({ text: `Running ${task} job ${jid} (auto-imports to Timeline)...`, tone: 'ok' });
        if (pollRef.current) clearInterval(pollRef.current);
        pollRef.current = setInterval(async () => {
          if (!window.vbApi) return;
          try {
            const job = (await window.vbApi.aiRequest('GET', `/jobs/${encodeURIComponent(jid)}`)) as {
              status?: string;
              stage?: string;
              progress?: number;
              error?: string;
              result?: { output_path?: string; frame_count?: number; sample_rate?: number };
            };
            if (job.status === 'completed') {
              if (pollRef.current) clearInterval(pollRef.current);
              pollRef.current = null;
              const outPath = job.result?.output_path || res.output_path || target?.filePath;
              if (outPath) {
                const srcId = target?.sourceId || `airemix_${jid}`;
                const loaded = (await window.vbApi.engineCall('audio.loadSource', {
                  sourceId: srcId,
                  filePath: outPath
                })) as { frameCount?: number; originalSampleRate?: number } | null;
                const frames = loaded?.frameCount ?? job.result?.frame_count ?? 0;
                if (frames > 0) {
                  const freshSr = projectStore.getSnapshot().project.sampleRate || 48000;
                  projectStore.addTrackWithAssetAndClip(
                    label,
                    'instrumental',
                    {
                      sourceId: srcId,
                      name: label,
                      relativePath: target?.relativePath || `audio/renders/${label}.wav`,
                      absolutePath: outPath,
                      sampleRate: freshSr,
                      originalSampleRate: loaded?.originalSampleRate || job.result?.sample_rate || 48000,
                      frameCount: Math.round(frames),
                      isOriginalRecording: false,
                      createdAt: new Date().toISOString()
                    },
                    0,
                    label,
                    { armed: false }
                  );
                }
              }
              setStatus({ text: `Completed ${task} and loaded onto Timeline!`, tone: 'ok' });
            } else if (job.status === 'failed' || job.status === 'cancelled') {
              if (pollRef.current) clearInterval(pollRef.current);
              pollRef.current = null;
              setStatus({ text: job.error || `Job ${job.status}.`, tone: 'err' });
            } else {
              const pct = Math.round(Math.max(0, Math.min(1, Number(job.progress ?? 0))) * 100);
              setStatus({ text: `${job.stage || 'Running'} · ${pct}%`, tone: 'ok' });
            }
          } catch {
            // transient poll miss
          }
        }, 1200);
      } else {
        setStatus({
          text: res.message || `Job ${res.job_id ?? ''} status: ${res.status}`,
          tone: res.accepted ? 'ok' : 'warn'
        });
      }
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'Remix request failed.', tone: 'err' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {(['extend', 'inpaint', 'cover'] as const).map((t) => (
          <button
            key={t}
            className={`vb-btn ${task === t ? 'vb-btn-primary' : ''}`}
            onClick={() => setTask(t)}
          >
            {t === 'extend' ? 'Extend Song' : t === 'inpaint' ? 'Replace Section' : 'Cover / Remix'}
          </button>
        ))}
      </div>

      <div style={{ fontSize: 11.5, color: 'var(--vb-text-secondary)' }}>
        Source Audio: <strong>{asset ? asset.name : 'Select a clip in Timeline'}</strong>
      </div>

      <select
        aria-label="Remix model"
        className="vb-select"
        value={modelId}
        onChange={(e) => {
          setModelId(e.target.value);
          setAckNonCommercial(false);
        }}
      >
        {models.length > 0 ? (
          models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} ({m.weight_license}{m.installed ? ' · Installed' : ' · Not Installed'})
            </option>
          ))
        ) : (
          <>
            <option value="acestep-v15-xl-turbo">ACE-Step 1.5 XL Turbo (MIT)</option>
            <option value="acestep-v15-xl-sft">ACE-Step 1.5 XL SFT (MIT)</option>
          </>
        )}
      </select>

      {task === 'extend' && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <select
            className="vb-select"
            value={direction}
            onChange={(e) => setDirection(e.target.value as 'append' | 'prepend')}
          >
            <option value="append">Extend After</option>
            <option value="prepend">Intro Before</option>
          </select>
          <input
            type="number"
            className="vb-input"
            min={5}
            max={180}
            step={1}
            value={durationDraft}
            onChange={(e) => setDurationDraft(e.target.value)}
            style={{ width: 85 }}
            aria-label="Extension duration in seconds"
          />
          <span style={{ fontSize: 11 }}>sec</span>
        </div>
      )}

      {task === 'inpaint' && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span>Start (s)</span>
            <input
              type="number"
              className="vb-input"
              min={0}
              step={0.5}
              value={startDraft}
              onChange={(e) => setStartDraft(e.target.value)}
              style={{ width: 74 }}
            />
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span>End (s)</span>
            <input
              type="number"
              className="vb-input"
              min={0}
              step={0.5}
              value={endDraft}
              onChange={(e) => setEndDraft(e.target.value)}
              style={{ width: 74 }}
            />
          </label>
        </div>
      )}

      {task === 'cover' && (
        <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <span>Style Transformation Strength ({Math.round(styleStrength * 100)}%)</span>
          <input
            type="range"
            min={0.1}
            max={1.0}
            step={0.05}
            value={styleStrength}
            onChange={(e) => setStyleStrength(Number(e.target.value))}
            style={{ width: '100%' }}
          />
        </label>
      )}

      <input
        className="vb-input"
        placeholder="Style / arrangement prompt (e.g. anthemic synth-rock chorus)..."
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
      />

      {complexity === 'advanced' && (
        <textarea
          className="vb-input"
          rows={3}
          placeholder="Optional target lyrics for section replacement / cover..."
          value={lyrics}
          onChange={(e) => setLyrics(e.target.value)}
          style={{ resize: 'vertical', fontFamily: 'inherit' }}
        />
      )}

      {needsConsent && currentModel && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--vb-warning)' }}>
          <input
            type="checkbox"
            checked={ackNonCommercial}
            onChange={(e) => setAckNonCommercial(e.target.checked)}
          />
          Acknowledge non-commercial license ({currentModel.weight_license}).
        </label>
      )}

      <button
        className="vb-btn vb-btn-primary"
        disabled={!asset?.absolutePath || busy || (needsConsent && !ackNonCommercial)}
        onClick={() => void submitTask()}
      >
        {task === 'cover' ? <RefreshCw size={13} /> : <Wand2 size={13} />}{' '}
        {busy ? 'Submitting...' : `Run ${task === 'extend' ? 'Extension' : task === 'inpaint' ? 'Inpaint' : 'Cover Remix'}`}
      </button>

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
