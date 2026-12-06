import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, Wrench } from 'lucide-react';
import type { AudioApiType, DeviceListResponse, DeviceTestResponse } from '../../shared/ipcTypes';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';

function fmtMs(v: unknown, digits = 2): string {
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(digits) : '0.0';
}

export const AudioDeviceWidget: React.FC<WidgetProps> = ({ complexity }) => {
  const [api, setApi] = useState<AudioApiType>('wasapi_shared');
  const [devices, setDevices] = useState<DeviceListResponse | null>(null);
  const [inputId, setInputId] = useState('');
  const [outputId, setOutputId] = useState('');
  const [sampleRate, setSampleRate] = useState(() => projectStore.getSnapshot().project.sampleRate || 48000);
  const [bufferSize, setBufferSize] = useState(256);
  const [inputChannels, setInputChannels] = useState<1 | 2>(1);
  const [inputChannelIndex, setInputChannelIndex] = useState(0);
  const [enableInput, setEnableInput] = useState(true);
  const [statusMsg, setStatusMsg] = useState<{ text: string; isError: boolean } | null>(null);
  const [testResult, setTestResult] = useState<DeviceTestResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const seqRef = useRef(0);

  const refreshDevices = useCallback(async (selectedApi: AudioApiType) => {
    if (!window.vbApi) return;
    const seq = ++seqRef.current;
    setStatusMsg(null);
    try {
      const res = (await window.vbApi.engineCall('device.list', { api: selectedApi })) as DeviceListResponse;
      if (seq !== seqRef.current) return; // Discard stale out-of-order reply
      const inputs = Array.isArray(res?.inputs) ? res.inputs : [];
      const outputs = Array.isArray(res?.outputs) ? res.outputs : [];
      setDevices({ ...res, inputs, outputs, asioDrivers: Array.isArray(res?.asioDrivers) ? res.asioDrivers : [] });
      const defIn = inputs.find((d) => d.isDefault) ?? inputs[0];
      const defOut = outputs.find((d) => d.isDefault) ?? outputs[0];
      setInputId((prev) => (inputs.some((d) => d.id === prev) ? prev : defIn?.id ?? ''));
      setOutputId((prev) => (outputs.some((d) => d.id === prev) ? prev : defOut?.id ?? ''));
      setStatusMsg(res?.note ? { text: res.note, isError: false } : null);
    } catch (e) {
      if (seq !== seqRef.current) return;
      setStatusMsg({
        text: e instanceof Error ? e.message : 'Failed to list audio devices.',
        isError: true
      });
    }
  }, []);

  useEffect(() => {
    void refreshDevices(api);
  }, [api, refreshDevices]);

  const applyConfig = async () => {
    if (!window.vbApi || busy) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = (await window.vbApi.engineCall('device.configure', {
        api,
        inputDeviceId: inputId,
        outputDeviceId: outputId,
        sampleRate,
        bufferSizeFrames: bufferSize,
        inputChannels,
        outputChannels: 2,
        inputChannelIndex: Math.max(0, Math.round(inputChannelIndex)),
        enableInput
      })) as { configured: boolean; sampleRate?: number; latencyMs?: number };
      const actualSr = Number.isFinite(res?.sampleRate) && (res.sampleRate ?? 0) > 0 ? res.sampleRate! : sampleRate;
      setSampleRate(actualSr);
      projectStore.setTransportSettings({ sampleRate: actualSr });
      setStatusMsg({
        text: `Active (${actualSr} Hz) · Buffer latency ${fmtMs(res?.latencyMs, 1)} ms`,
        isError: false
      });
    } catch (e) {
      setStatusMsg({
        text: e instanceof Error ? e.message : 'Failed to configure device.',
        isError: true
      });
    } finally {
      setBusy(false);
    }
  };

  const runAutoTest = async () => {
    if (!window.vbApi || busy) return;
    setBusy(true);
    setTestResult(null);
    setStatusMsg(null);
    try {
      const res = (await window.vbApi.engineCall('device.test', {
        api,
        inputDeviceId: inputId,
        outputDeviceId: outputId,
        sampleRate,
        bufferSizeFrames: bufferSize,
        inputChannels,
        outputChannels: 2,
        inputChannelIndex: Math.max(0, Math.round(inputChannelIndex)),
        enableInput
      })) as DeviceTestResponse;
      setTestResult(res);
    } catch (e) {
      setStatusMsg({
        text: e instanceof Error ? e.message : 'Auto-test failed.',
        isError: true
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <select
          aria-label="Audio driver API"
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
        <button className="vb-btn" disabled={busy} onClick={() => void refreshDevices(api)} title="Refresh audio devices">
          <RefreshCw size={13} />
        </button>
      </div>

      <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        <span style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>Microphone / Input</span>
        <select className="vb-select" value={inputId} onChange={(e) => setInputId(e.target.value)}>
          {(devices?.inputs ?? []).map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
              {d.nativeSampleRate ? ` [${Math.round(d.nativeSampleRate / 1000)} kHz]` : ''}
              {d.isDefault ? ' (Default)' : ''}
            </option>
          ))}
          {(devices?.inputs.length ?? 0) === 0 && <option value="">No input devices found</option>}
        </select>
        {(() => {
          const selIn = devices?.inputs.find((d) => d.id === inputId);
          if (selIn && selIn.nativeSampleRate && selIn.nativeSampleRate > 0 && selIn.nativeSampleRate <= 24000) {
            return (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 5,
                  padding: '5px 7px',
                  borderRadius: 8,
                  background: 'rgba(217, 130, 43, 0.14)',
                  border: '1px solid var(--vb-warning)',
                  fontSize: 11,
                  color: 'var(--vb-text-primary)'
                }}
              >
                <AlertTriangle size={13} style={{ color: 'var(--vb-warning)', flexShrink: 0, marginTop: 1 }} />
                <span>
                  This mic runs natively at <strong>{selIn.nativeSampleRate} Hz</strong> (caps highs at{' '}
                  {Math.round(selIn.nativeSampleRate / 2000)} kHz — typical of wireless headset chat mode). Switch to a
                  48 kHz mic if available, or click <strong>AI Restore 48k</strong> after recording to rebuild crisp top end!
                </span>
              </div>
            );
          }
          return null;
        })()}
      </label>

      <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        <span style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>Headphones / Output</span>
        <select className="vb-select" value={outputId} onChange={(e) => setOutputId(e.target.value)}>
          {(devices?.outputs ?? []).map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
              {d.nativeSampleRate ? ` [${Math.round(d.nativeSampleRate / 1000)} kHz]` : ''}
              {d.isDefault ? ' (Default)' : ''}
            </option>
          ))}
          {(devices?.outputs.length ?? 0) === 0 && <option value="">No output devices found</option>}
        </select>
      </label>

      {complexity !== 'simple' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 6 }}>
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <span style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>Capture Mode</span>
              <select
                className="vb-select"
                value={inputChannels}
                onChange={(e) => setInputChannels(Number(e.target.value) === 2 ? 2 : 1)}
              >
                <option value={1}>Mono (1 ch)</option>
                <option value={2}>Stereo (2 ch)</option>
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <span style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>Input Channel Start</span>
              <input
                type="number"
                className="vb-input"
                min={0}
                max={31}
                value={inputChannelIndex}
                onChange={(e) => setInputChannelIndex(Math.max(0, Math.min(31, Number(e.target.value) || 0)))}
              />
            </label>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5 }}>
            <input
              type="checkbox"
              checked={enableInput}
              onChange={(e) => setEnableInput(e.target.checked)}
            />
            Enable duplex capture (uncheck for playback-only troubleshooting)
          </label>
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button className="vb-btn vb-btn-primary" disabled={busy} onClick={() => void applyConfig()}>
          <CheckCircle2 size={13} /> {busy ? 'Applying...' : 'Apply Device'}
        </button>
        <button className="vb-btn" disabled={busy} onClick={() => void runAutoTest()}>
          <Wrench size={13} /> Auto-Test
        </button>
      </div>

      {statusMsg && (
        <div
          style={{
            fontSize: 11.5,
            color: statusMsg.isError ? 'var(--vb-danger)' : 'var(--vb-text-secondary)',
            wordBreak: 'break-word'
          }}
        >
          {statusMsg.text}
        </div>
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
            border: `1px solid ${testResult.ok ? 'var(--vb-border)' : 'var(--vb-danger)'}`,
            fontSize: 11.5
          }}
        >
          <div>
            <strong>{testResult.ok ? 'Test Passed' : 'Test Failed'}</strong> · Latency:{' '}
            {fmtMs(testResult.measuredLatencyMs, 2)} ms · Max Jitter: {fmtMs(testResult.maxJitterMs, 2)} ms · XRuns:{' '}
            {testResult.xrunsObserved ?? 0}
          </div>
          <div style={{ color: 'var(--vb-text-secondary)', marginTop: 3 }}>
            {testResult.recommendation || testResult.errorMessage}
          </div>
        </div>
      )}
    </div>
  );
};
