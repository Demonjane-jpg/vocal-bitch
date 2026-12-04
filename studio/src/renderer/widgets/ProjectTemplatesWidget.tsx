import React, { useEffect, useState } from 'react';
import { FolderArchive, FolderInput, FolderPlus, ShieldCheck } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { PROJECT_TEMPLATES } from '../../shared/projectTemplates';
import { projectStore } from '../stores/projectStore';

export const ProjectTemplatesWidget: React.FC<WidgetProps> = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const applyTemplate = (id: string) => {
    const tpl = PROJECT_TEMPLATES.find((t) => t.id === id);
    if (!tpl) return;
    projectStore.loadProject(tpl.build(), null);
    setStatus(`Loaded '${tpl.name}' template (${tpl.tempoBpm} BPM · ${tpl.musicalKey}).`);
  };

  const exportPortable = async () => {
    if (!window.vbApi) return;
    setStatus(null);
    const res = await window.vbApi.exportPortablePackageDialog(projSnap.project, projSnap.projectDir);
    if (res) {
      setStatus(`Exported portable .vbpkg (${res.assetCount} SHA-256 verified audio files) to ${res.packageDir}`);
    }
  };

  const importPortable = async () => {
    if (!window.vbApi) return;
    setStatus(null);
    try {
      const res = await window.vbApi.importPortablePackageDialog();
      if (!res) return;
      for (const asset of Object.values(res.project.assets || {})) {
        if (asset.absolutePath) {
          await window.vbApi.engineCall('audio.loadSource', {
            sourceId: asset.sourceId,
            filePath: asset.absolutePath
          });
        }
      }
      projectStore.loadProject(res.project, res.projectDir);
      setStatus(`Imported verified package (${res.integrity.verifiedCount} assets intact) to ${res.projectDir}`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Portable import failed.');
    }
  };

  const validateIntegrity = async () => {
    if (!window.vbApi) return;
    const report = await window.vbApi.validateProjectIntegrity(projSnap.projectDir);
    if (report.ok) {
      setStatus(`Integrity OK: ${report.verifiedCount} asset(s) verified cleanly on disk.`);
    } else {
      setStatus(
        `Integrity issues: ${report.missingAssets.length} missing, ${report.corruptedAssets.length} corrupted.`
      );
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', fontSize: 12 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button className="vb-btn vb-btn-primary" onClick={() => void exportPortable()}>
          <FolderArchive size={13} /> Export Portable .vbpkg
        </button>
        <button className="vb-btn" onClick={() => void importPortable()}>
          <FolderInput size={13} /> Import .vbpkg
        </button>
        <button className="vb-btn" onClick={() => void validateIntegrity()}>
          <ShieldCheck size={13} /> Check Integrity
        </button>
      </div>

      {status && <div style={{ fontSize: 11.5, color: 'var(--vb-text-secondary)' }}>{status}</div>}

      <div className="vb-scroll" style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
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
            <div>
              <div style={{ fontWeight: 700 }}>
                {t.name} <span style={{ color: 'var(--vb-accent-primary)', fontSize: 11 }}>({t.genre})</span>
              </div>
              <div style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>{t.description}</div>
            </div>
            <button className="vb-btn" onClick={() => applyTemplate(t.id)} title="Create project from template">
              <FolderPlus size={13} /> Use
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};
