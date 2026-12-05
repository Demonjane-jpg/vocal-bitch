import React, { useCallback, useEffect, useState } from 'react';
import { Cpu, FileAudio, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';

interface LoraProjectUI {
  id: string;
  name: string;
  base_model_id: string;
  rights_confirmed: boolean;
  dataset_manifest?: {
    file_count: number;
    total_duration_sec: number;
    warnings?: string[];
  };
}

export const LoraStudioWidget: React.FC<WidgetProps> = ({ complexity }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [loras, setLoras] = useState<LoraProjectUI[]>([]);
  const [name, setName] = useState('');
  const [baseModel, setBaseModel] = useState('acestep-v15-xl-sft');
  const [rights, setRights] = useState(false);
  const [epochs, setEpochs] = useState(10);
  const [rank, setRank] = useState(16);
  const [learningRate, setLearningRate] = useState(0.0001);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; tone: 'ok' | 'warn' | 'err' } | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const refresh = useCallback(async () => {
    if (!window.vbApi) return;
    try {
      const res = (await window.vbApi.aiRequest('GET', '/lora')) as { projects?: LoraProjectUI[] };
      setLoras(Array.isArray(res?.projects) ? res.projects : []);
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'AI worker offline.', tone: 'err' });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Deduplicate absolute asset paths cleanly
  const assetPaths = Array.from(
    new Set(
      Object.values(projSnap.project.assets || {})
        .map((a) => a.absolutePath)
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    )
  );

  const createLora = async () => {
    if (!window.vbApi || busy || !name.trim() || !rights) return;
    setBusy(true);
    setStatus(null);
    try {
      await window.vbApi.aiRequest('POST', '/lora', {
        name: name.trim(),
        base_model_id: baseModel,
        rights_confirmed: rights,
        owner_declaration: 'Original artist rights attested in Studio LoRA Manager.'
      });
      setName('');
      setRights(false);
      setStatus({ text: 'Created rights-attested LoRA project.', tone: 'ok' });
      await refresh();
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'Failed to create LoRA project.', tone: 'err' });
    } finally {
      setBusy(false);
    }
  };

  const auditDataset = async (id: string) => {
    if (!window.vbApi || busy || assetPaths.length === 0) return;
    setBusy(true);
    setStatus(null);
    try {
      await window.vbApi.aiRequest('POST', `/lora/${encodeURIComponent(id)}/audit-dataset`, {
        wav_paths: assetPaths
      });
      setStatus({ text: `Audited ${assetPaths.length} unique WAV take(s) with SHA-256 checksums.`, tone: 'ok' });
      await refresh();
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'Dataset audit failed.', tone: 'err' });
    } finally {
      setBusy(false);
    }
  };

  const launchTrain = async (id: string) => {
    if (!window.vbApi || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const safeEpochs = Number.isFinite(epochs) ? Math.max(1, Math.min(200, Math.round(epochs))) : 10;
      const safeRank = Number.isFinite(rank) ? Math.max(4, Math.min(128, Math.round(rank))) : 16;
      const safeLr = Number.isFinite(learningRate) ? Math.max(1e-6, Math.min(1e-2, learningRate)) : 1e-4;
      const res = (await window.vbApi.aiRequest('POST', `/lora/${encodeURIComponent(id)}/train`, {
        epochs: safeEpochs,
        rank: safeRank,
        learning_rate: safeLr
      })) as { accepted?: boolean; message?: string; status?: string };
      setStatus({
        text: res.message || `LoRA training status: ${res.status ?? 'unknown'}`,
        tone: res.accepted ? 'ok' : 'warn'
      });
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'LoRA training request failed.', tone: 'err' });
    } finally {
      setBusy(false);
    }
  };

  const deleteLora = async (l: LoraProjectUI) => {
    if (!window.vbApi || busy) return;
    if (!window.confirm(`Delete LoRA project '${l.name}' and its dataset manifest?`)) return;
    setBusy(true);
    setStatus(null);
    try {
      await window.vbApi.aiRequest('DELETE', `/lora/${encodeURIComponent(l.id)}`);
      setStatus({ text: `Deleted LoRA project '${l.name}'.`, tone: 'ok' });
      await refresh();
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'Failed to delete LoRA project.', tone: 'err' });
    } finally {
      setBusy(false);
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
        <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <ShieldCheck size={14} style={{ color: 'var(--vb-accent-primary)' }} /> Custom Artist Model LoRA Studio
          </span>
          <button className="vb-btn-icon" disabled={busy} onClick={() => void refresh()} title="Refresh LoRA projects">
            <RefreshCw size={12} />
          </button>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <input
            className="vb-input"
            placeholder="Adapter name (e.g. My Dark Synth Sound)..."
            value={name}
            onChange={(e) => setName(e.target.value)}
            style={{ flex: '1 1 160px' }}
          />
          <select className="vb-select" value={baseModel} onChange={(e) => setBaseModel(e.target.value)}>
            <option value="acestep-v15-xl-sft">ACE-Step 1.5 XL SFT</option>
            <option value="acestep-v15-xl-turbo">ACE-Step 1.5 XL Turbo</option>
          </select>
        </div>
        {complexity === 'advanced' && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 11, alignItems: 'center' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span>Epochs</span>
              <input
                type="number"
                className="vb-input"
                min={1}
                max={200}
                value={epochs}
                onChange={(e) => setEpochs(Number(e.target.value) || 10)}
                style={{ width: 60 }}
              />
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span>Rank</span>
              <input
                type="number"
                className="vb-input"
                min={4}
                max={128}
                step={4}
                value={rank}
                onChange={(e) => setRank(Number(e.target.value) || 16)}
                style={{ width: 60 }}
              />
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span>LR</span>
              <input
                type="number"
                className="vb-input"
                min={0.000001}
                max={0.01}
                step={0.00005}
                value={learningRate}
                onChange={(e) => setLearningRate(Number(e.target.value) || 0.0001)}
                style={{ width: 82 }}
              />
            </label>
          </div>
        )}
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
          <input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} />
          I own copyright / explicit training rights to all uploaded audio stems (required).
        </label>
        <button
          className="vb-btn vb-btn-primary"
          disabled={busy || !name.trim() || !rights}
          onClick={() => void createLora()}
        >
          {busy ? 'Working...' : 'Create Rights-Attested LoRA Project'}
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

      <div className="vb-scroll" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ fontWeight: 700 }}>LoRA Adapters ({loras.length})</div>
        {loras.length === 0 && (
          <div style={{ fontSize: 11, color: 'var(--vb-text-muted)' }}>
            No custom LoRA adapter projects yet.
          </div>
        )}
        {loras.map((l) => {
          const mf = l.dataset_manifest;
          const fileCount = Number.isFinite(mf?.file_count) ? mf!.file_count : 0;
          const durStr = Number.isFinite(mf?.total_duration_sec) ? mf!.total_duration_sec.toFixed(1) : '0.0';
          const warns = Array.isArray(mf?.warnings) ? mf!.warnings : [];
          return (
            <div
              key={l.id}
              style={{
                padding: 7,
                borderRadius: 9,
                background: 'var(--vb-surface-muted)',
                border: '1px solid var(--vb-border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
                fontSize: 11.5
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <span>
                  <strong>{l.name}</strong> ({l.base_model_id})
                </span>
                <button
                  className="vb-btn-icon"
                  disabled={busy}
                  onClick={() => void deleteLora(l)}
                  title="Delete LoRA project"
                >
                  <Trash2 size={12} />
                </button>
              </div>
              {mf && (
                <div style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>
                  Dataset: {fileCount} file(s) · {durStr}s
                  {warns.map((w, wi) => (
                    <div key={wi} style={{ color: 'var(--vb-warning)', marginTop: 2 }}>
                      {w}
                    </div>
                  ))}
                </div>
              )}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  className="vb-btn"
                  disabled={busy || assetPaths.length === 0}
                  onClick={() => void auditDataset(l.id)}
                >
                  <FileAudio size={12} /> Audit Project Audio ({assetPaths.length})
                </button>
                <button
                  className="vb-btn vb-btn-primary"
                  disabled={busy || !mf || fileCount === 0}
                  onClick={() => void launchTrain(l.id)}
                >
                  <Cpu size={12} /> Train Local LoRA
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
