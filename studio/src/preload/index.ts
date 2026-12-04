import { contextBridge, ipcRenderer } from 'electron';
import type { VbDesktopApi } from '../shared/ipcTypes';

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

  engineCall: (method, params) => ipcRenderer.invoke('vb:engine:call', method, params ?? {}),
  onTelemetry: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, telemetry: Parameters<typeof cb>[0]) => cb(telemetry);
    ipcRenderer.on('vb:engine:telemetry', handler);
    return () => ipcRenderer.removeListener('vb:engine:telemetry', handler);
  },
  onEngineStatus: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, status: { running: boolean; message?: string }) => cb(status);
    ipcRenderer.on('vb:engine:status', handler);
    return () => ipcRenderer.removeListener('vb:engine:status', handler);
  },

  newProject: (name) => ipcRenderer.invoke('vb:project:new', name),
  openProjectDialog: () => ipcRenderer.invoke('vb:project:openDialog'),
  saveProject: (project, projectDir, saveAs) => ipcRenderer.invoke('vb:project:save', project, projectDir, Boolean(saveAs)),
  importWavDialog: (projectDir, targetSampleRate) =>
    ipcRenderer.invoke('vb:project:importWavDialog', projectDir, targetSampleRate),
  importWavPath: (filePath, projectDir, targetSampleRate) =>
    ipcRenderer.invoke('vb:project:importWavPath', filePath, projectDir, targetSampleRate),
  prepareRecordingPath: (projectDir, trackName) =>
    ipcRenderer.invoke('vb:project:prepareRecordingPath', projectDir, trackName),
  exportWavDialog: (defaultName) => ipcRenderer.invoke('vb:project:exportWavDialog', defaultName),
  exportPortablePackageDialog: (project, projectDir) =>
    ipcRenderer.invoke('vb:project:exportPortable', project, projectDir),
  importPortablePackageDialog: () => ipcRenderer.invoke('vb:project:importPortable'),
  validateProjectIntegrity: (projectDir) => ipcRenderer.invoke('vb:project:validateIntegrity', projectDir),

  listWorkspacePresets: () => ipcRenderer.invoke('vb:workspace:listPresets'),
  saveWorkspacePreset: (preset) => ipcRenderer.invoke('vb:workspace:savePreset', preset),
  deleteWorkspacePreset: (presetId) => ipcRenderer.invoke('vb:workspace:deletePreset', presetId),
  exportWorkspaceDialog: (preset) => ipcRenderer.invoke('vb:workspace:exportDialog', preset),
  importWorkspaceDialog: () => ipcRenderer.invoke('vb:workspace:importDialog'),

  getAiHardwareTelemetry: () => ipcRenderer.invoke('vb:ai:hardware'),
  aiRequest: (method, apiPath, body) => ipcRenderer.invoke('vb:ai:request', method, apiPath, body),
  saveTextDialog: (defaultName, content, filters) =>
    ipcRenderer.invoke('vb:file:saveTextDialog', defaultName, content, filters)
};

contextBridge.exposeInMainWorld('vbApi', api);
