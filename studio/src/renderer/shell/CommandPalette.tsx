import React, { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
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
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({ open, onClose }) => {
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (open) setQuery('');
  }, [open]);

  const commands = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [
      {
        id: 'cmd_stop',
        label: 'Stop Playback & Recording',
        category: 'Transport',
        run: () => void window.vbApi?.engineCall('transport.stop')
      },
      {
        id: 'cmd_play',
        label: 'Play / Resume',
        category: 'Transport',
        run: () => void window.vbApi?.engineCall('transport.play')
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

    for (const t of BUILTIN_THEMES) {
      list.push({
        id: `theme_${t.id}`,
        label: `Theme: ${t.name}`,
        category: 'Themes',
        run: () => workspaceStore.setTheme(t.id)
      });
    }

    return list;
  }, []);

  if (!open) return null;

  const q = query.trim().toLowerCase();
  const filtered = commands.filter(
    (c) => !q || c.label.toLowerCase().includes(q) || c.category.toLowerCase().includes(q)
  );

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(10, 8, 22, 0.42)',
        zIndex: 200,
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
            placeholder="Search widgets, layouts, themes, or transport commands..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'Enter' && filtered[0]) {
                filtered[0].run();
                onClose();
              }
            }}
            style={{ flex: 1 }}
          />
        </div>

        <div className="vb-scroll" style={{ maxHeight: 300, display: 'flex', flexDirection: 'column', gap: 4 }}>
          {filtered.map((c) => (
            <button
              key={c.id}
              className="vb-btn"
              style={{ justifyContent: 'space-between', width: '100%' }}
              onClick={() => {
                c.run();
                onClose();
              }}
            >
              <span>{c.label}</span>
              <span style={{ fontSize: 10.5, color: 'var(--vb-text-muted)' }}>{c.category}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
