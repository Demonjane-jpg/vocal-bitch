import React, { useEffect, useRef } from 'react';
import type { FloatingPanelState } from '../../shared/workspaceTypes';
import { workspaceStore } from '../stores/workspaceStore';
import { WidgetFrame } from './WidgetFrame';

interface FloatingLayerProps {
  panels: FloatingPanelState[];
}

export const FloatingLayer: React.FC<FloatingLayerProps> = ({ panels }) => {
  const activeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      activeCleanupRef.current?.();
      activeCleanupRef.current = null;
    };
  }, []);

  if (panels.length === 0) return null;

  const lockedAll = workspaceStore.isArrangementLocked();

  const startMove = (panel: FloatingPanelState, e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, select, input')) return;
    if (panel.widget.locked || workspaceStore.isArrangementLocked()) return;
    e.preventDefault();
    e.stopPropagation();
    activeCleanupRef.current?.();

    const preSnapshot = workspaceStore.getSnapshot().layout;
    workspaceStore.updateFloatingPanel(panel.widget.id, { bringToFront: true });

    const startX = e.clientX;
    const startY = e.clientY;
    const origX = panel.x;
    const origY = panel.y;
    let moved = false;

    const onMove = (ev: MouseEvent) => {
      const nextX = Math.max(8, Math.min(Math.max(8, window.innerWidth - 160), origX + (ev.clientX - startX)));
      const nextY = Math.max(44, Math.min(Math.max(44, window.innerHeight - 90), origY + (ev.clientY - startY)));
      if (nextX !== origX || nextY !== origY) moved = true;
      workspaceStore.updateFloatingPanel(panel.widget.id, { x: nextX, y: nextY });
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

  const startResize = (panel: FloatingPanelState, e: React.MouseEvent) => {
    if (panel.widget.locked || workspaceStore.isArrangementLocked()) return;
    e.preventDefault();
    e.stopPropagation();
    activeCleanupRef.current?.();

    const preSnapshot = workspaceStore.getSnapshot().layout;
    workspaceStore.updateFloatingPanel(panel.widget.id, { bringToFront: true });

    const startX = e.clientX;
    const startY = e.clientY;
    const origW = panel.width;
    const origH = panel.height;
    let resized = false;

    const onMove = (ev: MouseEvent) => {
      const maxW = Math.max(320, window.innerWidth - panel.x - 8);
      const maxH = Math.max(220, window.innerHeight - panel.y - 8);
      const w = Math.max(300, Math.min(maxW, origW + (ev.clientX - startX)));
      const h = Math.max(220, Math.min(maxH, origH + (ev.clientY - startY)));
      if (w !== origW || h !== origH) resized = true;
      workspaceStore.updateFloatingPanel(panel.widget.id, { width: w, height: h });
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      activeCleanupRef.current = null;
    };

    const onUp = () => {
      cleanup();
      if (resized) {
        workspaceStore.commitResizeUndoSnapshot(preSnapshot);
      }
    };

    activeCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  return (
    <>
      {panels.map((p) => {
        const panelLocked = lockedAll || p.widget.locked;
        return (
          <div
            key={p.widget.id}
            onMouseDown={() => workspaceStore.updateFloatingPanel(p.widget.id, { bringToFront: true })}
            style={{
              position: 'fixed',
              left: p.x,
              top: p.y,
              width: p.width,
              height: p.height,
              zIndex: p.zIndex
            }}
          >
            <WidgetFrame
              widget={p.widget}
              isFloating
              onFloatingHeaderMouseDown={(e) => startMove(p, e)}
            />
            {!panelLocked && (
              <div
                className="vb-resize-grip"
                onMouseDown={(e) => startResize(p, e)}
                title="Resize floating panel"
              />
            )}
          </div>
        );
      })}
    </>
  );
};
