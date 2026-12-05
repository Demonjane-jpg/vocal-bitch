import React, { useEffect, useState } from 'react';
import { FolderArchive, FolderInput, FolderPlus, ShieldCheck } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { PROJECT_TEMPLATES } from '../../shared/projectTemplates';
import { projectStore } from '../stores/projectStore';

interface StatusMsg {
  text: string;
  tone: 'info' | 'success' | 'warning' | 'error';
}

interface IntegrityDetails {
  missingAssets: string[];
  corruptedAssets: string[];
}

export const ProjectTemplatesWidget: React.FC<WidgetProps> = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<StatusMsg | null>(null);
  const [integrityDetails, setIntegrityDetails] = useState<IntegrityDetails | null>(null);
  const [pendingAction, setPendingAction] = useState<
    | { kind: 'template'; id: string; name: string }
    | { kind: 'import' }
    | null
  >(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const executeTemplate = async (id: string) => {
    const tpl = PROJECT_TEMPLATES.find((t) => t.id === id);
    if (!tpl) return;
    setBusy(true);
    setPendingAction(null);
    setIntegrityDetails(null);
    try {
      const prevDir = projectStore.getSnapshot().projectDir;
      if (prevDir && window.vbApi?.clearProjectLock) {
        await window.vbApi.clearProjectLock(prevDir);
      }
      projectStore.loadProject(tpl.build(), null);
      setStatus({
        text: `Loaded '${tpl.name}' template (${tpl.tempoBpm} BPM · ${tpl.musicalKey}).`,
        tone: 'success'
      });
    } catch (e) {
      setStatus({
        text: e instanceof Error ? e.message : 'Failed to load template.',
        tone: 'error'
      });
    } finally {
      setBusy(false);
    }
  };

  const requestApplyTemplate = (id: string) => {
    const tpl = PROJECT_TEMPLATES.find((t) => t.id === id);
    if (!tpl) return;
    if (projectStore.getSnapshot().isDirty) {
      setPendingAction({ kind: 'template', id: tpl.id, name: tpl.name });
      return;
    }
    void executeTemplate(id);
  };

  const exportPortable = async () => {
    if (!window.vbApi || busy) return;
    setBusy(true);
    setStatus(null);
    setIntegrityDetails(null);
    try {
      const snap = projectStore.getSnapshot();
      const res = await window.vbApi.exportPortablePackageDialog(snap.project, snap.projectDir);
      if (res) {
        const skipped = res.missingAssets ?? [];
        if (skipped.length > 0) {
          setIntegrityDetails({ missingAssets: skipped, corruptedAssets: [] });
          setStatus({
            text: `Exported .vbpkg (${res.assetCount} verified file(s), ${skipped.length} missing skipped) to ${res.packageDir}`,
            tone: 'warning'
          });
        } else {
          setStatus({
            text: `Exported portable .vbpkg (${res.assetCount} SHA-256 verified audio file(s)) to ${res.packageDir}`,
            tone: 'success'
          });
        }
      }
    } catch (e) {
      setStatus({
        text: e instanceof Error ? e.message : 'Portable export failed.',
        tone: 'error'
      });
    } finally {
      setBusy(false);
    }
  };

  const executeImportPortable = async () => {
    if (!window.vbApi || busy) return;
    setBusy(true);
    setPendingAction(null);
    setStatus(null);
    setIntegrityDetails(null);
    try {
      const res = await window.vbApi.importPortablePackageDialog();
      if (!res) return;

      const failedLoads: string[] = [];
      for (const asset of Object.values(res.project.assets || {})) {
        if (asset.absolutePath) {
          try {
            await window.vbApi.engineCall('audio.loadSource', {
              sourceId: asset.sourceId,
              filePath: asset.absolutePath
            });
          } catch {
            failedLoads.push(asset.name || asset.sourceId);
          }
        }
      }

      // Always commit loaded project to keep renderer synchronized with main sharedState
      projectStore.loadProject(res.project, res.projectDir);

      if (failedLoads.length > 0) {
        setIntegrityDetails({ missingAssets: failedLoads, corruptedAssets: [] });
        setStatus({
          text: `Imported package to ${res.projectDir}, but ${failedLoads.length} asset(s) failed to load into audio engine.`,
          tone: 'warning'
        });
      } else {
        setStatus({
          text: `Imported verified package (${res.integrity.verifiedCount} asset(s) intact) to ${res.projectDir}`,
          tone: 'success'
        });
      }
    } catch (e) {
      setStatus({
        text: e instanceof Error ? e.message : 'Portable import failed.',
        tone: 'error'
      });
    } finally {
      setBusy(false);
    }
  };

  const requestImportPortable = () => {
    if (projectStore.getSnapshot().isDirty) {
      setPendingAction({ kind: 'import' });
      return;
    }
    void executeImportPortable();
  };

  const validateIntegrity = async () => {
    if (!window.vbApi || busy) return;
    const dir = projectStore.getSnapshot().projectDir;
    setIntegrityDetails(null);
    if (!dir) {
      setStatus({
        text: 'Save the project to disk before running integrity verification.',
        tone: 'info'
      });
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const report = await window.vbApi.validateProjectIntegrity(dir);
      const missing = Array.isArray(report?.missingAssets) ? report.missingAssets : [];
      const corrupted = Array.isArray(report?.corruptedAssets) ? report.corruptedAssets : [];
      if (report.ok) {
        setStatus({
          text: `Integrity OK: ${report.verifiedCount} asset(s) verified cleanly on disk.`,
          tone: 'success'
        });
      } else {
        setIntegrityDetails({ missingAssets: missing, corruptedAssets: corrupted });
        setStatus({
          text: `Integrity issues: ${missing.length} missing, ${corrupted.length} corrupted.`,
          tone: 'error'
        });
      }
    } catch (e) {
      setStatus({
        text: e instanceof Error ? e.message : 'Integrity check failed.',
        tone: 'error'
      });
    } finally {
      setBusy(false);
    }
  };

  const statusColor =
    status?.tone === 'error'
      ? 'var(--vb-danger)'
      : status?.tone === 'warning'
      ? 'var(--vb-warning)'
      : status?.tone === 'success'
      ? 'var(--vb-success)'
      : 'var(--vb-text-secondary)';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', minWidth: 0, fontSize: 12 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button className="vb-btn vb-btn-primary" disabled={busy} onClick={() => void exportPortable()}>
          <FolderArchive size={13} /> Export Portable .vbpkg
        </button>
        <button className="vb-btn" disabled={busy} onClick={requestImportPortable}>
          <FolderInput size={13} /> Import .vbpkg
        </button>
        <button className="vb-btn" disabled={busy} onClick={() => void validateIntegrity()}>
          <ShieldCheck size={13} /> Check Integrity
        </button>
      </div>

      {pendingAction && (
        <div
          role="alert"
          style={{
            padding: 8,
            borderRadius: 10,
            background: 'var(--vb-surface-elevated)',
            border: '1px solid var(--vb-warning)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 6,
            fontSize: 11.5
          }}
        >
          <span>
            Unsaved changes in <strong>{projSnap.project.name}</strong> will be discarded to{' '}
            {pendingAction.kind === 'template' ? `load '${pendingAction.name}'` : 'import a package'}.
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button className="vb-btn" onClick={() => setPendingAction(null)}>
              Cancel
            </button>
            <button
              className="vb-btn vb-btn-primary"
              disabled={busy}
              onClick={() => {
                if (pendingAction.kind === 'template') {
                  void executeTemplate(pendingAction.id);
                } else {
                  void executeImportPortable();
                }
              }}
            >
              Discard & Continue
            </button>
          </div>
        </div>
      )}

      {status && (
        <div style={{ fontSize: 11.5, color: statusColor, overflowWrap: 'anywhere' }}>{status.text}</div>
      )}

      {integrityDetails &&
        (integrityDetails.missingAssets.length > 0 || integrityDetails.corruptedAssets.length > 0) && (
          <div
            style={{
              padding: 7,
              borderRadius: 9,
              background: 'var(--vb-surface-muted)',
              border: '1px solid var(--vb-border)',
              fontSize: 11,
              display: 'flex',
              flexDirection: 'column',
              gap: 4
            }}
          >
            {integrityDetails.missingAssets.length > 0 && (
              <div style={{ color: 'var(--vb-warning)', overflowWrap: 'anywhere' }}>
                <strong>Missing / Unloaded:</strong> {integrityDetails.missingAssets.join(', ')}
              </div>
            )}
            {integrityDetails.corruptedAssets.length > 0 && (
              <div style={{ color: 'var(--vb-danger)', overflowWrap: 'anywhere' }}>
                <strong>Corrupted (SHA-256 mismatch):</strong> {integrityDetails.corruptedAssets.join(', ')}
              </div>
            )}
          </div>
        )}

      <div className="vb-scroll" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ fontWeight: 700 }}>Vocal Production Project Templates ({PROJECT_TEMPLATES.length})</div>
        {PROJECT_TEMPLATES.map((t) => (
          <div
            key={t.id}
            style={{
              padding: 8,
              borderRadius: 10,
              background: 'var(--vb-surface-muted)',
              border: '1px solid var(--vb-border)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, overflowWrap: 'anywhere' }}>
                {t.name} <span style={{ color: 'var(--vb-accent-primary)', fontSize: 11 }}>({t.genre})</span>
              </div>
              <div style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>{t.description}</div>
            </div>
            <button
              className="vb-btn"
              disabled={busy}
              style={{ flexShrink: 0 }}
              onClick={() => requestApplyTemplate(t.id)}
              title="Create project from template"
            >
              <FolderPlus size={13} /> Use
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};
