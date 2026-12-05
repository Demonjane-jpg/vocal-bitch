import type { EngineTelemetryPayload } from '../../shared/ipcTypes';

type Listener = (t: EngineTelemetryPayload) => void;

const initialTelemetry: EngineTelemetryPayload = {
  playheadSamples: 0,
  sampleRate: 48000,
  bufferSizeFrames: 256,
  isPlaying: false,
  isRecording: false,
  isLooping: false,
  loopStartSamples: 0,
  loopEndSamples: 0,
  recordedFrames: 0,
  masterPeakL: 0,
  masterPeakR: 0,
  masterRmsL: 0,
  masterRmsR: 0,
  masterClipping: false,
  inputPeakL: 0,
  inputPeakR: 0,
  inputClipping: false,
  deviceConnected: false,
  audioCpuLoadPercent: 0,
  estimatedLatencyMs: 0,
  xrunCount: 0,
  trackMeters: [],
  liveWave: []
};

class TelemetryStore {
  private current: EngineTelemetryPayload = initialTelemetry;
  private listeners = new Set<Listener>();

  public get(): EngineTelemetryPayload {
    return this.current;
  }

  public update(next: EngineTelemetryPayload): void {
    this.current = next;
    for (const cb of this.listeners) {
      try {
        cb(next);
      } catch (err) {
        console.error('[TelemetryStore listener error]', err);
      }
    }
  }

  public subscribe(cb: Listener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
}

export const telemetryStore = new TelemetryStore();
