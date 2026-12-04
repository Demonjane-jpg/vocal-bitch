import React, { useCallback, useEffect, useState } from 'react';
import { Cpu, FileAudio, ShieldCheck, Trash2 } from 'lucide-react';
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
    warnings: string[];
  };
}

export const LoraStudioWidget: React.FC<WidgetProps> = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [loras, setLoras] = useState<LoraProjectUI[]>([]);
  const [name, setName] = useState('');
  const [baseModel, setBaseModel] = useState('acestep-v15-xl-sft');
  const [rights, setRights] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const refresh = useCallback(async () => {
    if (!window.vbApi) return;
    try {
      const res = (await window.vbApi.aiRequest('GET', '/lora')) as { projects: LoraProjectUI[] };
      setLoras(res.projects || []);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'AI worker offline.');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const assetPaths = Object.values(projSnap.project.assets)
    .map((a) => a.absolutePath)
    .filter(Boolean);

  const createLora = async () => {
    if (!window.vbApi || !name.trim()) return;
    setStatus(null);
    try {
      await window.vbApi.aiRequest('POST', '/lora', {
        name: name.trim(),
        base_model_id: baseModel,
        rights_confirmed: rights,
        owner_declaration: 'Original artist rights attested in Studio LoRA Manager.'
      });
      setName('');
      await refresh();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Failed to create LoRA project.');
    }
  };

  const auditDataset = async (id: string) => {
    if (!window.vbApi || assetPaths.length === 0) return;
    setStatus(null);
    try {
      await window.vbApi.aiRequest('POST', `/lora/${id}/audit-dataset`, { wav_paths: assetPaths });
      setStatus(`Audited ${assetPaths.length} WAV take(s) with SHA-256 checksums.`);
      await refresh();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Dataset audit failed.');
    }
  };

  const launchTrain = async (id: string) => {
    if (!window.vbApi) return;
    setStatus(null);
    try {
      const res = (await window.vbApi.aiRequest('POST', `/lora/${id}/train`, {
        epochs: 10,
        rank: 16
      })) as { message?: string; status: string };
      setStatus(res.message || `LoRA training status: ${res.status}`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'LoRA training request failed.');
    }
  };

  const deleteLora = async (id: string) => {
    if (!window.vbApi) return;
    await window.vbApi.aiRequest('DELETE', `/lora/${id}`).catch(() => undefined);
    await refresh();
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
        <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 5 }}>
          <ShieldCheck size={14} style={{ color: 'var(--vb-accent-primary)' }} /> Custom Artist Model LoRA Studio
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            className="vb-input"
            placeholder="Adapter name (e.g. My Dark Synth Sound)..."
            value={name}
            onChange={(e) => setName(e.target.value)}
            style={{ flex: 1 }}
          />
          <select className="vb-select" value={baseModel} onChange={(e) => setBaseModel(e.target.value)}>
            <option value="acestep-v15-xl-sft">ACE-Step 1.5 XL SFT</option>
            <option value="acestep-v15-xl-turbo">ACE-Step 1.5 XL Turbo</option>
          </select>
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
          <input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} />
          I own copyright / explicit training rights to all uploaded audio stems (required).
        </label>
        <button className="vb-btn vb-btn-primary" onClick={() => void createLora()}>
          Create Rights-Attested LoRA Project
        </button>
      </div>

      {status && <div style={{ fontSize: 11.5, color: 'var(--vb-warning)' }}>{status}</div>}

      <div className="vb-scroll" style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ fontWeight: 700 }}>LoRA Adapters ({loras.length})</div>
        {loras.map((l) => (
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
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>
                <strong>{l.name}</strong> ({l.base_model_id})
              </span>
              <button className="vb-btn-icon" onClick={() => void deleteLora(l.id)} title="Delete LoRA project">
                <Trash2 size={12} />
              </button>
            </div>
            {l.dataset_manifest && (
              <div style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>
                Dataset: {l.dataset_manifest.file_count} files · {l.dataset_manifest.total_duration_sec.toFixed(1)}s
                {l.dataset_manifest.warnings[0] && (
                  <div style={{ color: 'var(--vb-warning)' }}>{l.dataset_manifest.warnings[0]}</div>
                )}
              </div>
            )}
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                className="vb-btn"
                disabled={assetPaths.length === 0}
                onClick={() => void auditDataset(l.id)}
              >
                <FileAudio size={12} /> Audit Project Audio ({assetPaths.length})
              </button>
              <button
                className="vb-btn vb-btn-primary"
                disabled={!l.dataset_manifest}
                onClick={() => void launchTrain(l.id)}
              >
                <Cpu size={12} /> Train Local LoRA
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
