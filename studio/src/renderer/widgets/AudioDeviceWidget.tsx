import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, Wrench } from 'lucide-react';
import type { AudioApiType, DeviceListResponse, DeviceTestResponse } from '../../shared/ipcTypes';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';

export const AudioDeviceWidget: React.FC<WidgetProps> = ({ complexity }) => {
  const [api, setApi] = useState<AudioApiType>('wasapi_shared');
  const [devices, setDevices] = useState<DeviceListResponse | null>(null);
  const [inputId, setInputId] = useState('');
  const [outputId, setOutputId] = useState('');
  const [sampleRate, setSampleRate] = useState(48000);
  const [bufferSize, setBufferSize] = useState(256);
  const [enableInput, setEnableInput] = useState(true);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<DeviceTestResponse | null>(null);
  const [busy, setBusy] = useState(false);

  const refreshDevices = useCallback(async (selectedApi: AudioApiType) => {
    if (!window.vbApi) return;
    try {
      const res = (await window.vbApi.engineCall('device.list', { api: selectedApi })) as DeviceListResponse;
      setDevices(res);
      const defIn = res.inputs.find((d) => d.isDefault) ?? res.inputs[0];
      const defOut = res.outputs.find((d) => d.isDefault) ?? res.outputs[0];
      setInputId((prev) => (res.inputs.some((d) => d.id === prev) ? prev : defIn?.id ?? ''));
      setOutputId((prev) => (res.outputs.some((d) => d.id === prev) ? prev : defOut?.id ?? ''));
      if (res.note) setStatusMsg(res.note);
    } catch (e) {
      setStatusMsg(e instanceof Error ? e.message : 'Failed to list audio devices.');
    }
  }, []);

  useEffect(() => {
    void refreshDevices(api);
  }, [api, refreshDevices]);

  const applyConfig = async () => {
    if (!window.vbApi) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = (await window.vbApi.engineCall('device.configure', {
        api,
        inputDeviceId: inputId,
        outputDeviceId: outputId,
        sampleRate,
        bufferSizeFrames: bufferSize,
        inputChannels: 1,
        outputChannels: 2,
        enableInput
      })) as { configured: boolean; latencyMs: number };
      projectStore.setTransportSettings({ sampleRate });
      setStatusMsg(`Active · Measured buffer latency ${res.latencyMs.toFixed(1)} ms`);
    } catch (e) {
      setStatusMsg(e instanceof Error ? e.message : 'Failed to configure device.');
    } finally {
      setBusy(false);
    }
  };

  const runAutoTest = async () => {
    if (!window.vbApi) return;
    setBusy(true);
    setTestResult(null);
    try {
      const res = (await window.vbApi.engineCall('device.test', {
        api,
        inputDeviceId: inputId,
        outputDeviceId: outputId,
        sampleRate,
        bufferSizeFrames: bufferSize,
        inputChannels: 1,
        outputChannels: 2,
        enableInput
      })) as DeviceTestResponse;
      setTestResult(res);
    } catch (e) {
      setStatusMsg(e instanceof Error ? e.message : 'Auto-test failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <select
          className="vb-select"
          value={api}
          onChange={(e) => setApi(e.target.value as AudioApiType)}
          style={{ flex: 1 }}
        >
          <option value="wasapi_shared">WASAPI Shared</option>
          <option value="wasapi_exclusive">WASAPI Exclusive (Low Latency)</option>
          <option value="directsound">DirectSound (Compatibility)</option>
          <option value="asio">ASIO (Discovery)</option>
        </select>
        <button className="vb-btn" onClick={() => void refreshDevices(api)} title="Refresh audio devices">
          <RefreshCw size={13} />
        </button>
      </div>

      <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        <span style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>Microphone / Input</span>
        <select className="vb-select" value={inputId} onChange={(e) => setInputId(e.target.value)}>
          {(devices?.inputs ?? []).map((d) => (
            <option key={d.id} value={d.id}>
              {d.name} {d.isDefault ? '(Default)' : ''}
            </option>
          ))}
          {(devices?.inputs.length ?? 0) === 0 && <option value="">No input devices found</option>}
        </select>
      </label>

      <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        <span style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>Headphones / Output</span>
        <select className="vb-select" value={outputId} onChange={(e) => setOutputId(e.target.value)}>
          {(devices?.outputs ?? []).map((d) => (
            <option key={d.id} value={d.id}>
              {d.name} {d.isDefault ? '(Default)' : ''}
            </option>
          ))}
          {(devices?.outputs.length ?? 0) === 0 && <option value="">No output devices found</option>}
        </select>
      </label>

      {complexity !== 'simple' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <span style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>Sample Rate</span>
            <select
              className="vb-select"
              value={sampleRate}
              onChange={(e) => setSampleRate(Number(e.target.value))}
            >
              {[44100, 48000, 88200, 96000, 176400, 192000].map((r) => (
                <option key={r} value={r}>
                  {r} Hz
                </option>
              ))}
            </select>
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <span style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>Buffer Size</span>
            <select
              className="vb-select"
              value={bufferSize}
              onChange={(e) => setBufferSize(Number(e.target.value))}
            >
              {[64, 128, 256, 512, 1024, 2048].map((b) => (
                <option key={b} value={b}>
                  {b} frames
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {complexity === 'advanced' && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5 }}>
          <input
            type="checkbox"
            checked={enableInput}
            onChange={(e) => setEnableInput(e.target.checked)}
          />
          Enable duplex capture (uncheck for playback-only troubleshooting)
        </label>
      )}

      <div style={{ display: 'flex', gap: 8 }}>
        <button className="vb-btn vb-btn-primary" disabled={busy} onClick={() => void applyConfig()}>
          <CheckCircle2 size={13} /> Apply Device
        </button>
        <button className="vb-btn" disabled={busy} onClick={() => void runAutoTest()}>
          <Wrench size={13} /> Auto-Test
        </button>
      </div>

      {statusMsg && (
        <div style={{ fontSize: 11.5, color: 'var(--vb-text-secondary)' }}>{statusMsg}</div>
      )}

      {devices && devices.asioDrivers.length > 0 && (
        <div style={{ fontSize: 11, color: 'var(--vb-text-muted)' }}>
          Discovered ASIO drivers: {devices.asioDrivers.map((d) => d.name).join(', ')}
        </div>
      )}

      {testResult && (
        <div
          style={{
            padding: 8,
            borderRadius: 10,
            background: 'var(--vb-surface-muted)',
            border: '1px solid var(--vb-border)',
            fontSize: 11.5
          }}
        >
          <div>
            <strong>{testResult.ok ? 'Test Passed' : 'Test Failed'}</strong> · Latency:{' '}
            {testResult.measuredLatencyMs.toFixed(2)} ms · Max Jitter: {testResult.maxJitterMs.toFixed(2)} ms · XRuns:{' '}
            {testResult.xrunsObserved}
          </div>
          <div style={{ color: 'var(--vb-text-secondary)', marginTop: 3 }}>
            {testResult.recommendation || testResult.errorMessage}
          </div>
        </div>
      )}
    </div>
  );
};
