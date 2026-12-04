import React from 'react';
import type { FloatingPanelState } from '../../shared/workspaceTypes';
import { workspaceStore } from '../stores/workspaceStore';
import { WidgetFrame } from './WidgetFrame';

interface FloatingLayerProps {
  panels: FloatingPanelState[];
}

export const FloatingLayer: React.FC<FloatingLayerProps> = ({ panels }) => {
  if (panels.length === 0) return null;

  const startMove = (panel: FloatingPanelState, e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, select, input')) return;
    e.preventDefault();
    workspaceStore.updateFloatingPanel(panel.widget.id, { bringToFront: true });

    const startX = e.clientX;
    const startY = e.clientY;
    const origX = panel.x;
    const origY = panel.y;

    const onMove = (ev: MouseEvent) => {
      const nextX = Math.max(8, Math.min(window.innerWidth - 160, origX + (ev.clientX - startX)));
      const nextY = Math.max(44, Math.min(window.innerHeight - 90, origY + (ev.clientY - startY)));
      workspaceStore.updateFloatingPanel(panel.widget.id, { x: nextX, y: nextY });
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startResize = (panel: FloatingPanelState, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const origW = panel.width;
    const origH = panel.height;

    const onMove = (ev: MouseEvent) => {
      const w = Math.max(300, origW + (ev.clientX - startX));
      const h = Math.max(220, origH + (ev.clientY - startY));
      workspaceStore.updateFloatingPanel(panel.widget.id, { width: w, height: h });
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <>
      {panels.map((p) => (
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
          <div
            onMouseDown={(e) => startResize(p, e)}
            style={{
              position: 'absolute',
              right: 2,
              bottom: 2,
              width: 14,
              height: 14,
              cursor: 'nwse-resize'
            }}
            title="Resize floating panel"
          />
        </div>
      ))}
    </>
  );
};
