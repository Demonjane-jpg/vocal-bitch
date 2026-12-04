import React, { useEffect, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import type { WidgetTypeId } from '../../shared/workspaceTypes';
import { workspaceStore } from '../stores/workspaceStore';
import { collectWidgets } from '../workspace/layoutModel';
import { WIDGET_REGISTRY, type WidgetProps } from '../workspace/widgetRegistry';

export const WidgetLibraryWidget: React.FC<WidgetProps> = () => {
  const [snap, setSnap] = useState(() => workspaceStore.getSnapshot());
  const [query, setQuery] = useState('');

  useEffect(() => workspaceStore.subscribe(setSnap), []);

  const openDocked = collectWidgets(snap.layout.mainRoot);
  const items = Object.values(WIDGET_REGISTRY).filter((w) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      w.title.toLowerCase().includes(q) ||
      w.category.toLowerCase().includes(q) ||
      w.description.toLowerCase().includes(q)
    );
  });

  const getStatus = (type: WidgetTypeId): string => {
    if (openDocked.some((w) => w.widgetType === type)) return 'Docked';
    if (snap.layout.floating.some((f) => f.widget.widgetType === type)) return 'Floating';
    if (snap.layout.minimized.some((m) => m.widget.widgetType === type)) return 'Minimized';
    if (snap.layout.detachedWindows.some((d) => collectWidgets(d.root).some((w) => w.widgetType === type)))
      return 'Detached Window';
    return 'Closed';
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%' }}>
      <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
        <Search size={13} style={{ position: 'absolute', left: 9, color: 'var(--vb-text-muted)' }} />
        <input
          className="vb-input"
          placeholder="Search widgets..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ width: '100%', paddingLeft: 28 }}
        />
      </div>

      <div className="vb-scroll" style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {items.map((meta) => {
          const status = getStatus(meta.type);
          return (
            <div
              key={meta.type}
              style={{
                padding: 8,
                borderRadius: 10,
                background: 'var(--vb-surface-muted)',
                border: '1px solid var(--vb-border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700 }}>
                  {meta.icon}
                  <span>{meta.title}</span>
                  <span style={{ fontSize: 10.5, color: 'var(--vb-text-muted)', fontWeight: 500 }}>
                    ({status})
                  </span>
                </div>
                <div style={{ fontSize: 11, color: 'var(--vb-text-secondary)', marginTop: 2 }}>
                  {meta.description}
                </div>
              </div>
              <button
                className="vb-btn"
                onClick={() => workspaceStore.openOrFocusWidget(meta.type)}
              >
                <Plus size={12} /> {status === 'Closed' ? 'Open' : status === 'Minimized' ? 'Restore' : 'Focus'}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};
