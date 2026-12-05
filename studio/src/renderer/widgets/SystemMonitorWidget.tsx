import React, { useEffect, useState } from 'react';
import type { AiHardwareTelemetry, EngineTelemetryPayload } from '../../shared/ipcTypes';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { telemetryStore } from '../stores/telemetryStore';

function fmt(v: unknown, digits = 1, fallback = '0.0'): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : fallback;
}

export const SystemMonitorWidget: React.FC<WidgetProps> = () => {
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());
  const [hw, setHw] = useState<AiHardwareTelemetry | null>(null);
  const [hwError, setHwError] = useState<string | null>(null);

  useEffect(() => telemetryStore.subscribe(setTelemetry), []);

  useEffect(() => {
    let active = true;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const scheduleNext = () => {
      if (!active) return;
      timer = setTimeout(() => void poll(), 2000);
    };

    const poll = async () => {
      if (!active || inFlight) return;
      if (!window.vbApi) {
        setHwError('Desktop telemetry API unavailable.');
        return;
      }
      inFlight = true;
      try {
        const res = await window.vbApi.getAiHardwareTelemetry();
        if (active) {
          setHw(res);
          setHwError(null);
        }
      } catch (e) {
        if (active) {
          setHwError(e instanceof Error ? e.message : 'Unable to query hardware telemetry.');
        }
      } finally {
        inFlight = false;
        scheduleNext();
      }
    };

    void poll();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, []);

  const cpuLoad = Number.isFinite(telemetry.audioCpuLoadPercent) ? telemetry.audioCpuLoadPercent : 0;
  const xruns = Number.isFinite(telemetry.xrunCount) ? Math.max(0, Math.round(telemetry.xrunCount)) : 0;
  const gpuTemp = typeof hw?.gpuTempC === 'number' && Number.isFinite(hw.gpuTempC) ? hw.gpuTempC : null;

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        minWidth: 0,
        fontSize: 12,
        fontVariantNumeric: 'tabular-nums',
        overflowWrap: 'anywhere'
      }}
    >
      <div
        style={{
          padding: 8,
          borderRadius: 10,
          background: 'var(--vb-surface-muted)',
          border: '1px solid var(--vb-border)',
          display: 'flex',
          flexDirection: 'column',
          gap: 3
        }}
      >
        <div style={{ fontWeight: 700, marginBottom: 2 }}>
          Real-Time Audio Engine (<code>vb-engine</code>)
        </div>
        <div>Status: {telemetry.deviceConnected ? 'Connected' : 'Standby / No active device'}</div>
        <div>
          Rate / Buffer: {fmt(telemetry.sampleRate, 0, '48000')} Hz ·{' '}
          {fmt(telemetry.bufferSizeFrames, 0, '256')} frames ({fmt(telemetry.estimatedLatencyMs, 2, '0.00')} ms)
        </div>
        <div>
          Audio Callback Load:{' '}
          <span
            style={{
              color:
                cpuLoad >= 80 ? 'var(--vb-danger)' : cpuLoad >= 55 ? 'var(--vb-warning)' : undefined,
              fontWeight: cpuLoad >= 55 ? 700 : undefined
            }}
          >
            {fmt(cpuLoad, 1)}%
          </span>{' '}
          · XRuns:{' '}
          <span
            style={{
              color: xruns > 0 ? 'var(--vb-danger)' : undefined,
              fontWeight: xruns > 0 ? 700 : undefined
            }}
          >
            {xruns}
          </span>
        </div>
      </div>

      <div
        style={{
          padding: 8,
          borderRadius: 10,
          background: 'var(--vb-surface-muted)',
          border: '1px solid var(--vb-border)',
          display: 'flex',
          flexDirection: 'column',
          gap: 3
        }}
      >
        <div style={{ fontWeight: 700, marginBottom: 2 }}>
          Hardware &amp; AI Worker (<code>vb-ai-worker</code>)
        </div>
        {hw ? (
          <>
            <div>
              Worker: <strong>{hw.workerOnline ? 'Online' : 'Offline'}</strong>
              {hw.workerOnline ? ` · CPU: ${fmt(hw.cpuPercent, 0, '0')}%` : ''} · RAM:{' '}
              {fmt(hw.ramUsedGb, 1, '0.0')} / {fmt(hw.ramTotalGb, 1, '0.0')} GB
            </div>
            {hw.gpuName ? (
              <div>
                GPU: {hw.gpuName}
                {!hw.cudaAvailable ? ' (PyTorch CUDA inactive)' : ''} · VRAM:{' '}
                {fmt(hw.vramUsedMb, 0, '0')} / {fmt(hw.vramTotalMb, 0, '0')} MiB · Temp:{' '}
                <span
                  style={{
                    color:
                      gpuTemp !== null && gpuTemp >= 85
                        ? 'var(--vb-danger)'
                        : gpuTemp !== null && gpuTemp >= 75
                        ? 'var(--vb-warning)'
                        : undefined
                  }}
                >
                  {gpuTemp !== null ? `${gpuTemp.toFixed(0)}°C` : 'N/A'}
                </span>{' '}
                · Util: {fmt(hw.gpuUtilPercent, 0, '0')}%
              </div>
            ) : (
              <div style={{ color: 'var(--vb-text-muted)' }}>
                {hw.note ||
                  (hw.workerOnline
                    ? 'No supported NVIDIA GPU detected (CPU fallback active).'
                    : 'GPU telemetry unavailable while AI worker is offline.')}
              </div>
            )}
          </>
        ) : hwError ? (
          <div style={{ color: 'var(--vb-danger)', fontSize: 11.5 }}>{hwError}</div>
        ) : (
          <div style={{ color: 'var(--vb-text-muted)' }}>Reading system hardware...</div>
        )}
      </div>
    </div>
  );
};
