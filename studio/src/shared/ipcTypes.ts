import type { ProjectData } from './projectTypes';
import type { ThemeTokens } from './themeTypes';
import type { DetachedWindowState, GraphicsPerfProfile, WorkspaceLayoutState, WorkspacePresetFile } from './workspaceTypes';

export type AudioApiType = 'wasapi_shared' | 'wasapi_exclusive' | 'directsound' | 'asio';

export interface AudioDeviceEntry {
  id: string;
  name: string;
  api: AudioApiType;
  isDefault: boolean;
  maxChannels: number;
}

export interface DeviceListResponse {
  inputs: AudioDeviceEntry[];
  outputs: AudioDeviceEntry[];
  asioDrivers: { name: string; clsid: string }[];
  asioSdkBound: boolean;
  note: string;
}

export interface DeviceConfigPayload {
  api: AudioApiType;
  inputDeviceId: string;
  outputDeviceId: string;
  sampleRate: number;
  bufferSizeFrames: number;
  inputChannels: number;
  outputChannels: number;
  enableInput: boolean;
}

export interface DeviceTestResponse {
  ok: boolean;
  api: AudioApiType;
  sampleRate: number;
  bufferSizeFrames: number;
  measuredLatencyMs: number;
  avgCallbackIntervalMs: number;
  maxJitterMs: number;
  callbacksObserved: number;
  xrunsObserved: number;
  recommendation: string;
  errorMessage: string;
}

export interface EngineTelemetryPayload {
  playheadSamples: number;
  sampleRate: number;
  bufferSizeFrames: number;
  isPlaying: boolean;
  isRecording: boolean;
  isLooping: boolean;
  loopStartSamples: number;
  loopEndSamples: number;
  recordedFrames: number;
  masterPeakL: number;
  masterPeakR: number;
  masterRmsL: number;
  masterRmsR: number;
  masterMomentaryLufs?: number;
  masterShortTermLufs?: number;
  masterTruePeakDb?: number;
  masterLimiterGrDb?: number;
  masterClipping: boolean;
  inputPeakL: number;
  inputPeakR: number;
  inputClipping: boolean;
  deviceConnected: boolean;
  audioCpuLoadPercent: number;
  estimatedLatencyMs: number;
  xrunCount: number;
  trackMeters: {
    trackId: number;
    peakL: number;
    peakR: number;
    rmsL: number;
    rmsR: number;
    gainReductionDb?: number;
  }[];
  liveWave: [number, number][];
}

export interface AiHardwareTelemetry {
  available: boolean;
  workerOnline: boolean;
  cpuPercent: number;
  ramUsedGb: number;
  ramTotalGb: number;
  cudaAvailable: boolean;
  gpuName: string | null;
  vramUsedMb: number | null;
  vramTotalMb: number | null;
  gpuUtilPercent: number | null;
  gpuTempC: number | null;
  note?: string;
}

export interface SharedAppSyncState {
  project: ProjectData;
  projectDir: string | null;
  isDirty: boolean;
  workspace: WorkspaceLayoutState;
  themeId: string;
  customThemes?: ThemeTokens[];
  graphicsProfile: GraphicsPerfProfile;
}

export interface VbDesktopApi {
  // Window identity & multi-window sync
  getWindowContext: () => Promise<{ windowId: string; mode: 'main' | 'popout' | 'workspace'; widgetId?: string }>;
  getSharedState: () => Promise<SharedAppSyncState>;
  broadcastStateUpdate: (patch: Partial<SharedAppSyncState>) => Promise<void>;
  onSharedStateUpdate: (cb: (state: SharedAppSyncState) => void) => () => void;
  openDetachedWindow: (winState: DetachedWindowState) => Promise<void>;
  closeDetachedWindow: (windowId: string) => Promise<void>;
  onDetachedWindowClosed: (cb: (windowId: string) => void) => () => void;
  onWindowBoundsChanged: (cb: (windowId: string, bounds: DetachedWindowState['bounds'], displayId?: number) => void) => () => void;

  // Audio Engine RPC
  engineCall: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  onTelemetry: (cb: (telemetry: EngineTelemetryPayload) => void) => () => void;
  onEngineStatus: (cb: (status: { running: boolean; message?: string }) => void) => () => void;

  // Project Persistence
  newProject: (name?: string) => Promise<{ project: ProjectData; projectDir: string | null }>;
  openProjectDialog: () => Promise<{ project: ProjectData; projectDir: string; recoveredCrash?: boolean } | null>;
  saveProject: (project: ProjectData, projectDir: string | null, saveAs?: boolean) => Promise<{ projectDir: string; savedAt: string } | null>;
  importWavDialog: (projectDir: string | null, targetSampleRate: number) => Promise<{
    filePath: string;
    relativePath: string;
    name: string;
    sourceId: string;
    frameCount: number;
    originalSampleRate: number;
  } | null>;
  importWavPath: (filePath: string, projectDir: string | null, targetSampleRate: number) => Promise<{
    filePath: string;
    relativePath: string;
    name: string;
    sourceId: string;
    frameCount: number;
    originalSampleRate: number;
  }>;
  prepareRecordingPath: (projectDir: string | null, trackName: string) => Promise<{ filePath: string; relativePath: string; sourceId: string }>;
  exportWavDialog: (defaultName: string) => Promise<string | null>;
  exportPortablePackageDialog: (
    project: ProjectData,
    projectDir: string | null
  ) => Promise<{ packageDir: string; assetCount: number; manifestPath: string } | null>;
  importPortablePackageDialog: () => Promise<{
    project: ProjectData;
    projectDir: string;
    integrity: { ok: boolean; missingAssets: string[]; corruptedAssets: string[]; verifiedCount: number };
  } | null>;
  validateProjectIntegrity: (projectDir: string | null) => Promise<{
    ok: boolean;
    missingAssets: string[];
    corruptedAssets: string[];
    verifiedCount: number;
  }>;

  // Workspace Presets
  listWorkspacePresets: () => Promise<WorkspacePresetFile[]>;
  saveWorkspacePreset: (preset: WorkspacePresetFile) => Promise<void>;
  deleteWorkspacePreset: (presetId: string) => Promise<void>;
  exportWorkspaceDialog: (preset: WorkspacePresetFile) => Promise<boolean>;
  importWorkspaceDialog: () => Promise<WorkspacePresetFile | null>;

  // AI Worker Telemetry & API
  getAiHardwareTelemetry: () => Promise<AiHardwareTelemetry>;
  aiRequest: (method: 'GET' | 'POST' | 'DELETE', apiPath: string, body?: unknown) => Promise<unknown>;
  saveTextDialog: (defaultName: string, content: string, filters?: { name: string; extensions: string[] }[]) => Promise<string | null>;
}
