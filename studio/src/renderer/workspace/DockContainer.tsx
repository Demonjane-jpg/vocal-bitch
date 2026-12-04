import React, { useRef, useState } from 'react';
import type { DockDropZone, DockNode, SplitNode, TabGroupNode, WidgetLeafNode } from '../../shared/workspaceTypes';
import { workspaceStore } from '../stores/workspaceStore';
import { WidgetFrame } from './WidgetFrame';
import { getWidgetMeta } from './widgetRegistry';

interface DockContainerProps {
  node: DockNode | null;
  maximizedWidgetId?: string | null;
}

function computeZoneFromPointer(rect: DOMRect, x: number, y: number): DockDropZone {
  const rx = (x - rect.left) / Math.max(1, rect.width);
  const ry = (y - rect.top) / Math.max(1, rect.height);
  if (rx < 0.22) return 'left';
  if (rx > 0.78) return 'right';
  if (ry < 0.22) return 'top';
  if (ry > 0.78) return 'bottom';
  return 'center';
}

function getPreviewStyle(zone: DockDropZone): React.CSSProperties {
  switch (zone) {
    case 'left':
      return { left: 4, top: 4, bottom: 4, width: '48%' };
    case 'right':
      return { right: 4, top: 4, bottom: 4, width: '48%' };
    case 'top':
      return { left: 4, right: 4, top: 4, height: '48%' };
    case 'bottom':
      return { left: 4, right: 4, bottom: 4, height: '48%' };
    case 'center':
    default:
      return { left: 8, right: 8, top: 8, bottom: 8 };
  }
}

const DockLeafDropWrapper: React.FC<{
  targetId: string;
  children: React.ReactNode;
}> = ({ targetId, children }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [hoverZone, setHoverZone] = useState<DockDropZone | null>(null);

  const handleDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('text/vb-widget-id')) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    if (ref.current) {
      const rect = ref.current.getBoundingClientRect();
      setHoverZone(computeZoneFromPointer(rect, e.clientX, e.clientY));
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    const widgetId = e.dataTransfer.getData('text/vb-widget-id');
    if (!widgetId) return;
    e.preventDefault();
    e.stopPropagation();
    const zone = hoverZone ?? 'center';
    setHoverZone(null);
    if (widgetId !== targetId) {
      workspaceStore.dockWidget(widgetId, targetId, zone);
    }
  };

  return (
    <div
      ref={ref}
      onDragOver={handleDragOver}
      onDragLeave={() => setHoverZone(null)}
      onDrop={handleDrop}
      style={{ position: 'relative', width: '100%', height: '100%', minWidth: 0, minHeight: 0 }}
    >
      {children}
      {hoverZone && <div className="vb-drop-preview" style={getPreviewStyle(hoverZone)} />}
    </div>
  );
};

const TabGroupView: React.FC<{ group: TabGroupNode }> = ({ group }) => {
  const active = group.tabs.find((t) => t.id === group.activeWidgetId) ?? group.tabs[0];
  if (!active) return null;

  return (
    <DockLeafDropWrapper targetId={group.id}>
      <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', minHeight: 0 }}>
        {/* Tab Bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            padding: '4px 6px 0 6px',
            overflowX: 'auto',
            flexShrink: 0
          }}
        >
          {group.tabs.map((tab) => {
            const meta = getWidgetMeta(tab.widgetType);
            const isActive = tab.id === active.id;
            return (
              <button
                key={tab.id}
                draggable={!tab.locked}
                onDragStart={(e) => {
                  e.dataTransfer.setData('text/vb-widget-id', tab.id);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onClick={() => workspaceStore.selectTab(group.id, tab.id)}
                className="vb-btn"
                style={{
                  padding: '4px 10px',
                  borderBottomLeftRadius: 0,
                  borderBottomRightRadius: 0,
                  fontSize: 11.5,
                  background: isActive ? 'var(--vb-surface-elevated)' : 'var(--vb-surface-muted)',
                  borderColor: isActive ? 'var(--vb-accent-primary)' : 'var(--vb-border)',
                  opacity: isActive ? 1 : 0.78
                }}
              >
                {meta.icon}
                <span>{tab.title ?? meta.title}</span>
              </button>
            );
          })}
        </div>
        <div style={{ flex: 1, minHeight: 0 }}>
          <WidgetFrame widget={active} />
        </div>
      </div>
    </DockLeafDropWrapper>
  );
};

const SplitView: React.FC<{ split: SplitNode; maximizedWidgetId?: string | null }> = ({
  split,
  maximizedWidgetId
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const isHoriz = split.orientation === 'horizontal';

  const startResize = (dividerIndex: number, e: React.MouseEvent) => {
    e.preventDefault();
    const container = containerRef.current;
    if (!container) return;

    const preSnapshot = workspaceStore.getSnapshot().layout;
    const rect = container.getBoundingClientRect();
    const totalPx = isHoriz ? rect.width : rect.height;
    let lastPos = isHoriz ? e.clientX : e.clientY;

    const onMove = (ev: MouseEvent) => {
      const currPos = isHoriz ? ev.clientX : ev.clientY;
      const deltaPx = currPos - lastPos;
      lastPos = currPos;
      if (totalPx > 20 && Math.abs(deltaPx) > 0) {
        workspaceStore.resizeSplit(split.id, dividerIndex, deltaPx / totalPx);
      }
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      workspaceStore.commitResizeUndoSnapshot(preSnapshot);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div
      ref={containerRef}
      style={{
        display: 'flex',
        flexDirection: isHoriz ? 'row' : 'column',
        width: '100%',
        height: '100%',
        minWidth: 0,
        minHeight: 0
      }}
    >
      {split.children.map((child, idx) => {
        const size = split.sizes[idx] ?? 1 / split.children.length;
        return (
          <React.Fragment key={child.id}>
            <div
              style={{
                flex: `${size} 1 0%`,
                minWidth: 0,
                minHeight: 0,
                display: 'flex'
              }}
            >
              <DockContainer node={child} maximizedWidgetId={maximizedWidgetId} />
            </div>
            {idx < split.children.length - 1 && (
              <div
                className="vb-split-gutter"
                onMouseDown={(e) => startResize(idx, e)}
                style={{ cursor: isHoriz ? 'col-resize' : 'row-resize' }}
                title="Drag to resize panels"
              />
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
};

export const DockContainer: React.FC<DockContainerProps> = ({ node, maximizedWidgetId }) => {
  if (!node) {
    return (
      <div
        className="vb-glass-panel"
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'column',
          gap: 10
        }}
      >
        <p style={{ margin: 0, color: 'var(--vb-text-secondary)', fontSize: 13 }}>
          No widgets docked in this workspace.
        </p>
        <button className="vb-btn vb-btn-primary" onClick={() => workspaceStore.restoreDefaultWorkspace()}>
          Restore Default Workspace
        </button>
      </div>
    );
  }

  if (node.kind === 'widget') {
    const leaf = node as WidgetLeafNode;
    return (
      <DockLeafDropWrapper targetId={leaf.id}>
        <WidgetFrame widget={leaf} isMaximized={maximizedWidgetId === leaf.id} />
      </DockLeafDropWrapper>
    );
  }

  if (node.kind === 'tabs') {
    return <TabGroupView group={node} />;
  }

  return <SplitView split={node} maximizedWidgetId={maximizedWidgetId} />;
};
