import { app, dialog, ipcMain } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { createDefaultProject } from '../shared/projectTypes';
import type { SharedAppSyncState } from '../shared/ipcTypes';
import type { WorkspacePresetFile } from '../shared/workspaceTypes';
import { EngineSupervisor } from './engineSupervisor';
import { AiWorkerSupervisor } from './aiSupervisor';
import { WindowManager } from './windowManager';
import {
  buildRecordingTargetPath,
  clearSessionLock,
  copyImportedAudioToProject,
  exportPortablePackage,
  importPortablePackage,
  loadProjectBundle,
  saveProjectBundle,
  validateProjectIntegrity
} from './projectStorage';
import {
  deleteWorkspacePresetFile,
  listSavedWorkspacePresets,
  saveWorkspacePresetFile
} from './workspaceStorage';

const engine = new EngineSupervisor();
const aiWorker = new AiWorkerSupervisor();
const windows = new WindowManager();

const sharedState: SharedAppSyncState = {
  project: createDefaultProject(),
  projectDir: null,
  isDirty: false,
  workspace: {
    schemaVersion: 1,
    presetId: 'all_in_one',
    presetName: 'All-in-One Studio',
    mainRoot: null,
    floating: [],
    minimized: [],
    maximized: null,
    detachedWindows: [],
    editMode: false,
    workspaceLocked: false,
    autoLockDuringRecording: true,
    reflowMode: 'intelligent',
    sidebarCollapsed: false
  },
  themeId: 'iridescent_glass',
  graphicsProfile: 'balanced'
};

function registerIpc(): void {
  ipcMain.handle('vb:window:getContext', (event) => {
    return windows.getContextByWebContentsId(event.sender.id);
  });

  ipcMain.handle('vb:state:getShared', () => {
    return sharedState;
  });

  ipcMain.handle('vb:state:broadcast', (event, patch: Partial<SharedAppSyncState>) => {
    Object.assign(sharedState, patch);
    windows.broadcastSharedState(sharedState, event.sender.id);
  });

  ipcMain.handle('vb:window:openDetached', (_e, winState) => {
    windows.openDetachedWindow(winState);
  });

  ipcMain.handle('vb:window:closeDetached', (_e, windowId: string) => {
    windows.closeDetachedWindow(windowId);
  });

  ipcMain.handle('vb:engine:call', async (_e, method: string, params: Record<string, unknown>) => {
    return engine.call(method, params);
  });

  ipcMain.handle('vb:project:new', (_e, name?: string) => {
    clearSessionLock(sharedState.projectDir);
    sharedState.project = createDefaultProject(name || 'Untitled Vocal Project');
    sharedState.projectDir = null;
    sharedState.isDirty = false;
    return { project: sharedState.project, projectDir: null };
  });

  ipcMain.handle('vb:project:openDialog', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Open Vocal Bitch Project Folder (.vbproj)',
      properties: ['openDirectory']
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const dir = res.filePaths[0];
    const loaded = loadProjectBundle(dir);
    clearSessionLock(sharedState.projectDir);
    sharedState.project = loaded.project;
    sharedState.projectDir = dir;
    sharedState.isDirty = false;
    return { project: loaded.project, projectDir: dir, recoveredCrash: loaded.recoveredCrash };
  });

  ipcMain.handle('vb:project:save', async (_e, project, projectDir: string | null, saveAs: boolean) => {
    let targetDir = projectDir;
    if (!targetDir || saveAs) {
      const res = await dialog.showSaveDialog({
        title: 'Save Vocal Bitch Project (.vbproj folder)',
        defaultPath: path.join(app.getPath('documents'), `${project.name || 'VocalSong'}.vbproj`)
      });
      if (res.canceled || !res.filePath) return null;
      targetDir = res.filePath.endsWith('.vbproj') ? res.filePath : `${res.filePath}.vbproj`;
    }
    const savedAt = saveProjectBundle(project, targetDir, true);
    sharedState.project = { ...project, modifiedAt: savedAt };
    sharedState.projectDir = targetDir;
    sharedState.isDirty = false;
    return { projectDir: targetDir, savedAt };
  });

  const importWavFileInternal = async (
    srcPath: string,
    projectDir: string | null,
    targetSampleRate: number
  ) => {
    const copied = copyImportedAudioToProject(srcPath, projectDir);
    const sourceId = `src_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const loaded = (await engine.call('audio.loadSource', {
      sourceId,
      filePath: copied.destPath
    })) as { sourceId: string; frameCount: number; originalSampleRate: number };

    void targetSampleRate;
    return {
      filePath: copied.destPath,
      relativePath: copied.relativePath,
      name: copied.fileName,
      sourceId: loaded.sourceId,
      frameCount: loaded.frameCount,
      originalSampleRate: loaded.originalSampleRate
    };
  };

  ipcMain.handle('vb:project:importWavDialog', async (_e, projectDir: string | null, targetSampleRate: number) => {
    const res = await dialog.showOpenDialog({
      title: 'Import WAV Audio',
      filters: [{ name: 'WAV Audio', extensions: ['wav'] }],
      properties: ['openFile']
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return importWavFileInternal(res.filePaths[0], projectDir, targetSampleRate);
  });

  ipcMain.handle(
    'vb:project:importWavPath',
    async (_e, filePath: string, projectDir: string | null, targetSampleRate: number) => {
      return importWavFileInternal(filePath, projectDir, targetSampleRate);
    }
  );

  ipcMain.handle('vb:project:prepareRecordingPath', (_e, projectDir: string | null, trackName: string) => {
    return buildRecordingTargetPath(projectDir, trackName);
  });

  ipcMain.handle('vb:project:exportWavDialog', async (_e, defaultName: string) => {
    const res = await dialog.showSaveDialog({
      title: 'Export WAV Mixdown',
      defaultPath: path.join(app.getPath('music'), `${defaultName || 'VocalBitch_Mix'}.wav`),
      filters: [{ name: 'WAV Audio', extensions: ['wav'] }]
    });
    if (res.canceled || !res.filePath) return null;
    return res.filePath;
  });

  ipcMain.handle(
    'vb:project:exportPortable',
    async (_e, project, projectDir: string | null) => {
      const res = await dialog.showSaveDialog({
        title: 'Export Portable Vocal Bitch Package (.vbpkg)',
        defaultPath: path.join(app.getPath('documents'), `${project.name || 'VocalProject'}.vbpkg`),
        properties: ['createDirectory']
      });
      if (res.canceled || !res.filePath) return null;
      return exportPortablePackage(project, projectDir, res.filePath);
    }
  );

  ipcMain.handle('vb:project:importPortable', async () => {
    const pickPkg = await dialog.showOpenDialog({
      title: 'Select Portable Vocal Bitch Package (.vbpkg folder)',
      properties: ['openDirectory']
    });
    if (pickPkg.canceled || pickPkg.filePaths.length === 0) return null;
    const pkgDir = pickPkg.filePaths[0];
    const destPick = await dialog.showOpenDialog({
      title: 'Choose Destination Folder for Imported Project',
      properties: ['openDirectory', 'createDirectory']
    });
    if (destPick.canceled || destPick.filePaths.length === 0) return null;
    const targetDir = path.join(destPick.filePaths[0], `${path.basename(pkgDir, '.vbpkg')}.vbproj`);
    const imported = importPortablePackage(pkgDir, targetDir);
    clearSessionLock(sharedState.projectDir);
    sharedState.project = imported.project;
    sharedState.projectDir = targetDir;
    sharedState.isDirty = false;
    return { project: imported.project, projectDir: targetDir, integrity: imported.integrity };
  });

  ipcMain.handle('vb:project:validateIntegrity', (_e, projectDir: string | null) => {
    if (!projectDir) {
      return { ok: false, missingAssets: ['Project not saved to disk yet'], corruptedAssets: [], verifiedCount: 0 };
    }
    return validateProjectIntegrity(projectDir);
  });

  ipcMain.handle('vb:workspace:listPresets', () => listSavedWorkspacePresets());
  ipcMain.handle('vb:workspace:savePreset', (_e, preset: WorkspacePresetFile) => {
    saveWorkspacePresetFile(preset);
  });
  ipcMain.handle('vb:workspace:deletePreset', (_e, presetId: string) => {
    deleteWorkspacePresetFile(presetId);
  });
  ipcMain.handle('vb:workspace:exportDialog', async (_e, preset: WorkspacePresetFile) => {
    const res = await dialog.showSaveDialog({
      title: 'Export Workspace Preset',
      defaultPath: path.join(app.getPath('documents'), `${preset.name || 'workspace'}.vbworkspace.json`),
      filters: [{ name: 'Vocal Bitch Workspace', extensions: ['vbworkspace.json', 'json'] }]
    });
    if (res.canceled || !res.filePath) return false;
    fs.writeFileSync(res.filePath, JSON.stringify(preset, null, 2), 'utf8');
    return true;
  });
  ipcMain.handle('vb:workspace:importDialog', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Import Workspace Preset',
      filters: [{ name: 'Vocal Bitch Workspace', extensions: ['json'] }],
      properties: ['openFile']
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const parsed = JSON.parse(fs.readFileSync(res.filePaths[0], 'utf8')) as WorkspacePresetFile;
    if (!parsed?.schemaVersion || (!parsed?.layout && !parsed?.themeId)) {
      throw new Error('Invalid .vbworkspace.json file.');
    }
    return parsed;
  });

  ipcMain.handle('vb:ai:hardware', async () => {
    return aiWorker.getHardwareTelemetry();
  });

  ipcMain.handle(
    'vb:ai:request',
    async (_e, method: 'GET' | 'POST' | 'DELETE', apiPath: string, body?: unknown) => {
      return aiWorker.request(method, apiPath, body);
    }
  );

  ipcMain.handle(
    'vb:file:saveTextDialog',
    async (
      _e,
      defaultName: string,
      content: string,
      filters?: { name: string; extensions: string[] }[]
    ) => {
      const res = await dialog.showSaveDialog({
        defaultPath: path.join(app.getPath('documents'), defaultName),
        filters: filters ?? [{ name: 'Text / Lyrics', extensions: ['lrc', 'txt'] }]
      });
      if (res.canceled || !res.filePath) return null;
      fs.writeFileSync(res.filePath, content, 'utf8');
      return res.filePath;
    }
  );
}

app.whenReady().then(async () => {
  registerIpc();
  windows.registerDisplayWatchers();

  engine.on('telemetry', (t) => {
    windows.broadcastToAll('vb:engine:telemetry', t);
  });
  engine.on('status', (s) => {
    windows.broadcastToAll('vb:engine:status', s);
  });

  try {
    await engine.start();
  } catch (err) {
    console.error('Failed to start vb-engine:', err);
  }

  // Optional AI worker startup (non-blocking if python env isn't set up yet)
  void aiWorker.startIfAvailable();

  windows.createMainWindow();
});

app.on('before-quit', async () => {
  clearSessionLock(sharedState.projectDir);
  windows.closeAllDetached();
  aiWorker.stop();
  await engine.stop();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
