import type { ProjectData } from './projectTypes';
import type { ThemeTokens } from './themeTypes';
import type {
  BackgroundCustomization,
  DetachedWindowState,
  GraphicsPerfProfile,
  ShortcutBinding,
  WorkspaceLayoutState,
  WorkspacePresetFile
} from './workspaceTypes';

export type AudioApiType = 'wasapi_shared' | 'wasapi_exclusive' | 'directsound' | 'asio';

export interface AudioDeviceEntry {
  id: string;
  name: string;
  api: AudioApiType;
  isDefault: boolean;
  maxChannels: number;
  nativeSampleRate?: number;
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
  inputChannelIndex?: number;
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

export interface EngineStatusPayload {
  running: boolean;
  message?: string;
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

export interface UserSettingsData {
  schemaVersion: number;
  themeId: string;
  customThemes: ThemeTokens[];
  shortcuts: ShortcutBinding[];
  graphicsProfile: GraphicsPerfProfile;
  background: BackgroundCustomization;
  lastLayout?: WorkspaceLayoutState;
}

export interface SharedAppSyncState {
  project: ProjectData;
  projectDir: string | null;
  isDirty: boolean;
  workspace: WorkspaceLayoutState;
  themeId: string;
  customThemes?: ThemeTokens[];
  graphicsProfile: GraphicsPerfProfile;
  background?: BackgroundCustomization;
  shortcuts?: ShortcutBinding[];
}

export type DerivedAudioSubfolder = 'renders' | 'stems' | 'midi';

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

  // Electron 33 File path helper (replaces removed File.path under sandbox/contextIsolation)
  getPathForFile?: (file: File) => string;

  // Audio Engine RPC & lifecycle
  engineCall: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  getEngineStatus?: () => Promise<EngineStatusPayload>;
  restartEngine?: () => Promise<EngineStatusPayload>;
  onTelemetry: (cb: (telemetry: EngineTelemetryPayload) => void) => () => void;
  onEngineStatus: (cb: (status: EngineStatusPayload) => void) => () => void;

  // Project Persistence
  newProject: (name?: string) => Promise<{ project: ProjectData; projectDir: string | null }>;
  openProjectDialog: () => Promise<{ project: ProjectData; projectDir: string; recoveredCrash?: boolean; recoveredFromBackup?: boolean } | null>;
  saveProject: (
    project: ProjectData,
    projectDir: string | null,
    saveAs?: boolean,
    createBackup?: boolean
  ) => Promise<{ projectDir: string; savedAt: string; project?: ProjectData } | null>;
  clearProjectLock?: (projectDir: string | null) => Promise<void>;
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
  prepareDerivedAudioPath?: (
    projectDir: string | null,
    subfolder: DerivedAudioSubfolder,
    prefix: string,
    ext?: string
  ) => Promise<{ filePath: string; relativePath: string; sourceId: string; dirPath: string }>;
  exportWavDialog: (defaultName: string, filters?: { name: string; extensions: string[] }[]) => Promise<string | null>;
  openDirectoryDialog?: (title?: string, defaultPath?: string) => Promise<string | null>;
  deleteTempFile?: (filePath: string) => Promise<boolean>;
  exportPortablePackageDialog: (
    project: ProjectData,
    projectDir: string | null
  ) => Promise<{ packageDir: string; assetCount: number; manifestPath: string; missingAssets?: string[] } | null>;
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

  // Workspace Presets & Persistent Settings
  listWorkspacePresets: () => Promise<WorkspacePresetFile[]>;
  saveWorkspacePreset: (preset: WorkspacePresetFile) => Promise<void>;
  deleteWorkspacePreset: (presetId: string) => Promise<void>;
  exportWorkspaceDialog: (preset: WorkspacePresetFile) => Promise<boolean>;
  importWorkspaceDialog: () => Promise<WorkspacePresetFile | null>;
  loadUserSettings?: () => Promise<UserSettingsData | null>;
  saveUserSettings?: (settings: UserSettingsData) => Promise<void>;

  // AI Worker Telemetry & API
  getAiHardwareTelemetry: () => Promise<AiHardwareTelemetry>;
  aiRequest: (method: 'GET' | 'POST' | 'DELETE', apiPath: string, body?: unknown) => Promise<unknown>;
  saveTextDialog: (defaultName: string, content: string, filters?: { name: string; extensions: string[] }[]) => Promise<string | null>;
  savePngDialog?: (defaultName: string, dataUrl: string) => Promise<string | null>;
}
