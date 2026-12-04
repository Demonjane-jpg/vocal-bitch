import React, { useEffect, useState } from 'react';
import { Maximize2, Square, X } from 'lucide-react';
import type { MinimizedWidgetState } from '../../shared/workspaceTypes';
import type { EngineTelemetryPayload } from '../../shared/ipcTypes';
import { telemetryStore } from '../stores/telemetryStore';
import { workspaceStore } from '../stores/workspaceStore';
import { getWidgetMeta } from './widgetRegistry';

interface MinimizeShelfProps {
  items: MinimizedWidgetState[];
}

export const MinimizeShelf: React.FC<MinimizeShelfProps> = ({ items }) => {
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());

  useEffect(() => telemetryStore.subscribe(setTelemetry), []);

  if (items.length === 0) return null;

  return (
    <div
      className="vb-glass-panel"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '4px 10px',
        marginTop: 6,
        borderRadius: 12,
        flexShrink: 0,
        overflowX: 'auto'
      }}
    >
      <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--vb-text-muted)' }}>Minimized:</span>
      {items.map((item) => {
        const meta = getWidgetMeta(item.widget.widgetType);
        const isRec = item.widget.widgetType === 'record' && telemetry.isRecording;
        const isMaster = item.widget.widgetType === 'master';
        const peak = Math.max(telemetry.masterPeakL, telemetry.masterPeakR);
        const dbStr = peak > 1e-5 ? `${(20 * Math.log10(peak)).toFixed(1)} dB` : '-inf';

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
              fontSize: 11.5
            }}
          >
            {meta.icon}
            <span style={{ fontWeight: 600 }}>{item.widget.title ?? meta.title}</span>
            {isRec && (
              <>
                <span style={{ color: 'var(--vb-record)', fontWeight: 700 }}>
                  REC {(telemetry.recordedFrames / Math.max(1, telemetry.sampleRate)).toFixed(1)}s
                </span>
                <button
                  className="vb-btn-icon"
                  title="Stop Recording"
                  onClick={() => void window.vbApi?.engineCall('transport.stop')}
                >
                  <Square size={10} fill="currentColor" />
                </button>
              </>
            )}
            {isMaster && (
              <span style={{ color: telemetry.masterClipping ? 'var(--vb-danger)' : 'var(--vb-text-secondary)' }}>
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
              title="Close widget"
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
