import React, { useEffect, useState } from 'react';
import { CopyPlus, Crosshair, Plus, RotateCcw, Search, X } from 'lucide-react';
import type { WidgetTypeId } from '../../shared/workspaceTypes';
import { workspaceStore } from '../stores/workspaceStore';
import { collectWidgets } from '../workspace/layoutModel';
import { WIDGET_REGISTRY, type WidgetProps } from '../workspace/widgetRegistry';

type WidgetPresenceStatus =
  | 'Docked'
  | 'Docked (Hidden)'
  | 'Floating'
  | 'Minimized'
  | 'Detached Window'
  | 'Closed';

export const WidgetLibraryWidget: React.FC<WidgetProps> = () => {
  const [snap, setSnap] = useState(() => workspaceStore.getSnapshot());
  const [query, setQuery] = useState('');

  useEffect(() => workspaceStore.subscribe(setSnap), []);

  const openDocked = collectWidgets(snap.layout.mainRoot);
  const snapshotDocked = snap.layout.maximized
    ? collectWidgets(snap.layout.maximized.snapshotMainRoot)
    : [];

  const items = Object.values(WIDGET_REGISTRY).filter((w) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      w.title.toLowerCase().includes(q) ||
      w.category.toLowerCase().includes(q) ||
      w.description.toLowerCase().includes(q)
    );
  });

  const getStatus = (type: WidgetTypeId): WidgetPresenceStatus => {
    if (openDocked.some((w) => w.widgetType === type)) return 'Docked';
    if (snap.layout.floating.some((f) => f.widget.widgetType === type)) return 'Floating';
    if (snap.layout.minimized.some((m) => m.widget.widgetType === type)) return 'Minimized';
    if (
      snap.layout.detachedWindows.some((d) =>
        collectWidgets(d.root).some((w) => w.widgetType === type)
      )
    ) {
      return 'Detached Window';
    }
    if (snapshotDocked.some((w) => w.widgetType === type)) return 'Docked (Hidden)';
    return 'Closed';
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', minWidth: 0 }}>
      <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
        <Search
          size={13}
          style={{
            position: 'absolute',
            left: 9,
            color: 'var(--vb-text-muted)',
            pointerEvents: 'none'
          }}
        />
        <input
          className="vb-input"
          aria-label="Search widgets"
          placeholder="Search widgets..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ width: '100%', paddingLeft: 28, paddingRight: query ? 28 : 10 }}
        />
        {query && (
          <button
            className="vb-btn-icon"
            aria-label="Clear widget search"
            onClick={() => setQuery('')}
            style={{ position: 'absolute', right: 4, padding: 2 }}
          >
            <X size={12} />
          </button>
        )}
      </div>

      <div className="vb-scroll" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {items.length === 0 && (
          <div style={{ color: 'var(--vb-text-muted)', fontSize: 11.5, padding: 8, textAlign: 'center' }}>
            No widgets match &ldquo;{query.trim()}&rdquo;.
          </div>
        )}

        {items.map((meta) => {
          const status = getStatus(meta.type);
          const isOpen = status !== 'Closed';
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
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 6,
                    fontSize: 12,
                    fontWeight: 700
                  }}
                >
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
              <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                {meta.allowMultiple && isOpen && (
                  <button
                    className="vb-btn"
                    title={`Open an additional ${meta.title} instance`}
                    onClick={() => workspaceStore.openNewWidgetInstance(meta.type)}
                  >
                    <CopyPlus size={12} /> New
                  </button>
                )}
                <button
                  className="vb-btn"
                  style={{ flexShrink: 0 }}
                  onClick={() => workspaceStore.openOrFocusWidget(meta.type)}
                >
                  {status === 'Closed' ? (
                    <>
                      <Plus size={12} /> Open
                    </>
                  ) : status === 'Minimized' ? (
                    <>
                      <RotateCcw size={12} /> Restore
                    </>
                  ) : (
                    <>
                      <Crosshair size={12} /> Focus
                    </>
                  )}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
