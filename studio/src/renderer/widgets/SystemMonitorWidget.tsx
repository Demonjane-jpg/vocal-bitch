import React, { useEffect, useState } from 'react';
import type { AiHardwareTelemetry, EngineTelemetryPayload } from '../../shared/ipcTypes';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { telemetryStore } from '../stores/telemetryStore';

export const SystemMonitorWidget: React.FC<WidgetProps> = () => {
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());
  const [hw, setHw] = useState<AiHardwareTelemetry | null>(null);

  useEffect(() => telemetryStore.subscribe(setTelemetry), []);

  useEffect(() => {
    let active = true;
    const poll = async () => {
      if (!window.vbApi) return;
      try {
        const res = await window.vbApi.getAiHardwareTelemetry();
        if (active) setHw(res);
      } catch {
        // ignore
      }
    };
    void poll();
    const id = setInterval(() => void poll(), 2000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
      <div
        style={{
          padding: 8,
          borderRadius: 10,
          background: 'var(--vb-surface-muted)',
          border: '1px solid var(--vb-border)'
        }}
      >
        <div style={{ fontWeight: 700, marginBottom: 4 }}>Real-Time Audio Engine (`vb-engine`)</div>
        <div>Status: {telemetry.deviceConnected ? 'Connected' : 'Standby / No active device'}</div>
        <div>
          Rate / Buffer: {telemetry.sampleRate} Hz · {telemetry.bufferSizeFrames} frames (
          {telemetry.estimatedLatencyMs.toFixed(2)} ms)
        </div>
        <div>
          Audio Callback Load: {telemetry.audioCpuLoadPercent.toFixed(1)}% · XRuns: {telemetry.xrunCount}
        </div>
      </div>

      <div
        style={{
          padding: 8,
          borderRadius: 10,
          background: 'var(--vb-surface-muted)',
          border: '1px solid var(--vb-border)'
        }}
      >
        <div style={{ fontWeight: 700, marginBottom: 4 }}>
          Hardware & AI Worker (`vb-ai-worker`)
        </div>
        {hw ? (
          <>
            <div>
              Worker: {hw.workerOnline ? 'Online' : 'Offline'} · RAM: {hw.ramUsedGb} / {hw.ramTotalGb} GB
            </div>
            {hw.cudaAvailable && hw.gpuName ? (
              <div>
                GPU: {hw.gpuName} · VRAM: {hw.vramUsedMb ?? 0} / {hw.vramTotalMb ?? 0} MiB · Temp:{' '}
                {hw.gpuTempC ?? 'N/A'}°C · Util: {hw.gpuUtilPercent ?? 0}%
              </div>
            ) : (
              <div style={{ color: 'var(--vb-text-muted)' }}>
                {hw.note || 'CUDA GPU telemetry unavailable while AI worker is offline.'}
              </div>
            )}
          </>
        ) : (
          <div style={{ color: 'var(--vb-text-muted)' }}>Reading system hardware...</div>
        )}
      </div>
    </div>
  );
};
