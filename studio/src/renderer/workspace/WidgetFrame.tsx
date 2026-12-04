import React from 'react';
import {
  ExternalLink,
  GripHorizontal,
  Layers,
  Lock,
  Maximize2,
  Minimize2,
  Minus,
  Pin,
  Unlock,
  X
} from 'lucide-react';
import type { WidgetComplexity, WidgetLeafNode } from '../../shared/workspaceTypes';
import { workspaceStore } from '../stores/workspaceStore';
import { getWidgetMeta } from './widgetRegistry';

interface WidgetFrameProps {
  widget: WidgetLeafNode;
  isMaximized?: boolean;
  isFloating?: boolean;
  isDetachedWindow?: boolean;
  onDragStartWidget?: (widgetId: string, e: React.DragEvent) => void;
  onFloatingHeaderMouseDown?: (e: React.MouseEvent) => void;
  statusBadge?: React.ReactNode;
}

export const WidgetFrame: React.FC<WidgetFrameProps> = ({
  widget,
  isMaximized = false,
  isFloating = false,
  isDetachedWindow = false,
  onDragStartWidget,
  onFloatingHeaderMouseDown,
  statusBadge
}) => {
  const meta = getWidgetMeta(widget.widgetType);
  const title = widget.title || meta.title;

  const handlePopout = async () => {
    const winState = workspaceStore.popoutWidgetToWindow(widget.id);
    if (winState) {
      await window.vbApi?.openDetachedWindow(winState);
    }
  };

  return (
    <div
      className="vb-glass-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        minWidth: 0,
        minHeight: 0,
        overflow: 'hidden'
      }}
    >
      {/* Universal Widget Title Bar */}
      <div
        draggable={!isFloating && !isDetachedWindow && !widget.locked}
        onDragStart={(e) => {
          if (widget.locked) {
            e.preventDefault();
            return;
          }
          e.dataTransfer.setData('text/vb-widget-id', widget.id);
          e.dataTransfer.effectAllowed = 'move';
          onDragStartWidget?.(widget.id, e);
        }}
        onMouseDown={isFloating ? onFloatingHeaderMouseDown : undefined}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          padding: '6px 10px',
          background: 'var(--vb-titlebar-bg)',
          borderBottom: '1px solid var(--vb-border)',
          cursor: isFloating ? 'move' : widget.locked ? 'default' : 'grab',
          flexShrink: 0
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          {!widget.locked && !isDetachedWindow && (
            <GripHorizontal size={13} style={{ color: 'var(--vb-text-muted)', flexShrink: 0 }} />
          )}
          <span style={{ color: 'var(--vb-accent-primary)', display: 'inline-flex', flexShrink: 0 }}>
            {meta.icon}
          </span>
          <span
            style={{
              fontSize: 12.5,
              fontWeight: 700,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis'
            }}
          >
            {title}
          </span>
          {statusBadge}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
          {/* Progressive disclosure level per widget */}
          <select
            aria-label={`${title} complexity`}
            title="Complexity Level"
            value={widget.complexity}
            onChange={(e) => workspaceStore.setComplexity(widget.id, e.target.value as WidgetComplexity)}
            onMouseDown={(e) => e.stopPropagation()}
            className="vb-select"
            style={{ padding: '1px 4px', fontSize: 10.5, height: 21 }}
          >
            <option value="simple">Simple</option>
            <option value="standard">Standard</option>
            <option value="advanced">Advanced</option>
          </select>

          {!isDetachedWindow && (
            <>
              <button
                className="vb-btn-icon"
                title={widget.pinned ? 'Unpin widget' : 'Pin widget'}
                onClick={() => workspaceStore.toggleWidgetPin(widget.id)}
                style={{ color: widget.pinned ? 'var(--vb-accent-primary)' : undefined }}
              >
                <Pin size={12} />
              </button>

              <button
                className="vb-btn-icon"
                title={widget.locked ? 'Unlock widget position' : 'Lock widget position'}
                onClick={() => workspaceStore.toggleWidgetLock(widget.id)}
                style={{ color: widget.locked ? 'var(--vb-warning)' : undefined }}
              >
                {widget.locked ? <Lock size={12} /> : <Unlock size={12} />}
              </button>

              <button
                className="vb-btn-icon"
                title="Minimize to shelf"
                onClick={() => workspaceStore.minimizeWidget(widget.id)}
              >
                <Minus size={12} />
              </button>

              {!isFloating && (
                <button
                  className="vb-btn-icon"
                  title={isMaximized ? 'Restore layout (Esc)' : 'Maximize inside workspace'}
                  onClick={() => workspaceStore.toggleMaximize(widget.id)}
                >
                  {isMaximized ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
                </button>
              )}

              {isFloating ? (
                <button
                  className="vb-btn-icon"
                  title="Redock into workspace"
                  onClick={() => workspaceStore.redockFloating(widget.id)}
                >
                  <Layers size={12} />
                </button>
              ) : (
                <button
                  className="vb-btn-icon"
                  title="Float inside workspace"
                  onClick={() => workspaceStore.floatWidget(widget.id)}
                >
                  <Layers size={12} />
                </button>
              )}

              <button
                className="vb-btn-icon"
                title="Pop out to separate OS window"
                onClick={handlePopout}
              >
                <ExternalLink size={12} />
              </button>

              <button
                className="vb-btn-icon"
                title="Close panel (preserves all audio/processors)"
                onClick={() => workspaceStore.closeWidget(widget.id)}
              >
                <X size={12} />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Widget Content */}
      <div
        className="vb-scroll"
        style={{
          flex: 1,
          minHeight: 0,
          padding: 10,
          display: 'flex',
          flexDirection: 'column'
        }}
      >
        {meta.render({
          widgetId: widget.id,
          complexity: widget.complexity,
          linkedTrackId: widget.linkedTrackId
        })}
      </div>
    </div>
  );
};
