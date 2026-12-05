import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCcw, Save, Trash2, Upload } from 'lucide-react';
import type { GraphicsPerfProfile, PartialRestoreMode, WorkspacePresetFile } from '../../shared/workspaceTypes';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { workspaceStore } from '../stores/workspaceStore';
import { BUILTIN_WORKSPACE_PRESETS } from '../workspace/defaultPresets';
import { BUILTIN_THEMES } from '../theme/themes';

interface StatusMsg {
  text: string;
  tone: 'info' | 'success' | 'error';
}

function toSafeHex(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed;
  return fallback;
}

function isValidCssBackground(val: string): boolean {
  const trimmed = val.trim();
  if (!trimmed) return false;
  if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function') {
    return CSS.supports('background', trimmed);
  }
  return /^(linear-gradient|radial-gradient|conic-gradient|#[0-9a-fA-F]{3,8}|rgba?\()/i.test(trimmed);
}

export const WorkspaceSettingsWidget: React.FC<WidgetProps> = () => {
  const [snap, setSnap] = useState(() => workspaceStore.getSnapshot());
  const [savedPresets, setSavedPresets] = useState<WorkspacePresetFile[]>([]);
  const [newName, setNewName] = useState('');
  const [restoreMode, setRestoreMode] = useState<PartialRestoreMode>('replace_all');
  const [gradientDraft, setGradientDraft] = useState(() => snap.background.customGradient);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<StatusMsg | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const unsub = workspaceStore.subscribe((next) => {
      setSnap(next);
    });
    return () => {
      mountedRef.current = false;
      unsub();
    };
  }, []);

  useEffect(() => {
    setGradientDraft(snap.background.customGradient);
  }, [snap.background.customGradient]);

  const refreshPresets = useCallback(async () => {
    if (!window.vbApi) return;
    try {
      const list = await window.vbApi.listWorkspacePresets();
      if (mountedRef.current) {
        setSavedPresets(Array.isArray(list) ? list : []);
      }
    } catch (e) {
      if (mountedRef.current) {
        setStatus({
          text: e instanceof Error ? e.message : 'Unable to load saved workspace presets.',
          tone: 'error'
        });
      }
    }
  }, []);

  useEffect(() => {
    void refreshPresets();
  }, [refreshPresets]);

  const handleSavePreset = async () => {
    const trimmed = newName.trim();
    if (!window.vbApi || !trimmed || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const id = `ws_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const preset: WorkspacePresetFile = {
        schemaVersion: 1,
        id,
        name: trimmed,
        savedAt: new Date().toISOString(),
        layout: {
          ...snap.layout,
          presetId: id,
          presetName: trimmed,
          detachedWindows: []
        },
        themeId: snap.themeId,
        customThemes: snap.customThemes,
        graphicsProfile: snap.graphicsProfile,
        background: snap.background
      };
      await window.vbApi.saveWorkspacePreset(preset);
      if (!mountedRef.current) return;
      setNewName('');
      setStatus({ text: `Saved workspace preset '${trimmed}'.`, tone: 'success' });
      await refreshPresets();
    } catch (e) {
      if (mountedRef.current) {
        setStatus({
          text: e instanceof Error ? e.message : 'Failed to save workspace preset.',
          tone: 'error'
        });
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleDeletePreset = async (preset: WorkspacePresetFile) => {
    if (!window.vbApi || busy) return;
    setBusy(true);
    setConfirmDeleteId(null);
    setStatus(null);
    try {
      await window.vbApi.deleteWorkspacePreset(preset.id);
      if (!mountedRef.current) return;
      setStatus({ text: `Deleted saved preset '${preset.name}'.`, tone: 'info' });
      await refreshPresets();
    } catch (e) {
      if (mountedRef.current) {
        setStatus({
          text: e instanceof Error ? e.message : 'Failed to delete preset.',
          tone: 'error'
        });
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleExport = async () => {
    if (!window.vbApi || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const exported = await window.vbApi.exportWorkspaceDialog({
        schemaVersion: 1,
        id: snap.layout.presetId,
        name: snap.layout.presetName,
        savedAt: new Date().toISOString(),
        layout: { ...snap.layout, detachedWindows: [] },
        themeId: snap.themeId,
        customThemes: snap.customThemes,
        graphicsProfile: snap.graphicsProfile,
        background: snap.background
      });
      if (mountedRef.current && exported) {
        setStatus({ text: 'Exported workspace preset JSON.', tone: 'success' });
      }
    } catch (e) {
      if (mountedRef.current) {
        setStatus({
          text: e instanceof Error ? e.message : 'Workspace export failed.',
          tone: 'error'
        });
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleImport = async () => {
    if (!window.vbApi || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const imported = await window.vbApi.importWorkspaceDialog();
      if (!mountedRef.current || !imported) return;
      workspaceStore.loadPresetFile(imported, restoreMode);
      setStatus({ text: `Imported workspace '${imported.name}'.`, tone: 'success' });
    } catch (e) {
      if (mountedRef.current) {
        setStatus({
          text: e instanceof Error ? e.message : 'Workspace import failed (invalid file).',
          tone: 'error'
        });
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const applyGradient = (raw: string) => {
    if (!isValidCssBackground(raw)) {
      setStatus({
        text: 'Invalid CSS background gradient (example: linear-gradient(135deg, #2a1b4e 0%, #10182b 100%)).',
        tone: 'error'
      });
      return;
    }
    workspaceStore.setBackground({ customGradient: raw.trim() });
    setStatus({ text: 'Applied custom background gradient.', tone: 'success' });
  };

  const allThemes = [...BUILTIN_THEMES, ...snap.customThemes];
  const statusColor =
    status?.tone === 'error'
      ? 'var(--vb-danger)'
      : status?.tone === 'success'
      ? 'var(--vb-success)'
      : 'var(--vb-text-secondary)';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0, fontSize: 12 }}>
      <div>
        <div style={{ fontWeight: 700, marginBottom: 5 }}>
          Theme Engine ({allThemes.length})
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {allThemes.map((t) => (
            <button
              key={t.id}
              className={`vb-btn ${snap.themeId === t.id ? 'vb-btn-primary' : ''}`}
              onClick={() => workspaceStore.setTheme(t.id)}
              title={t.description || t.name}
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
          <option value="low_resource">Low Resource (Minimal blur &amp; motion)</option>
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
              disabled={restoreMode === 'theme_only'}
              title={
                restoreMode === 'theme_only'
                  ? 'Built-in layout presets do not change theme; switch Restore Mode to apply.'
                  : p.name
              }
              onClick={() => {
                workspaceStore.loadBuiltinPreset(p.id, restoreMode);
                setStatus({ text: `Loaded '${p.name}' (${restoreMode.replace(/_/g, ' ')}).`, tone: 'info' });
              }}
            >
              {p.name}
            </button>
          ))}
          {savedPresets.map((p) => (
            <div key={p.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
              <button
                className={`vb-btn ${snap.layout.presetId === p.id ? 'vb-btn-primary' : ''}`}
                disabled={busy}
                onClick={() => {
                  workspaceStore.loadPresetFile(p, restoreMode);
                  setStatus({ text: `Loaded saved preset '${p.name}'.`, tone: 'info' });
                }}
              >
                {p.name}
              </button>
              {confirmDeleteId === p.id ? (
                <>
                  <button
                    className="vb-btn"
                    style={{ background: 'var(--vb-danger)', color: '#FFFFFF', padding: '3px 6px', fontSize: 10.5 }}
                    disabled={busy}
                    onClick={() => void handleDeletePreset(p)}
                  >
                    Del
                  </button>
                  <button
                    className="vb-btn"
                    style={{ padding: '3px 6px', fontSize: 10.5 }}
                    onClick={() => setConfirmDeleteId(null)}
                  >
                    No
                  </button>
                </>
              ) : (
                <button
                  className="vb-btn-icon"
                  disabled={busy}
                  title={`Delete saved preset '${p.name}'`}
                  aria-label={`Delete saved preset ${p.name}`}
                  onClick={() => setConfirmDeleteId(p.id)}
                >
                  <Trash2 size={11} />
                </button>
              )}
            </div>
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
            aria-label="Custom solid background color"
            value={toSafeHex(snap.background.customColor, '#1a152e')}
            onChange={(e) => workspaceStore.setBackground({ customColor: e.target.value })}
          />
        )}
        {snap.background.mode === 'gradient' && (
          <input
            className="vb-input"
            aria-label="Custom CSS background gradient"
            placeholder="linear-gradient(135deg, #2a1b4e 0%, #10182b 100%)"
            value={gradientDraft}
            onChange={(e) => setGradientDraft(e.target.value)}
            onBlur={() => applyGradient(gradientDraft)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                applyGradient(gradientDraft);
                e.currentTarget.blur();
              }
            }}
            style={{ flex: 1, minWidth: 150 }}
          />
        )}
      </div>

      <label style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
        <span style={{ fontWeight: 700 }}>Preset Restore Mode:</span>
        <select
          className="vb-select"
          style={{ minWidth: 0, flex: '1 1 180px' }}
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
          style={{ flex: 1, minWidth: 0 }}
        />
        <button
          className="vb-btn"
          style={{ flexShrink: 0 }}
          disabled={busy || !newName.trim()}
          onClick={() => void handleSavePreset()}
        >
          <Save size={13} /> Save
        </button>
      </div>

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button className="vb-btn" disabled={busy} onClick={() => void handleExport()}>
          Export .vbworkspace.json
        </button>
        <button className="vb-btn" disabled={busy} onClick={() => void handleImport()}>
          <Upload size={13} /> Import
        </button>
        <button
          className="vb-btn"
          title="Resets widget arrangement to the default All-In-One layout without changing your active theme"
          onClick={() => {
            workspaceStore.restoreDefaultWorkspace();
            setStatus({ text: 'Restored default widget layout.', tone: 'info' });
          }}
        >
          <RotateCcw size={13} /> Reset Layout
        </button>
      </div>

      {status && (
        <div style={{ fontSize: 11.5, color: statusColor, overflowWrap: 'anywhere' }}>{status.text}</div>
      )}
    </div>
  );
};
