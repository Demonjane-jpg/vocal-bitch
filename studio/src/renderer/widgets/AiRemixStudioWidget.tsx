import React, { useEffect, useState } from 'react';
import { RefreshCw, Wand2 } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';

export const AiRemixStudioWidget: React.FC<WidgetProps> = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [task, setTask] = useState<'extend' | 'inpaint' | 'cover'>('extend');
  const [modelId, setModelId] = useState('acestep-v15-xl-turbo');
  const [direction, setDirection] = useState<'append' | 'prepend'>('append');
  const [durationSec, setDurationSec] = useState(30);
  const [startSec, setStartSec] = useState(10);
  const [endSec, setEndSec] = useState(20);
  const [styleStrength, setStyleStrength] = useState(0.65);
  const [prompt, setPrompt] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const track =
    projSnap.project.tracks.find((t) => t.id === projSnap.selectedTrackId) ??
    projSnap.project.tracks[0];
  const clip =
    track?.clips.find((c) => c.id === projSnap.selectedClipId) ?? track?.clips[0] ?? null;
  const asset = clip ? projSnap.project.assets[clip.sourceId] : null;

  const submitTask = async () => {
    if (!window.vbApi || !asset?.absolutePath) return;
    setBusy(true);
    setStatus(null);
    try {
      const endpoint =
        task === 'extend' ? '/generate/extend' : task === 'inpaint' ? '/generate/inpaint' : '/generate/cover';
      const body =
        task === 'extend'
          ? { model_id: modelId, source_wav_path: asset.absolutePath, direction, duration_sec: durationSec, prompt }
          : task === 'inpaint'
          ? { model_id: modelId, source_wav_path: asset.absolutePath, start_sec: startSec, end_sec: endSec, prompt }
          : { model_id: modelId, source_wav_path: asset.absolutePath, style_strength: styleStrength, prompt };

      const res = (await window.vbApi.aiRequest('POST', endpoint, body)) as {
        accepted?: boolean;
        status: string;
        job_id?: string;
        message?: string;
      };
      setStatus(res.message || `Job ${res.job_id ?? ''} status: ${res.status}`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Milestone D request failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
      <div style={{ display: 'flex', gap: 6 }}>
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

      <select className="vb-select" value={modelId} onChange={(e) => setModelId(e.target.value)}>
        <option value="acestep-v15-xl-turbo">ACE-Step 1.5 XL Turbo (MIT)</option>
        <option value="acestep-v15-xl-sft">ACE-Step 1.5 XL SFT (MIT)</option>
        <option value="heartmula-oss-3b">HeartMuLa OSS 3B (Apache-2.0)</option>
      </select>

      {task === 'extend' && (
        <div style={{ display: 'flex', gap: 6 }}>
          <select className="vb-select" value={direction} onChange={(e) => setDirection(e.target.value as 'append' | 'prepend')}>
            <option value="append">Extend After</option>
            <option value="prepend">Intro Before</option>
          </select>
          <input
            type="number"
            className="vb-input"
            min={5}
            max={120}
            value={durationSec}
            onChange={(e) => setDurationSec(Number(e.target.value))}
            style={{ width: 85 }}
          />
          <span style={{ alignSelf: 'center', fontSize: 11 }}>sec</span>
        </div>
      )}

      {task === 'inpaint' && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <label>
            Start (s)
            <input type="number" className="vb-input" value={startSec} onChange={(e) => setStartSec(Number(e.target.value))} style={{ width: 70 }} />
          </label>
          <label>
            End (s)
            <input type="number" className="vb-input" value={endSec} onChange={(e) => setEndSec(Number(e.target.value))} style={{ width: 70 }} />
          </label>
        </div>
      )}

      {task === 'cover' && (
        <label>
          Style Transformation Strength ({Math.round(styleStrength * 100)}%)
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

      <button className="vb-btn vb-btn-primary" disabled={!asset?.absolutePath || busy} onClick={() => void submitTask()}>
        {task === 'cover' ? <RefreshCw size={13} /> : <Wand2 size={13} />}{' '}
        {busy ? 'Submitting...' : `Run ${task === 'extend' ? 'Extension' : task === 'inpaint' ? 'Inpaint' : 'Cover Remix'}`}
      </button>

      {status && <div style={{ fontSize: 11.5, color: 'var(--vb-warning)' }}>{status}</div>}
    </div>
  );
};
