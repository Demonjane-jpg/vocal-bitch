import React, { useEffect, useState } from 'react';
import { RotateCcw, Save, Upload } from 'lucide-react';
import type { GraphicsPerfProfile, PartialRestoreMode, WorkspacePresetFile } from '../../shared/workspaceTypes';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { workspaceStore } from '../stores/workspaceStore';
import { BUILTIN_WORKSPACE_PRESETS } from '../workspace/defaultPresets';
import { BUILTIN_THEMES } from '../theme/themes';

export const WorkspaceSettingsWidget: React.FC<WidgetProps> = () => {
  const [snap, setSnap] = useState(() => workspaceStore.getSnapshot());
  const [savedPresets, setSavedPresets] = useState<WorkspacePresetFile[]>([]);
  const [newName, setNewName] = useState('');
  const [restoreMode, setRestoreMode] = useState<PartialRestoreMode>('replace_all');

  useEffect(() => workspaceStore.subscribe(setSnap), []);

  const refreshPresets = async () => {
    if (!window.vbApi) return;
    const list = await window.vbApi.listWorkspacePresets();
    setSavedPresets(list);
  };

  useEffect(() => {
    void refreshPresets();
  }, []);

  const handleSavePreset = async () => {
    if (!window.vbApi || !newName.trim()) return;
    const preset: WorkspacePresetFile = {
      schemaVersion: 1,
      id: `ws_${Date.now().toString(36)}`,
      name: newName.trim(),
      savedAt: new Date().toISOString(),
      layout: snap.layout,
      themeId: snap.themeId,
      graphicsProfile: snap.graphicsProfile
    };
    await window.vbApi.saveWorkspacePreset(preset);
    setNewName('');
    await refreshPresets();
  };

  const handleExport = async () => {
    if (!window.vbApi) return;
    await window.vbApi.exportWorkspaceDialog({
      schemaVersion: 1,
      id: snap.layout.presetId,
      name: snap.layout.presetName,
      savedAt: new Date().toISOString(),
      layout: snap.layout,
      themeId: snap.themeId,
      graphicsProfile: snap.graphicsProfile
    });
  };

  const handleImport = async () => {
    if (!window.vbApi) return;
    const imported = await window.vbApi.importWorkspaceDialog();
    if (imported) workspaceStore.loadPresetFile(imported, restoreMode);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12 }}>
      <div>
        <div style={{ fontWeight: 700, marginBottom: 5 }}>Theme Engine</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {BUILTIN_THEMES.map((t) => (
            <button
              key={t.id}
              className={`vb-btn ${snap.themeId === t.id ? 'vb-btn-primary' : ''}`}
              onClick={() => workspaceStore.setTheme(t.id)}
              title={t.description}
            >
              {t.name}
            </button>
          ))}
        </div>
      </div>

      <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        <span style={{ fontWeight: 700 }}>Graphics Performance Profile</span>
        <select
          className="vb-select"
          value={snap.graphicsProfile}
          onChange={(e) => workspaceStore.setGraphicsProfile(e.target.value as GraphicsPerfProfile)}
        >
          <option value="max_quality">Maximum Visual Quality</option>
          <option value="balanced">Balanced (Auto-reduce blur during recording)</option>
          <option value="low_resource">Low Resource (Minimal blur & motion)</option>
          <option value="recording_performance">Recording Performance Priority</option>
        </select>
      </label>

      <div>
        <div style={{ fontWeight: 700, marginBottom: 5 }}>Workspace Presets</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {BUILTIN_WORKSPACE_PRESETS.map((p) => (
            <button
              key={p.id}
              className={`vb-btn ${snap.layout.presetId === p.id ? 'vb-btn-primary' : ''}`}
              onClick={() => workspaceStore.loadBuiltinPreset(p.id)}
            >
              {p.name}
            </button>
          ))}
          {savedPresets.map((p) => (
            <button
              key={p.id}
              className="vb-btn"
              onClick={() => workspaceStore.loadPresetFile(p, restoreMode)}
            >
              {p.name}
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 700 }}>Background:</span>
        <select
          className="vb-select"
          value={snap.background.mode}
          onChange={(e) =>
            workspaceStore.setBackground({ mode: e.target.value as 'theme' | 'solid' | 'gradient' })
          }
        >
          <option value="theme">Use Theme Default</option>
          <option value="solid">Custom Solid Color</option>
          <option value="gradient">Custom Gradient</option>
        </select>
        {snap.background.mode === 'solid' && (
          <input
            type="color"
            value={snap.background.customColor}
            onChange={(e) => workspaceStore.setBackground({ customColor: e.target.value })}
          />
        )}
        {snap.background.mode === 'gradient' && (
          <input
            className="vb-input"
            value={snap.background.customGradient}
            onChange={(e) => workspaceStore.setBackground({ customGradient: e.target.value })}
            style={{ flex: 1 }}
          />
        )}
      </div>

      <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ fontWeight: 700 }}>Preset Restore Mode:</span>
        <select
          className="vb-select"
          value={restoreMode}
          onChange={(e) => setRestoreMode(e.target.value as PartialRestoreMode)}
        >
          <option value="replace_all">Full Replace (Layout + Theme)</option>
          <option value="layout_only">Layout Only (Keep Theme)</option>
          <option value="theme_only">Theme Only (Keep Layout)</option>
          <option value="add_missing_widgets">Merge Missing Widgets</option>
        </select>
      </label>

      <div style={{ display: 'flex', gap: 6 }}>
        <input
          className="vb-input"
          placeholder="Save current layout as..."
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          style={{ flex: 1 }}
        />
        <button className="vb-btn" onClick={() => void handleSavePreset()}>
          <Save size={13} /> Save
        </button>
      </div>

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button className="vb-btn" onClick={() => void handleExport()}>
          Export `.vbworkspace.json`
        </button>
        <button className="vb-btn" onClick={() => void handleImport()}>
          <Upload size={13} /> Import
        </button>
        <button className="vb-btn" onClick={() => workspaceStore.restoreDefaultWorkspace()}>
          <RotateCcw size={13} /> Reset Default
        </button>
      </div>
    </div>
  );
};
