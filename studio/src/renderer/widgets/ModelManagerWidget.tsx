import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Download, RefreshCw, ShieldAlert, Trash2, XCircle } from 'lucide-react';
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

interface WorkerJob {
  id: string;
  kind: string;
  status: string;
  stage?: string;
  progress?: number;
  error?: string | null;
  meta?: { model_id?: string };
}

export const ModelManagerWidget: React.FC<WidgetProps> = () => {
  const [modelsDir, setModelsDir] = useState('');
  const [models, setModels] = useState<CatalogModel[]>([]);
  const [jobs, setJobs] = useState<WorkerJob[]>([]);
  const [ackMap, setAckMap] = useState<Record<string, boolean>>({});
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});
  const [statusMsg, setStatusMsg] = useState<{ text: string; tone: 'ok' | 'info' | 'err' } | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    if (!window.vbApi) return;
    setLoading(true);
    try {
      const res = (await window.vbApi.aiRequest('GET', '/models')) as {
        models_dir?: string;
        models?: CatalogModel[];
      };
      setModelsDir(res?.models_dir || '');
      setModels(Array.isArray(res?.models) ? res.models : []);
      const jRes = (await window.vbApi.aiRequest('GET', '/jobs')) as { jobs?: WorkerJob[] };
      setJobs(Array.isArray(jRes?.jobs) ? jRes.jobs : []);
    } catch (e) {
      setStatusMsg({ text: e instanceof Error ? e.message : 'AI worker offline.', tone: 'err' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const hasActiveDownloads = jobs.some(
    (j) => j.kind === 'model_download' && (j.status === 'queued' || j.status === 'running')
  );

  // Poll /jobs live while any model download is queued or running
  useEffect(() => {
    if (!hasActiveDownloads) return;
    const timer = setInterval(async () => {
      if (!window.vbApi) return;
      try {
        const jRes = (await window.vbApi.aiRequest('GET', '/jobs')) as { jobs?: WorkerJob[] };
        const nextJobs = Array.isArray(jRes?.jobs) ? jRes.jobs : [];
        setJobs(nextJobs);
        const stillActive = nextJobs.some(
          (j) => j.kind === 'model_download' && (j.status === 'queued' || j.status === 'running')
        );
        if (!stillActive) {
          void refresh();
        }
      } catch {
        // transient poll error
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [hasActiveDownloads, refresh]);

  const startDownload = async (m: CatalogModel) => {
    if (!window.vbApi || busyIds[m.id]) return;
    const acknowledged = Boolean(ackMap[m.id]);
    // Never auto-bypass non-commercial/copyleft license acknowledgment!
    if (!m.commercial_use_allowed && !acknowledged) {
      setStatusMsg({
        text: `Check the license acknowledgment box for ${m.name} (${m.weight_license}) before downloading.`,
        tone: 'err'
      });
      return;
    }

    setBusyIds((p) => ({ ...p, [m.id]: true }));
    setStatusMsg(null);
    try {
      const res = (await window.vbApi.aiRequest('POST', `/models/${encodeURIComponent(m.id)}/download`, {
        acknowledge_non_commercial: acknowledged
      })) as { job_id?: string; message?: string };
      setStatusMsg({
        text: res.message || `Download job started for ${m.name} (${res.job_id ?? 'queued'}).`,
        tone: 'ok'
      });
      await refresh();
    } catch (e) {
      setStatusMsg({ text: e instanceof Error ? e.message : 'Download failed.', tone: 'err' });
    } finally {
      setBusyIds((p) => ({ ...p, [m.id]: false }));
    }
  };

  const cancelJob = async (jobId: string) => {
    if (!window.vbApi) return;
    try {
      await window.vbApi.aiRequest('POST', `/jobs/${encodeURIComponent(jobId)}/cancel`);
      setStatusMsg({ text: `Cancellation requested for job ${jobId}.`, tone: 'info' });
      await refresh();
    } catch (e) {
      setStatusMsg({ text: e instanceof Error ? e.message : 'Cancel failed.', tone: 'err' });
    }
  };

  const removeModel = async (m: CatalogModel) => {
    if (!window.vbApi || busyIds[m.id]) return;
    if (!window.confirm(`Remove local model weights for '${m.name}' (${m.estimated_disk_gb} GB)?`)) return;
    setBusyIds((p) => ({ ...p, [m.id]: true }));
    setStatusMsg(null);
    try {
      const res = (await window.vbApi.aiRequest('DELETE', `/models/${encodeURIComponent(m.id)}`)) as {
        removed?: boolean;
      };
      if (res?.removed === false) {
        setStatusMsg({ text: `Model '${m.name}' was already absent or could not be removed.`, tone: 'err' });
      } else {
        setStatusMsg({ text: `Removed '${m.name}'.`, tone: 'ok' });
      }
      await refresh();
    } catch (e) {
      setStatusMsg({ text: e instanceof Error ? e.message : 'Delete failed.', tone: 'err' });
    } finally {
      setBusyIds((p) => ({ ...p, [m.id]: false }));
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', fontSize: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span
          title={modelsDir || '%LOCALAPPDATA%\\VocalBitch\\models'}
          style={{
            fontSize: 11,
            color: 'var(--vb-text-muted)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            minWidth: 0
          }}
        >
          Storage: {modelsDir || '%LOCALAPPDATA%\\VocalBitch\\models'}
        </span>
        <button className="vb-btn" disabled={loading} onClick={() => void refresh()}>
          <RefreshCw size={12} /> {loading ? 'Loading...' : 'Refresh'}
        </button>
      </div>

      {statusMsg && (
        <div
          style={{
            fontSize: 11.5,
            wordBreak: 'break-word',
            color:
              statusMsg.tone === 'err'
                ? 'var(--vb-danger)'
                : statusMsg.tone === 'ok'
                ? 'var(--vb-success)'
                : 'var(--vb-text-secondary)'
          }}
        >
          {statusMsg.text}
        </div>
      )}

      <div className="vb-scroll" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {models.map((m) => {
          const activeJob = jobs.find(
            (j) =>
              j.kind === 'model_download' &&
              (j.status === 'queued' || j.status === 'running') &&
              (j.meta?.model_id === m.id || j.stage?.includes(m.id))
          );
          const pct = Math.round(Math.max(0, Math.min(1, Number(activeJob?.progress ?? 0))) * 100);
          const isBusy = Boolean(busyIds[m.id]);

          return (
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
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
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

              <div style={{ fontSize: 11, color: 'var(--vb-text-secondary)', wordBreak: 'break-word' }}>
                Repo: <code>{m.repo_id}</code> · License: <strong>{m.weight_license}</strong>{' '}
                {!m.commercial_use_allowed && (
                  <span style={{ color: 'var(--vb-warning)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <ShieldAlert size={11} /> Non-commercial / copyleft restriction
                  </span>
                )}
              </div>

              {!m.installed && !m.commercial_use_allowed && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, color: 'var(--vb-warning)' }}>
                  <input
                    type="checkbox"
                    checked={Boolean(ackMap[m.id])}
                    onChange={(e) => setAckMap((p) => ({ ...p, [m.id]: e.target.checked }))}
                  />
                  I acknowledge the {m.weight_license} license terms for {m.name}.
                </label>
              )}

              {activeJob && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 2 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 10.5 }}>
                    <span>
                      {activeJob.status}: {activeJob.stage || 'downloading'} ({pct}%)
                    </span>
                    <button
                      className="vb-btn"
                      style={{ padding: '1px 6px', fontSize: 10 }}
                      onClick={() => void cancelJob(activeJob.id)}
                    >
                      <XCircle size={11} /> Cancel
                    </button>
                  </div>
                  <div style={{ height: 6, borderRadius: 99, background: 'var(--vb-timeline-bg)', overflow: 'hidden' }}>
                    <div style={{ width: `${pct}%`, height: '100%', background: 'var(--vb-accent-primary)' }} />
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 10.5, color: 'var(--vb-text-muted)', flex: '1 1 160px' }}>{m.license_note}</span>
                {m.installed ? (
                  <button className="vb-btn" disabled={isBusy} onClick={() => void removeModel(m)}>
                    <Trash2 size={12} /> {isBusy ? 'Removing...' : 'Remove'}
                  </button>
                ) : (
                  <button
                    className="vb-btn vb-btn-primary"
                    disabled={isBusy || Boolean(activeJob) || (!m.commercial_use_allowed && !ackMap[m.id])}
                    onClick={() => void startDownload(m)}
                  >
                    <Download size={12} /> {activeJob ? 'Downloading...' : isBusy ? 'Starting...' : 'Download'}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
