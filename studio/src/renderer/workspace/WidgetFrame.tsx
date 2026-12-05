import React from 'react';
import {
  ArrowDownToLine,
  ExternalLink,
  GripHorizontal,
  Lock,
  Maximize2,
  Minimize2,
  Minus,
  PictureInPicture2,
  Pin,
  Unlock,
  X
} from 'lucide-react';
import type { WidgetComplexity, WidgetLeafNode } from '../../shared/workspaceTypes';
import { workspaceStore } from '../stores/workspaceStore';
import { getThemeById, resolveWidgetThemeStyle } from '../theme/themes';
import { ErrorBoundary } from './ErrorBoundary';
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
  const wsSnap = workspaceStore.getSnapshot();
  const isLocked = widget.locked || wsSnap.isArrangementLocked;
  const currentTheme = getThemeById(wsSnap.themeId, wsSnap.customThemes);
  const overrideVars = resolveWidgetThemeStyle(currentTheme, widget.styleOverride);

  const handlePopout = async () => {
    if (isLocked || !window.vbApi) return;
    const winState = workspaceStore.popoutWidgetToWindow(widget.id);
    if (!winState) return;
    try {
      const latest = workspaceStore.getSnapshot();
      await window.vbApi.broadcastStateUpdate({
        workspace: latest.layout,
        themeId: latest.themeId,
        graphicsProfile: latest.graphicsProfile,
        customThemes: latest.customThemes,
        background: latest.background,
        shortcuts: latest.shortcuts
      });
      await window.vbApi.openDetachedWindow(winState);
    } catch {
      // Restore cleanly into main workspace if OS window creation failed
      workspaceStore.handleDetachedWindowClosed(winState.windowId, true);
    }
  };

  return (
    <div
      className="vb-glass-panel"
      style={{
        ...(overrideVars as React.CSSProperties),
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
        className="vb-widget-header"
        draggable={!isFloating && !isDetachedWindow && !isLocked}
        onDragStart={(e) => {
          if (isLocked) {
            e.preventDefault();
            return;
          }
          e.dataTransfer.setData('text/vb-widget-id', widget.id);
          e.dataTransfer.effectAllowed = 'move';
          onDragStartWidget?.(widget.id, e);
        }}
        onMouseDown={isFloating ? onFloatingHeaderMouseDown : undefined}
        style={{
          cursor: isLocked ? 'default' : isFloating ? 'move' : 'grab'
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 5,
            minWidth: 0,
            flex: '1 1 0',
            overflow: 'hidden'
          }}
        >
          {!isLocked && !isDetachedWindow && (
            <GripHorizontal size={12} style={{ color: 'var(--vb-text-muted)', flexShrink: 0 }} />
          )}
          <span style={{ color: 'var(--vb-accent-primary)', display: 'inline-flex', flexShrink: 0 }}>
            {meta.icon}
          </span>
          <span
            title={title}
            style={{
              fontSize: 12,
              fontWeight: 700,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              minWidth: 0
            }}
          >
            {title}
          </span>
          {statusBadge}
        </div>

        <div className="vb-widget-actions">
          {/* Progressive disclosure level per widget */}
          <select
            aria-label={`${title} complexity`}
            title="Complexity Level (Simple / Standard / Advanced)"
            value={widget.complexity}
            onChange={(e) => workspaceStore.setComplexity(widget.id, e.target.value as WidgetComplexity)}
            onMouseDown={(e) => e.stopPropagation()}
            className="vb-select vb-widget-complexity"
          >
            <option value="simple">Simple</option>
            <option value="standard">Std</option>
            <option value="advanced">Adv</option>
          </select>

          {isDetachedWindow ? (
            <button
              className="vb-btn-icon"
              title="Redock panel back into main studio window"
              onClick={() => window.close()}
            >
              <ArrowDownToLine size={12} />
            </button>
          ) : (
            <>
              <button
                className="vb-btn-icon vb-widget-sec-action"
                title={widget.pinned ? 'Unpin widget (allows closing)' : 'Pin widget (prevents accidental close)'}
                onClick={() => workspaceStore.toggleWidgetPin(widget.id)}
                style={{ color: widget.pinned ? 'var(--vb-accent-primary)' : undefined }}
              >
                <Pin size={11} />
              </button>

              <button
                className="vb-btn-icon vb-widget-sec-action"
                title={widget.locked ? 'Unlock widget position' : 'Lock widget position'}
                onClick={() => workspaceStore.toggleWidgetLock(widget.id)}
                style={{ color: widget.locked ? 'var(--vb-warning)' : undefined }}
              >
                {widget.locked ? <Lock size={11} /> : <Unlock size={11} />}
              </button>

              <button
                className="vb-btn-icon"
                disabled={isLocked}
                title="Minimize to shelf"
                onClick={() => workspaceStore.minimizeWidget(widget.id)}
              >
                <Minus size={11} />
              </button>

              {!isFloating && (
                <button
                  className="vb-btn-icon"
                  title={isMaximized ? 'Restore layout (Esc)' : 'Maximize inside workspace'}
                  onClick={() => workspaceStore.toggleMaximize(widget.id)}
                >
                  {isMaximized ? <Minimize2 size={11} /> : <Maximize2 size={11} />}
                </button>
              )}

              {isFloating ? (
                <button
                  className="vb-btn-icon"
                  disabled={isLocked}
                  title="Redock into workspace"
                  onClick={() => workspaceStore.redockFloating(widget.id)}
                >
                  <ArrowDownToLine size={11} />
                </button>
              ) : (
                <button
                  className="vb-btn-icon vb-widget-sec-action"
                  disabled={isLocked}
                  title="Float inside workspace"
                  onClick={() => workspaceStore.floatWidget(widget.id)}
                >
                  <PictureInPicture2 size={11} />
                </button>
              )}

              <button
                className="vb-btn-icon vb-widget-sec-action"
                disabled={isLocked}
                title="Pop out to separate OS window"
                onClick={() => void handlePopout()}
              >
                <ExternalLink size={11} />
              </button>

              <button
                className="vb-btn-icon"
                disabled={isLocked || widget.pinned}
                title={
                  widget.pinned
                    ? 'Pinned (unpin to close)'
                    : 'Close panel (preserves all audio/processors)'
                }
                onClick={() => workspaceStore.closeWidget(widget.id)}
              >
                <X size={11} />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Widget Content wrapped in per-widget ErrorBoundary */}
      <div
        className="vb-scroll"
        style={{
          flex: 1,
          minHeight: 0,
          minWidth: 0,
          padding: 10,
          display: 'flex',
          flexDirection: 'column'
        }}
      >
        <ErrorBoundary label={title}>
          {meta.render({
            widgetId: widget.id,
            complexity: widget.complexity,
            linkedTrackId: widget.linkedTrackId
          })}
        </ErrorBoundary>
      </div>
    </div>
  );
};
