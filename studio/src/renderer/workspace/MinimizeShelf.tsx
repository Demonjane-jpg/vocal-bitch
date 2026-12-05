import React, { useEffect, useState } from 'react';
import { Maximize2, Square, X } from 'lucide-react';
import type { MinimizedWidgetState } from '../../shared/workspaceTypes';
import type { EngineTelemetryPayload } from '../../shared/ipcTypes';
import { projectStore } from '../stores/projectStore';
import { telemetryStore } from '../stores/telemetryStore';
import { workspaceStore } from '../stores/workspaceStore';
import { getWidgetMeta } from './widgetRegistry';

interface MinimizeShelfProps {
  items: MinimizedWidgetState[];
  onNotice?: (msg: string) => void;
}

export const MinimizeShelf: React.FC<MinimizeShelfProps> = ({ items, onNotice }) => {
  const needsTelemetry = items.some(
    (item) => item.widget.widgetType === 'record' || item.widget.widgetType === 'master'
  );
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());

  useEffect(() => {
    if (!needsTelemetry) return;
    setTelemetry(telemetryStore.get());
    return telemetryStore.subscribe(setTelemetry);
  }, [needsTelemetry]);

  if (items.length === 0) return null;

  const lockedAll = workspaceStore.isArrangementLocked();

  return (
    <div
      className="vb-glass-panel vb-scroll"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '4px 10px',
        marginTop: 6,
        borderRadius: 12,
        flexShrink: 0,
        overflowX: 'auto',
        overflowY: 'hidden'
      }}
    >
      <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--vb-text-muted)', flexShrink: 0 }}>
        Minimized:
      </span>
      {items.map((item) => {
        const meta = getWidgetMeta(item.widget.widgetType);
        const isRec = item.widget.widgetType === 'record' && telemetry.isRecording;
        const isMaster = item.widget.widgetType === 'master';
        const peak = Math.max(
          Number.isFinite(telemetry.masterPeakL) ? telemetry.masterPeakL : 0,
          Number.isFinite(telemetry.masterPeakR) ? telemetry.masterPeakR : 0
        );
        const dbStr = peak > 1e-5 ? `${(20 * Math.log10(peak)).toFixed(1)} dB` : '-inf';
        const sr = telemetry.sampleRate > 0 ? telemetry.sampleRate : 48000;

        return (
          <div
            key={item.widget.id}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '3px 8px',
              borderRadius: 9,
              background: 'var(--vb-surface-elevated)',
              border: `1px solid ${isRec ? 'var(--vb-record)' : 'var(--vb-border)'}`,
              fontSize: 11.5,
              flexShrink: 0,
              whiteSpace: 'nowrap'
            }}
          >
            {meta.icon}
            <span style={{ fontWeight: 600 }}>{item.widget.title ?? meta.title}</span>
            {isRec && (
              <>
                <span
                  style={{
                    color: 'var(--vb-record)',
                    fontWeight: 700,
                    fontVariantNumeric: 'tabular-nums'
                  }}
                >
                  REC {(telemetry.recordedFrames / sr).toFixed(1)}s
                </span>
                <button
                  className="vb-btn-icon"
                  title="Stop & Commit Recording"
                  onClick={() => {
                    void projectStore
                      .stopAndCommitRecording()
                      .then((r) => {
                        if (r.message) onNotice?.(r.message);
                      })
                      .catch((e) => onNotice?.(`Stop error: ${e instanceof Error ? e.message : String(e)}`));
                  }}
                >
                  <Square size={10} fill="currentColor" />
                </button>
              </>
            )}
            {isMaster && (
              <span
                style={{
                  color: telemetry.masterClipping ? 'var(--vb-danger)' : 'var(--vb-text-secondary)',
                  fontVariantNumeric: 'tabular-nums'
                }}
              >
                {dbStr}
              </span>
            )}
            <button
              className="vb-btn-icon"
              title="Restore widget"
              onClick={() => workspaceStore.restoreMinimized(item.widget.id)}
            >
              <Maximize2 size={11} />
            </button>
            <button
              className="vb-btn-icon"
              disabled={lockedAll || item.widget.pinned || item.widget.locked}
              title={item.widget.pinned ? 'Pinned (unpin to close)' : 'Close widget'}
              onClick={() => workspaceStore.closeWidget(item.widget.id)}
            >
              <X size={11} />
            </button>
          </div>
        );
      })}
    </div>
  );
};
