import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Download, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';

interface CatalogModel {
  id: string;
  name: string;
  family: string;
  repo_id: string;
  code_license: string;
  weight_license: string;
  commercial_use_allowed: boolean;
  license_note: string;
  min_vram_gb: number;
  estimated_disk_gb: number;
  installed: boolean;
  local_path: string;
}

export const ModelManagerWidget: React.FC<WidgetProps> = () => {
  const [modelsDir, setModelsDir] = useState('');
  const [models, setModels] = useState<CatalogModel[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    if (!window.vbApi) return;
    setLoading(true);
    setStatusMsg(null);
    try {
      const res = (await window.vbApi.aiRequest('GET', '/models')) as {
        models_dir: string;
        models: CatalogModel[];
      };
      setModelsDir(res.models_dir);
      setModels(res.models);
    } catch (e) {
      setStatusMsg(e instanceof Error ? e.message : 'AI worker offline.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const startDownload = async (m: CatalogModel) => {
    if (!window.vbApi) return;
    try {
      const res = (await window.vbApi.aiRequest('POST', `/models/${m.id}/download`, {
        acknowledge_non_commercial: !m.commercial_use_allowed
      })) as { job_id: string };
      setStatusMsg(`Download job started for ${m.name} (${res.job_id}).`);
    } catch (e) {
      setStatusMsg(e instanceof Error ? e.message : 'Download failed.');
    }
  };

  const removeModel = async (m: CatalogModel) => {
    if (!window.vbApi) return;
    try {
      await window.vbApi.aiRequest('DELETE', `/models/${m.id}`);
      await refresh();
    } catch (e) {
      setStatusMsg(e instanceof Error ? e.message : 'Delete failed.');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', fontSize: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 11, color: 'var(--vb-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          Storage: {modelsDir || '%LOCALAPPDATA%\\VocalBitch\\models'}
        </span>
        <button className="vb-btn" disabled={loading} onClick={() => void refresh()}>
          <RefreshCw size={12} /> Refresh
        </button>
      </div>

      {statusMsg && <div style={{ fontSize: 11.5, color: 'var(--vb-text-secondary)' }}>{statusMsg}</div>}

      <div className="vb-scroll" style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {models.map((m) => (
          <div
            key={m.id}
            style={{
              padding: 8,
              borderRadius: 10,
              background: 'var(--vb-surface-muted)',
              border: '1px solid var(--vb-border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 4
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <strong>{m.name}</strong>
              <span style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                {m.installed ? (
                  <>
                    <CheckCircle2 size={12} style={{ color: 'var(--vb-success)' }} /> Installed
                  </>
                ) : (
                  `${m.estimated_disk_gb} GB · ${m.min_vram_gb}+ GB VRAM`
                )}
              </span>
            </div>

            <div style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>
              Repo: <code>{m.repo_id}</code> · License: <strong>{m.weight_license}</strong>{' '}
              {!m.commercial_use_allowed && (
                <span style={{ color: 'var(--vb-warning)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                  <ShieldAlert size={11} /> Non-commercial restriction
                </span>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 10.5, color: 'var(--vb-text-muted)' }}>{m.license_note}</span>
              {m.installed ? (
                <button className="vb-btn" onClick={() => void removeModel(m)}>
                  <Trash2 size={12} /> Remove
                </button>
              ) : (
                <button className="vb-btn vb-btn-primary" onClick={() => void startDownload(m)}>
                  <Download size={12} /> Download
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
