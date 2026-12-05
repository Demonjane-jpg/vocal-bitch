import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import type { WorkspacePresetFile } from '../../shared/workspaceTypes';
import { workspaceStore } from '../stores/workspaceStore';
import { projectStore } from '../stores/projectStore';
import { BUILTIN_THEMES } from '../theme/themes';
import { BUILTIN_WORKSPACE_PRESETS } from '../workspace/defaultPresets';
import { WIDGET_REGISTRY } from '../workspace/widgetRegistry';

interface CommandItem {
  id: string;
  label: string;
  category: string;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNewProject?: () => void;
  onOpenProject?: () => void;
  onSaveProject?: (saveAs?: boolean) => void;
  onStopAll?: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  onNewProject,
  onOpenProject,
  onSaveProject,
  onStopAll
}) => {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const [wsSnap, setWsSnap] = useState(() => workspaceStore.getSnapshot());
  const [savedPresets, setSavedPresets] = useState<WorkspacePresetFile[]>([]);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => workspaceStore.subscribe(setWsSnap), []);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIdx(0);
    window.vbApi
      ?.listWorkspacePresets()
      .then((list) => {
        if (Array.isArray(list)) setSavedPresets(list);
      })
      .catch(() => undefined);
  }, [open]);

  const commands = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [
      {
        id: 'cmd_stop',
        label: 'Stop Playback & Commit Recording',
        category: 'Transport',
        run: () => {
          if (onStopAll) onStopAll();
          else void projectStore.stopAndCommitRecording();
        }
      },
      {
        id: 'cmd_play',
        label: 'Play / Resume',
        category: 'Transport',
        run: () => {
          window.vbApi?.engineCall('transport.play').catch(() => undefined);
        }
      },
      {
        id: 'cmd_pause',
        label: 'Pause Playback',
        category: 'Transport',
        run: () => {
          window.vbApi?.engineCall('transport.pause').catch(() => undefined);
        }
      },
      {
        id: 'cmd_proj_new',
        label: 'New Project',
        category: 'Project',
        run: () => onNewProject?.()
      },
      {
        id: 'cmd_proj_open',
        label: 'Open Project Folder (.vbproj)',
        category: 'Project',
        run: () => onOpenProject?.()
      },
      {
        id: 'cmd_proj_save',
        label: 'Save Project',
        category: 'Project',
        run: () => onSaveProject?.(false)
      },
      {
        id: 'cmd_proj_save_as',
        label: 'Save Project As...',
        category: 'Project',
        run: () => onSaveProject?.(true)
      },
      {
        id: 'cmd_proj_undo',
        label: 'Undo Audio/Project Edit',
        category: 'Project',
        run: () => projectStore.undo()
      },
      {
        id: 'cmd_proj_redo',
        label: 'Redo Audio/Project Edit',
        category: 'Project',
        run: () => projectStore.redo()
      },
      {
        id: 'cmd_ws_lock',
        label: wsSnap.layout.workspaceLocked ? 'Unlock Workspace Layout' : 'Lock Workspace Layout',
        category: 'Workspace',
        run: () => workspaceStore.toggleWorkspaceLocked()
      },
      {
        id: 'cmd_ws_undo',
        label: 'Undo Workspace Layout Change',
        category: 'Workspace',
        run: () => workspaceStore.undoLayout()
      },
      {
        id: 'cmd_ws_redo',
        label: 'Redo Workspace Layout Change',
        category: 'Workspace',
        run: () => workspaceStore.redoLayout()
      },
      {
        id: 'cmd_ws_reset',
        label: 'Restore Default Workspace',
        category: 'Workspace',
        run: () => workspaceStore.restoreDefaultWorkspace()
      }
    ];

    for (const w of Object.values(WIDGET_REGISTRY)) {
      list.push({
        id: `open_${w.type}`,
        label: `Open / Focus ${w.title}`,
        category: 'Widgets',
        run: () => workspaceStore.openOrFocusWidget(w.type)
      });
    }

    for (const p of BUILTIN_WORKSPACE_PRESETS) {
      list.push({
        id: `preset_${p.id}`,
        label: `Switch Workspace: ${p.name}`,
        category: 'Layouts',
        run: () => workspaceStore.loadBuiltinPreset(p.id)
      });
    }

    for (const sp of savedPresets) {
      list.push({
        id: `saved_preset_${sp.id}`,
        label: `Saved Layout: ${sp.name}`,
        category: 'Layouts',
        run: () => workspaceStore.loadPresetFile(sp, 'replace_all')
      });
    }

    for (const t of [...BUILTIN_THEMES, ...wsSnap.customThemes]) {
      list.push({
        id: `theme_${t.id}`,
        label: `Theme: ${t.name}`,
        category: 'Themes',
        run: () => workspaceStore.setTheme(t.id)
      });
    }

    return list;
  }, [
    onNewProject,
    onOpenProject,
    onSaveProject,
    onStopAll,
    savedPresets,
    wsSnap.customThemes,
    wsSnap.layout.workspaceLocked
  ]);

  const q = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      commands.filter(
        (c) => !q || c.label.toLowerCase().includes(q) || c.category.toLowerCase().includes(q)
      ),
    [commands, q]
  );

  useEffect(() => {
    setActiveIdx(0);
  }, [q]);

  useEffect(() => {
    const btn = listRef.current?.children[activeIdx] as HTMLElement | undefined;
    btn?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIdx]);

  if (!open) return null;

  const safeIdx = filtered.length > 0 ? Math.min(activeIdx, filtered.length - 1) : -1;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(10, 8, 22, 0.48)',
        zIndex: 1000,
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'flex-start',
        paddingTop: 72
      }}
    >
      <div
        className="vb-glass-panel"
        onClick={(e) => e.stopPropagation()}
        style={{ width: 520, maxWidth: '92vw', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Search size={15} />
          <input
            autoFocus
            className="vb-input"
            aria-label="Search commands"
            placeholder="Search widgets, layouts, themes, or transport commands..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown' && filtered.length > 0) {
                e.preventDefault();
                setActiveIdx((i) => (i + 1) % filtered.length);
              } else if (e.key === 'ArrowUp' && filtered.length > 0) {
                e.preventDefault();
                setActiveIdx((i) => (i - 1 + filtered.length) % filtered.length);
              } else if (e.key === 'Enter' && safeIdx >= 0 && filtered[safeIdx]) {
                e.preventDefault();
                filtered[safeIdx].run();
                onClose();
              }
            }}
            style={{ flex: 1 }}
          />
        </div>

        <div
          ref={listRef}
          className="vb-scroll"
          style={{ maxHeight: 320, display: 'flex', flexDirection: 'column', gap: 4 }}
        >
          {filtered.length === 0 ? (
            <div style={{ padding: 16, textAlign: 'center', fontSize: 12, color: 'var(--vb-text-muted)' }}>
              No commands match &ldquo;{query}&rdquo;.
            </div>
          ) : (
            filtered.map((c, idx) => {
              const isSelected = idx === safeIdx;
              return (
                <button
                  key={c.id}
                  className={`vb-btn ${isSelected ? 'vb-btn-primary' : ''}`}
                  style={{ justifyContent: 'space-between', width: '100%' }}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => {
                    c.run();
                    onClose();
                  }}
                >
                  <span>{c.label}</span>
                  <span
                    style={{
                      fontSize: 10.5,
                      color: isSelected ? 'var(--vb-on-accent-text)' : 'var(--vb-text-muted)',
                      opacity: isSelected ? 0.85 : 1
                    }}
                  >
                    {c.category}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
