import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { EngineStatusPayload, VbDesktopApi } from '../shared/ipcTypes';

const api: VbDesktopApi = {
  getWindowContext: () => ipcRenderer.invoke('vb:window:getContext'),
  getSharedState: () => ipcRenderer.invoke('vb:state:getShared'),
  broadcastStateUpdate: (patch) => ipcRenderer.invoke('vb:state:broadcast', patch),
  onSharedStateUpdate: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, state: Parameters<typeof cb>[0]) => cb(state);
    ipcRenderer.on('vb:state:updated', handler);
    return () => ipcRenderer.removeListener('vb:state:updated', handler);
  },
  openDetachedWindow: (winState) => ipcRenderer.invoke('vb:window:openDetached', winState),
  closeDetachedWindow: (windowId) => ipcRenderer.invoke('vb:window:closeDetached', windowId),
  onDetachedWindowClosed: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, windowId: string) => cb(windowId);
    ipcRenderer.on('vb:window:detachedClosed', handler);
    return () => ipcRenderer.removeListener('vb:window:detachedClosed', handler);
  },
  onWindowBoundsChanged: (cb) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      windowId: string,
      bounds: { x: number; y: number; width: number; height: number },
      displayId?: number
    ) => cb(windowId, bounds, displayId);
    ipcRenderer.on('vb:window:boundsChanged', handler);
    return () => ipcRenderer.removeListener('vb:window:boundsChanged', handler);
  },

  getPathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },

  engineCall: (method, params) => ipcRenderer.invoke('vb:engine:call', method, params ?? {}),
  getEngineStatus: () => ipcRenderer.invoke('vb:engine:getStatus'),
  restartEngine: () => ipcRenderer.invoke('vb:engine:restart'),
  onTelemetry: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, telemetry: Parameters<typeof cb>[0]) => cb(telemetry);
    ipcRenderer.on('vb:engine:telemetry', handler);
    return () => ipcRenderer.removeListener('vb:engine:telemetry', handler);
  },
  onEngineStatus: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, status: EngineStatusPayload) => cb(status);
    ipcRenderer.on('vb:engine:status', handler);
    return () => ipcRenderer.removeListener('vb:engine:status', handler);
  },

  newProject: (name) => ipcRenderer.invoke('vb:project:new', name),
  openProjectDialog: () => ipcRenderer.invoke('vb:project:openDialog'),
  saveProject: (project, projectDir, saveAs, createBackup) =>
    ipcRenderer.invoke('vb:project:save', project, projectDir, Boolean(saveAs), createBackup !== false),
  clearProjectLock: (projectDir) => ipcRenderer.invoke('vb:project:clearLock', projectDir),
  importWavDialog: (projectDir, targetSampleRate) =>
    ipcRenderer.invoke('vb:project:importWavDialog', projectDir, targetSampleRate),
  importWavPath: (filePath, projectDir, targetSampleRate) =>
    ipcRenderer.invoke('vb:project:importWavPath', filePath, projectDir, targetSampleRate),
  prepareRecordingPath: (projectDir, trackName) =>
    ipcRenderer.invoke('vb:project:prepareRecordingPath', projectDir, trackName),
  prepareDerivedAudioPath: (projectDir, subfolder, prefix, ext) =>
    ipcRenderer.invoke('vb:project:prepareDerivedAudioPath', projectDir, subfolder, prefix, ext),
  exportWavDialog: (defaultName, filters) =>
    ipcRenderer.invoke('vb:project:exportWavDialog', defaultName, filters),
  openDirectoryDialog: (title, defaultPath) =>
    ipcRenderer.invoke('vb:file:openDirectoryDialog', title, defaultPath),
  deleteTempFile: (filePath) => ipcRenderer.invoke('vb:file:deleteTempFile', filePath),
  exportPortablePackageDialog: (project, projectDir) =>
    ipcRenderer.invoke('vb:project:exportPortable', project, projectDir),
  importPortablePackageDialog: () => ipcRenderer.invoke('vb:project:importPortable'),
  validateProjectIntegrity: (projectDir) => ipcRenderer.invoke('vb:project:validateIntegrity', projectDir),

  listWorkspacePresets: () => ipcRenderer.invoke('vb:workspace:listPresets'),
  saveWorkspacePreset: (preset) => ipcRenderer.invoke('vb:workspace:savePreset', preset),
  deleteWorkspacePreset: (presetId) => ipcRenderer.invoke('vb:workspace:deletePreset', presetId),
  exportWorkspaceDialog: (preset) => ipcRenderer.invoke('vb:workspace:exportDialog', preset),
  importWorkspaceDialog: () => ipcRenderer.invoke('vb:workspace:importDialog'),
  loadUserSettings: () => ipcRenderer.invoke('vb:settings:load'),
  saveUserSettings: (settings) => ipcRenderer.invoke('vb:settings:save', settings),

  getAiHardwareTelemetry: () => ipcRenderer.invoke('vb:ai:hardware'),
  aiRequest: (method, apiPath, body) => ipcRenderer.invoke('vb:ai:request', method, apiPath, body),
  saveTextDialog: (defaultName, content, filters) =>
    ipcRenderer.invoke('vb:file:saveTextDialog', defaultName, content, filters),
  savePngDialog: (defaultName, dataUrl) =>
    ipcRenderer.invoke('vb:file:savePngDialog', defaultName, dataUrl)
};

contextBridge.exposeInMainWorld('vbApi', api);
