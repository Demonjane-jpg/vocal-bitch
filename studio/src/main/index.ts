import { app, dialog, ipcMain } from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createDefaultProject, type ProjectData } from '../shared/projectTypes';
import type { DerivedAudioSubfolder, SharedAppSyncState, UserSettingsData } from '../shared/ipcTypes';
import type { WorkspacePresetFile } from '../shared/workspaceTypes';
import { EngineSupervisor } from './engineSupervisor';
import { AiWorkerSupervisor } from './aiSupervisor';
import { WindowManager } from './windowManager';
import {
  buildDerivedAudioPath,
  buildRecordingTargetPath,
  clearSessionLock,
  copyImportedAudioToProject,
  exportPortablePackage,
  importPortablePackage,
  loadProjectBundle,
  loadUserSettingsFile,
  saveProjectBundle,
  saveUserSettingsFile,
  validateProjectIntegrity,
  writeJsonAtomic
} from './projectStorage';
import { sanitizeSegment } from './portablePackage';
import {
  deleteWorkspacePresetFile,
  listSavedWorkspacePresets,
  saveWorkspacePresetFile
} from './workspaceStorage';

const engine = new EngineSupervisor();
const aiWorker = new AiWorkerSupervisor();
const windows = new WindowManager();

let isShuttingDown = false;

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

const ALLOWED_SHARED_KEYS = new Set<keyof SharedAppSyncState>([
  'project',
  'projectDir',
  'isDirty',
  'workspace',
  'themeId',
  'customThemes',
  'graphicsProfile',
  'background',
  'shortcuts'
]);

const ALLOWED_AI_METHODS = new Set(['GET', 'POST', 'DELETE']);

function sameDir(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

function registerIpc(): void {
  ipcMain.handle('vb:window:getContext', (event) => {
    return windows.getContextByWebContentsId(event.sender.id);
  });

  ipcMain.handle('vb:state:getShared', () => {
    return sharedState;
  });

  ipcMain.handle('vb:state:broadcast', (event, patch: Partial<SharedAppSyncState>) => {
    if (!patch || typeof patch !== 'object') return;
    for (const key of Object.keys(patch) as (keyof SharedAppSyncState)[]) {
      if (ALLOWED_SHARED_KEYS.has(key) && patch[key] !== undefined) {
        (sharedState as unknown as Record<string, unknown>)[key] = patch[key];
      }
    }
    windows.broadcastSharedState(sharedState, event.sender.id);
  });

  ipcMain.handle('vb:window:openDetached', (_e, winState) => {
    windows.openDetachedWindow(winState);
  });

  ipcMain.handle('vb:window:closeDetached', (_e, windowId: string) => {
    if (typeof windowId !== 'string' || !windowId) return;
    windows.closeDetachedWindow(windowId);
  });

  ipcMain.handle('vb:engine:call', async (_e, method: string, params: Record<string, unknown>) => {
    if (typeof method !== 'string' || !method) {
      throw new Error('Invalid engine RPC method.');
    }
    return engine.call(method, params && typeof params === 'object' ? params : {});
  });

  ipcMain.handle('vb:engine:getStatus', () => {
    return engine.getStatus();
  });

  ipcMain.handle('vb:engine:restart', async () => {
    await engine.stop();
    try {
      await engine.start();
      // Re-load cached project audio assets after engine restart
      for (const asset of Object.values(sharedState.project.assets || {})) {
        if (asset.absolutePath && fs.existsSync(asset.absolutePath)) {
          try {
            await engine.call('audio.loadSource', {
              sourceId: asset.sourceId,
              filePath: asset.absolutePath
            });
          } catch {
            // Skip missing/unreadable asset cleanly
          }
        }
      }
    } catch {
      // Status already updated & broadcast by EngineSupervisor
    }
    return engine.getStatus();
  });

  ipcMain.handle('vb:project:new', (event, name?: string) => {
    clearSessionLock(sharedState.projectDir);
    sharedState.project = createDefaultProject(typeof name === 'string' && name.trim() ? name.trim() : 'Untitled Vocal Project');
    sharedState.projectDir = null;
    sharedState.isDirty = false;
    windows.broadcastSharedState(sharedState, event.sender.id);
    return { project: sharedState.project, projectDir: null };
  });

  ipcMain.handle('vb:project:clearLock', (_e, projectDir: string | null) => {
    clearSessionLock(projectDir ?? sharedState.projectDir);
    if (!projectDir || sameDir(projectDir, sharedState.projectDir)) {
      sharedState.projectDir = null;
    }
  });

  ipcMain.handle('vb:project:openDialog', async (event) => {
    const res = await dialog.showOpenDialog({
      title: 'Open Vocal Bitch Project Folder (.vbproj)',
      properties: ['openDirectory']
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const dir = res.filePaths[0];
    const oldDir = sharedState.projectDir;
    const loaded = loadProjectBundle(dir);
    if (oldDir && !sameDir(oldDir, dir)) {
      clearSessionLock(oldDir);
    }
    sharedState.project = loaded.project;
    sharedState.projectDir = dir;
    sharedState.isDirty = false;
    windows.broadcastSharedState(sharedState, event.sender.id);
    return {
      project: loaded.project,
      projectDir: dir,
      recoveredCrash: loaded.recoveredCrash,
      recoveredFromBackup: loaded.recoveredFromBackup
    };
  });

  ipcMain.handle(
    'vb:project:save',
    async (event, project: ProjectData, projectDir: string | null, saveAs: boolean, createBackup = true) => {
      let targetDir = projectDir;
      if (!targetDir || saveAs) {
        const safeName = sanitizeSegment(project?.name || 'VocalSong', 'VocalSong');
        const res = await dialog.showSaveDialog({
          title: 'Save Vocal Bitch Project (.vbproj folder)',
          defaultPath: path.join(app.getPath('documents'), `${safeName}.vbproj`)
        });
        if (res.canceled || !res.filePath) return null;
        targetDir = res.filePath.endsWith('.vbproj') ? res.filePath : `${res.filePath}.vbproj`;
      }

      const prevDir = sharedState.projectDir;
      const saved = saveProjectBundle(project, targetDir, createBackup !== false, prevDir);
      if (prevDir && !sameDir(prevDir, targetDir)) {
        clearSessionLock(prevDir);
      }
      sharedState.project = saved.project;
      sharedState.projectDir = targetDir;
      sharedState.isDirty = false;
      windows.broadcastSharedState(sharedState, event.sender.id);
      return { projectDir: targetDir, savedAt: saved.savedAt, project: saved.project };
    }
  );

  const importWavFileInternal = async (
    srcPath: string,
    projectDir: string | null,
    targetSampleRate: number
  ) => {
    if (typeof srcPath !== 'string' || !srcPath || !fs.existsSync(srcPath)) {
      throw new Error(`Audio file not found: ${srcPath}`);
    }
    const copied = copyImportedAudioToProject(srcPath, projectDir);
    const sourceId = `src_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    try {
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
    } catch (err) {
      // Remove orphaned copy if engine rejected the WAV
      try {
        if (fs.existsSync(copied.destPath)) fs.unlinkSync(copied.destPath);
      } catch {
        // ignore
      }
      throw err;
    }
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
    return buildRecordingTargetPath(projectDir, typeof trackName === 'string' ? trackName : 'vocal');
  });

  ipcMain.handle(
    'vb:project:prepareDerivedAudioPath',
    (_e, projectDir: string | null, subfolder: DerivedAudioSubfolder, prefix: string, ext?: string) => {
      return buildDerivedAudioPath(
        projectDir,
        subfolder,
        typeof prefix === 'string' ? prefix : 'render',
        typeof ext === 'string' && ext ? ext : '.wav'
      );
    }
  );

  ipcMain.handle(
    'vb:project:exportWavDialog',
    async (_e, defaultName: string, filters?: { name: string; extensions: string[] }[]) => {
      const safeName = sanitizeSegment(defaultName || 'VocalBitch_Mix', 'VocalBitch_Mix');
      const hasExt = /\.[a-z0-9]{2,5}$/i.test(safeName);
      const res = await dialog.showSaveDialog({
        title: 'Export Audio Mixdown',
        defaultPath: path.join(app.getPath('music'), hasExt ? safeName : `${safeName}.wav`),
        filters: filters && filters.length > 0 ? filters : [{ name: 'WAV Audio', extensions: ['wav'] }]
      });
      if (res.canceled || !res.filePath) return null;
      return res.filePath;
    }
  );

  ipcMain.handle('vb:file:openDirectoryDialog', async (_e, title?: string, defaultPath?: string) => {
    const res = await dialog.showOpenDialog({
      title: typeof title === 'string' && title ? title : 'Select Output Folder',
      defaultPath: typeof defaultPath === 'string' && defaultPath ? defaultPath : app.getPath('music'),
      properties: ['openDirectory', 'createDirectory']
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('vb:file:deleteTempFile', (_e, filePath: string) => {
    if (typeof filePath !== 'string' || !filePath) return false;
    const base = path.basename(filePath);
    const resolved = path.resolve(filePath).toLowerCase();
    const tmpRoot = path.resolve(os.tmpdir()).toLowerCase();
    const userRoot = path.resolve(app.getPath('userData')).toLowerCase();
    const isMarkedTemp = base.includes('.vb_tmp_') || base.endsWith('.tmp.wav');
    if (!isMarkedTemp && !resolved.startsWith(tmpRoot + path.sep) && !resolved.startsWith(userRoot + path.sep)) {
      return false;
    }
    try {
      if (fs.existsSync(filePath) && fs.lstatSync(filePath).isFile()) {
        fs.unlinkSync(filePath);
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  });

  ipcMain.handle(
    'vb:project:exportPortable',
    async (_e, project: ProjectData, projectDir: string | null) => {
      const safeName = sanitizeSegment(project?.name || 'VocalProject', 'VocalProject');
      const res = await dialog.showSaveDialog({
        title: 'Export Portable Vocal Bitch Package (.vbpkg)',
        defaultPath: path.join(app.getPath('documents'), `${safeName}.vbpkg`),
        properties: ['createDirectory']
      });
      if (res.canceled || !res.filePath) return null;
      const destDir = res.filePath.endsWith('.vbpkg') ? res.filePath : `${res.filePath}.vbpkg`;
      return exportPortablePackage(project, projectDir, destDir);
    }
  );

  ipcMain.handle('vb:project:importPortable', async (event) => {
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
    const safePkgName = sanitizeSegment(path.basename(pkgDir, '.vbpkg'), 'ImportedProject');
    const targetDir = path.join(destPick.filePaths[0], `${safePkgName}.vbproj`);
    const oldDir = sharedState.projectDir;
    const imported = importPortablePackage(pkgDir, targetDir);
    if (oldDir && !sameDir(oldDir, targetDir)) {
      clearSessionLock(oldDir);
    }
    sharedState.project = imported.project;
    sharedState.projectDir = targetDir;
    sharedState.isDirty = false;
    windows.broadcastSharedState(sharedState, event.sender.id);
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
    if (typeof presetId !== 'string' || !presetId) return;
    deleteWorkspacePresetFile(presetId);
  });
  ipcMain.handle('vb:workspace:exportDialog', async (_e, preset: WorkspacePresetFile) => {
    const safeName = sanitizeSegment(preset?.name || 'workspace', 'workspace');
    const res = await dialog.showSaveDialog({
      title: 'Export Workspace Preset',
      defaultPath: path.join(app.getPath('documents'), `${safeName}.vbworkspace.json`),
      filters: [{ name: 'Vocal Bitch Workspace (*.json)', extensions: ['json'] }]
    });
    if (res.canceled || !res.filePath) return false;
    writeJsonAtomic(res.filePath, preset);
    return true;
  });
  ipcMain.handle('vb:workspace:importDialog', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Import Workspace Preset',
      filters: [{ name: 'Vocal Bitch Workspace (*.json)', extensions: ['json'] }],
      properties: ['openFile']
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const parsed = JSON.parse(fs.readFileSync(res.filePaths[0], 'utf8')) as WorkspacePresetFile;
    if (!parsed?.schemaVersion || (!parsed?.layout && !parsed?.themeId && !parsed?.background)) {
      throw new Error('Invalid .vbworkspace.json file.');
    }
    return parsed;
  });

  ipcMain.handle('vb:settings:load', () => loadUserSettingsFile());
  ipcMain.handle('vb:settings:save', (_e, settings: UserSettingsData) => {
    if (!settings || typeof settings !== 'object') return;
    saveUserSettingsFile(settings);
  });

  ipcMain.handle('vb:ai:hardware', async () => {
    return aiWorker.getHardwareTelemetry();
  });

  ipcMain.handle(
    'vb:ai:request',
    async (_e, method: 'GET' | 'POST' | 'DELETE', apiPath: string, body?: unknown) => {
      if (typeof method !== 'string' || !ALLOWED_AI_METHODS.has(method)) {
        throw new Error(`Unsupported AI worker HTTP method: ${String(method)}`);
      }
      if (typeof apiPath !== 'string' || !apiPath.startsWith('/') || /[\r\n]/.test(apiPath)) {
        throw new Error('Invalid AI worker API path.');
      }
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
      const safeName = sanitizeSegment(defaultName || 'lyrics.lrc', 'lyrics.lrc');
      const res = await dialog.showSaveDialog({
        defaultPath: path.join(app.getPath('documents'), safeName),
        filters: filters && filters.length > 0 ? filters : [{ name: 'Text / Lyrics', extensions: ['lrc', 'txt'] }]
      });
      if (res.canceled || !res.filePath) return null;
      fs.writeFileSync(res.filePath, typeof content === 'string' ? content : '', 'utf8');
      return res.filePath;
    }
  );

  ipcMain.handle('vb:file:savePngDialog', async (_e, defaultName: string, dataUrl: string) => {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) {
      throw new Error('Expected a valid PNG data URL.');
    }
    const safeName = sanitizeSegment(defaultName || 'cover_frame.png', 'cover_frame.png');
    const finalName = safeName.toLowerCase().endsWith('.png') ? safeName : `${safeName}.png`;
    const res = await dialog.showSaveDialog({
      title: 'Save PNG Frame',
      defaultPath: path.join(app.getPath('pictures'), finalName),
      filters: [{ name: 'PNG Image', extensions: ['png'] }]
    });
    if (res.canceled || !res.filePath) return null;
    const raw = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64');
    fs.writeFileSync(res.filePath, raw);
    return res.filePath;
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    windows.focusMainWindow();
  });

  app.whenReady().then(async () => {
    registerIpc();
    windows.registerDisplayWatchers();

    // Hydrate saved user theme/profile preferences into initial sharedState before opening windows
    const savedSettings = loadUserSettingsFile();
    if (savedSettings) {
      if (savedSettings.themeId) sharedState.themeId = savedSettings.themeId;
      if (Array.isArray(savedSettings.customThemes)) sharedState.customThemes = savedSettings.customThemes;
      if (savedSettings.graphicsProfile) sharedState.graphicsProfile = savedSettings.graphicsProfile;
      if (savedSettings.background) sharedState.background = savedSettings.background;
      if (Array.isArray(savedSettings.shortcuts)) sharedState.shortcuts = savedSettings.shortcuts;
      if (savedSettings.lastLayout && savedSettings.lastLayout.schemaVersion) {
        sharedState.workspace = {
          ...savedSettings.lastLayout,
          detachedWindows: [] // Never restore dead OS window handles on cold start
        };
      }
    }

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

  app.on('before-quit', (e) => {
    if (isShuttingDown) return;
    e.preventDefault();
    isShuttingDown = true;
    windows.disposeDisplayWatchers();
    clearSessionLock(sharedState.projectDir);
    windows.closeAllDetached();
    aiWorker.stop();
    void engine
      .stop()
      .catch(() => undefined)
      .finally(() => {
        app.exit(0);
      });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
