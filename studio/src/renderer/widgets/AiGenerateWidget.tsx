import React, { useEffect, useState } from 'react';
import { AlertCircle, Sparkles, Wand2 } from 'lucide-react';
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

export const AiGenerateWidget: React.FC<WidgetProps> = ({ complexity }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [selectedModel, setSelectedModel] = useState('acestep-v15-xl-turbo');
  const [prompt, setPrompt] = useState('');
  const [customLyrics, setCustomLyrics] = useState('');
  const [negativePrompt, setNegativePrompt] = useState('no robotic vocals, no excessive reverb');
  const [durationSec, setDurationSec] = useState(120);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  useEffect(() => {
    const load = async () => {
      if (!window.vbApi) return;
      try {
        const res = (await window.vbApi.aiRequest('GET', '/models?capability=text_to_song')) as {
          models: ModelInfo[];
        };
        setModels(res.models || []);
      } catch {
        setModels([]);
      }
    };
    void load();
  }, []);

  const currentModel = models.find((m) => m.id === selectedModel);

  const handleGenerate = async () => {
    if (!window.vbApi) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = (await window.vbApi.aiRequest('POST', '/generate/song', {
        model_id: selectedModel,
        prompt,
        lyrics: customLyrics,
        negative_prompt: negativePrompt,
        duration_sec: durationSec,
        tempo_bpm: projSnap.project.tempoBpm,
        musical_key: projSnap.project.musicalKey
      })) as { status?: string; message?: string; job_id?: string };

      if (res.status === 'model_not_installed') {
        setStatusMsg(res.message || `Model '${selectedModel}' is not installed locally yet.`);
      } else if (res.job_id) {
        setStatusMsg(`Queued generation job ${res.job_id}.`);
      }
    } catch (e) {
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
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <select
          className="vb-select"
          value={selectedModel}
          onChange={(e) => setSelectedModel(e.target.value)}
          style={{ flex: 1 }}
        >
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} ({m.installed ? 'Installed' : 'Not Installed'})
            </option>
          ))}
          {models.length === 0 && <option value="acestep-v15-xl-turbo">ACE-Step 1.5 XL Turbo (Worker Offline)</option>}
        </select>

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
            Local checkpoint not installed ({currentModel.weight_license}, needs {currentModel.min_vram_gb}+ GB VRAM). Install in Model Manager before generating.
          </span>
        </div>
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
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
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

      {complexity === 'advanced' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px', gap: 6 }}>
          <input
            className="vb-input"
            placeholder="Negative prompt / exclusions..."
            value={negativePrompt}
            onChange={(e) => setNegativePrompt(e.target.value)}
          />
          <input
            type="number"
            className="vb-input"
            min={15}
            max={600}
            value={durationSec}
            onChange={(e) => setDurationSec(Number(e.target.value) || 120)}
            title="Target duration (seconds)"
          />
        </div>
      )}

      <button className="vb-btn vb-btn-primary" disabled={busy || !prompt.trim()} onClick={() => void handleGenerate()}>
        <Wand2 size={14} /> {busy ? 'Submitting...' : 'Generate Locally'}
      </button>

      {statusMsg && (
        <div style={{ fontSize: 11.5, color: 'var(--vb-text-secondary)', display: 'flex', gap: 5, alignItems: 'center' }}>
          <Sparkles size={13} /> {statusMsg}
        </div>
      )}
    </div>
  );
};
