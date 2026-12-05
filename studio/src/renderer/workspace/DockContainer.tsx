import React, { useEffect, useRef, useState } from 'react';
import type { DockDropZone, DockNode, SplitNode, TabGroupNode, WidgetLeafNode } from '../../shared/workspaceTypes';
import { workspaceStore } from '../stores/workspaceStore';
import { WidgetFrame } from './WidgetFrame';
import { getWidgetMeta } from './widgetRegistry';

interface DockContainerProps {
  node: DockNode | null;
  maximizedWidgetId?: string | null;
  isRoot?: boolean;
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

function computeEdgeZone(rect: DOMRect, x: number, y: number): DockDropZone | null {
  const margin = 16;
  if (x - rect.left <= margin) return 'edge-left';
  if (rect.right - x <= margin) return 'edge-right';
  if (y - rect.top <= margin) return 'edge-top';
  if (rect.bottom - y <= margin) return 'edge-bottom';
  return null;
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
    case 'edge-left':
      return { left: 2, top: 2, bottom: 2, width: '26%' };
    case 'edge-right':
      return { right: 2, top: 2, bottom: 2, width: '26%' };
    case 'edge-top':
      return { left: 2, right: 2, top: 2, height: '26%' };
    case 'edge-bottom':
      return { left: 2, right: 2, bottom: 2, height: '26%' };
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
    if (workspaceStore.isArrangementLocked()) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    if (ref.current) {
      const rect = ref.current.getBoundingClientRect();
      setHoverZone(computeZoneFromPointer(rect, e.clientX, e.clientY));
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    // Ignore child-to-child transitions inside the same dock leaf (prevents flicker!)
    if (ref.current && e.relatedTarget instanceof Node && ref.current.contains(e.relatedTarget)) {
      return;
    }
    setHoverZone(null);
  };

  const handleDrop = (e: React.DragEvent) => {
    const widgetId = e.dataTransfer.getData('text/vb-widget-id');
    if (!widgetId) return;
    e.preventDefault();
    e.stopPropagation();
    const zone = ref.current
      ? computeZoneFromPointer(ref.current.getBoundingClientRect(), e.clientX, e.clientY)
      : hoverZone ?? 'center';
    setHoverZone(null);
    if (widgetId !== targetId) {
      workspaceStore.dockWidget(widgetId, targetId, zone);
    }
  };

  return (
    <div
      ref={ref}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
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
  const lockedAll = workspaceStore.isArrangementLocked();
  if (!active) return null;

  return (
    <DockLeafDropWrapper targetId={group.id}>
      <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', minHeight: 0, minWidth: 0 }}>
        {/* Scrollable Tab Bar */}
        <div
          className="vb-scroll"
          role="tablist"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            padding: '4px 6px 2px 6px',
            overflowX: 'auto',
            overflowY: 'hidden',
            flexShrink: 0
          }}
        >
          {group.tabs.map((tab) => {
            const meta = getWidgetMeta(tab.widgetType);
            const isActive = tab.id === active.id;
            return (
              <button
                key={tab.id}
                role="tab"
                aria-selected={isActive}
                draggable={!tab.locked && !lockedAll}
                onDragStart={(e) => {
                  if (tab.locked || workspaceStore.isArrangementLocked()) {
                    e.preventDefault();
                    return;
                  }
                  e.dataTransfer.setData('text/vb-widget-id', tab.id);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onClick={() => workspaceStore.selectTab(group.id, tab.id)}
                className="vb-btn"
                style={{
                  padding: '4px 9px',
                  borderBottomLeftRadius: 0,
                  borderBottomRightRadius: 0,
                  fontSize: 11,
                  flexShrink: 0,
                  whiteSpace: 'nowrap',
                  background: isActive ? 'var(--vb-surface-elevated)' : 'var(--vb-surface-muted)',
                  borderColor: isActive ? 'var(--vb-accent-primary)' : 'var(--vb-border)',
                  opacity: isActive ? 1 : 0.82
                }}
              >
                {meta.icon}
                <span>{tab.title ?? meta.title}</span>
              </button>
            );
          })}
        </div>
        <div style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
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
  const activeCleanupRef = useRef<(() => void) | null>(null);
  const isHoriz = split.orientation === 'horizontal';
  const locked = workspaceStore.isArrangementLocked();

  useEffect(() => {
    return () => {
      activeCleanupRef.current?.();
      activeCleanupRef.current = null;
    };
  }, []);

  const startResize = (dividerIndex: number, e: React.MouseEvent) => {
    if (workspaceStore.isArrangementLocked()) return;
    e.preventDefault();
    const container = containerRef.current;
    if (!container) return;

    activeCleanupRef.current?.();

    const preSnapshot = workspaceStore.getSnapshot().layout;
    const rect = container.getBoundingClientRect();
    const gutterCount = Math.max(0, split.children.length - 1);
    const totalPx = Math.max(20, (isHoriz ? rect.width : rect.height) - gutterCount * 6);
    let lastPos = isHoriz ? e.clientX : e.clientY;
    let moved = false;

    const onMove = (ev: MouseEvent) => {
      const currPos = isHoriz ? ev.clientX : ev.clientY;
      const deltaPx = currPos - lastPos;
      lastPos = currPos;
      if (Math.abs(deltaPx) > 0) {
        moved = true;
        workspaceStore.resizeSplit(split.id, dividerIndex, deltaPx / totalPx);
      }
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      activeCleanupRef.current = null;
    };

    const onUp = () => {
      cleanup();
      if (moved) {
        workspaceStore.commitResizeUndoSnapshot(preSnapshot);
      }
    };

    activeCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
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
                style={{ cursor: locked ? 'default' : isHoriz ? 'col-resize' : 'row-resize' }}
                title={locked ? 'Workspace locked' : 'Drag to resize panels'}
              />
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
};

export const DockContainer: React.FC<DockContainerProps> = ({ node, maximizedWidgetId, isRoot = false }) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const [edgeZone, setEdgeZone] = useState<DockDropZone | null>(null);
  const [emptyHover, setEmptyHover] = useState(false);

  if (!node) {
    return (
      <div
        className="vb-glass-panel"
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('text/vb-widget-id') || workspaceStore.isArrangementLocked()) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          setEmptyHover(true);
        }}
        onDragLeave={() => setEmptyHover(false)}
        onDrop={(e) => {
          const widgetId = e.dataTransfer.getData('text/vb-widget-id');
          setEmptyHover(false);
          if (!widgetId) return;
          e.preventDefault();
          workspaceStore.dockWidget(widgetId, null, 'center');
        }}
        style={{
          position: 'relative',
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
          No widgets docked in this workspace. Drag a panel here or restore defaults.
        </p>
        <button className="vb-btn vb-btn-primary" onClick={() => workspaceStore.restoreDefaultWorkspace()}>
          Restore Default Workspace
        </button>
        {emptyHover && <div className="vb-drop-preview" style={{ inset: 12 }} />}
      </div>
    );
  }

  let content: React.ReactNode;
  if (node.kind === 'widget') {
    const leaf = node as WidgetLeafNode;
    content = (
      <DockLeafDropWrapper targetId={leaf.id}>
        <WidgetFrame widget={leaf} isMaximized={maximizedWidgetId === leaf.id} />
      </DockLeafDropWrapper>
    );
  } else if (node.kind === 'tabs') {
    content = <TabGroupView group={node} />;
  } else {
    content = <SplitView split={node} maximizedWidgetId={maximizedWidgetId} />;
  }

  if (!isRoot) return <>{content}</>;

  return (
    <div
      ref={rootRef}
      onDragOverCapture={(e) => {
        if (!e.dataTransfer.types.includes('text/vb-widget-id') || workspaceStore.isArrangementLocked()) return;
        if (!rootRef.current) return;
        const z = computeEdgeZone(rootRef.current.getBoundingClientRect(), e.clientX, e.clientY);
        if (z) {
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'move';
          setEdgeZone(z);
        } else if (edgeZone) {
          setEdgeZone(null);
        }
      }}
      onDragLeave={(e) => {
        if (rootRef.current && e.relatedTarget instanceof Node && rootRef.current.contains(e.relatedTarget)) return;
        setEdgeZone(null);
      }}
      onDropCapture={(e) => {
        if (!edgeZone) return;
        const widgetId = e.dataTransfer.getData('text/vb-widget-id');
        const zone = edgeZone;
        setEdgeZone(null);
        if (!widgetId) return;
        e.preventDefault();
        e.stopPropagation();
        workspaceStore.dockWidget(widgetId, null, zone);
      }}
      style={{ position: 'relative', width: '100%', height: '100%', minWidth: 0, minHeight: 0 }}
    >
      {content}
      {edgeZone && <div className="vb-drop-preview" style={getPreviewStyle(edgeZone)} />}
    </div>
  );
};
