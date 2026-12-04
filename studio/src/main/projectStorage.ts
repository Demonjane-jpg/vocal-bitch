import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import type { ProjectData } from '../shared/projectTypes';
export {
  exportPortablePackage,
  importPortablePackage,
  validateProjectIntegrity,
  type PackageManifest,
  type ProjectIntegrityReport
} from './portablePackage';

export function ensureProjectDirs(projectDir: string): void {
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'audio', 'originals'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'audio', 'imports'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'cache', 'peaks'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'backups'), { recursive: true });
}

export function getDefaultScratchDir(): string {
  const dir = path.join(app.getPath('userData'), 'scratch_session');
  ensureProjectDirs(dir);
  return dir;
}

export function writeJsonAtomic(filePath: string, data: unknown): void {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function saveProjectBundle(project: ProjectData, projectDir: string, createBackup = true): string {
  ensureProjectDirs(projectDir);
  const savedAt = new Date().toISOString();
  const updated: ProjectData = {
    ...project,
    modifiedAt: savedAt
  };

  const manifestPath = path.join(projectDir, 'project.json');
  if (createBackup && fs.existsSync(manifestPath)) {
    const stamp = savedAt.replace(/[:.]/g, '-');
    const backupPath = path.join(projectDir, 'backups', `project_${stamp}.json`);
    fs.copyFileSync(manifestPath, backupPath);

    // Keep last 10 backups
    const backupsDir = path.join(projectDir, 'backups');
    const files = fs
      .readdirSync(backupsDir)
      .filter((f) => f.startsWith('project_') && f.endsWith('.json'))
      .sort();
    while (files.length > 10) {
      const oldest = files.shift()!;
      fs.unlinkSync(path.join(backupsDir, oldest));
    }
  }

  writeJsonAtomic(manifestPath, updated);
  fs.writeFileSync(path.join(projectDir, '.session.lock'), JSON.stringify({ pid: process.pid, savedAt }), 'utf8');
  return savedAt;
}

export function loadProjectBundle(projectDir: string): { project: ProjectData; recoveredCrash: boolean } {
  const manifestPath = path.join(projectDir, 'project.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`No project.json found in ${projectDir}`);
  }

  const lockPath = path.join(projectDir, '.session.lock');
  const recoveredCrash = fs.existsSync(lockPath);

  const raw = fs.readFileSync(manifestPath, 'utf8');
  const parsed = JSON.parse(raw) as ProjectData;

  // Re-resolve relative asset paths against projectDir for portability
  for (const asset of Object.values(parsed.assets || {})) {
    if (asset.relativePath) {
      const resolved = path.join(projectDir, asset.relativePath);
      if (fs.existsSync(resolved)) {
        asset.absolutePath = resolved;
      }
    }
  }

  fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, openedAt: new Date().toISOString() }), 'utf8');
  return { project: parsed, recoveredCrash };
}

export function clearSessionLock(projectDir: string | null): void {
  if (!projectDir) return;
  const lockPath = path.join(projectDir, '.session.lock');
  if (fs.existsSync(lockPath)) {
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // ignore
    }
  }
}

export function copyImportedAudioToProject(
  sourceWavPath: string,
  projectDir: string | null
): { destPath: string; relativePath: string; fileName: string } {
  const baseDir = projectDir ?? getDefaultScratchDir();
  ensureProjectDirs(baseDir);

  const ext = path.extname(sourceWavPath) || '.wav';
  const stem = path.basename(sourceWavPath, ext).replace(/[^a-zA-Z0-9_-]/g, '_');
  const uniqueName = `${stem}_${Date.now().toString(36)}${ext}`;
  const relativePath = path.join('audio', 'imports', uniqueName);
  const destPath = path.join(baseDir, relativePath);

  fs.copyFileSync(sourceWavPath, destPath);
  return { destPath, relativePath, fileName: path.basename(sourceWavPath) };
}

export function buildRecordingTargetPath(
  projectDir: string | null,
  trackName: string
): { filePath: string; relativePath: string; sourceId: string } {
  const baseDir = projectDir ?? getDefaultScratchDir();
  ensureProjectDirs(baseDir);

  const safeTrack = trackName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'vocal';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `${safeTrack}_${stamp}.wav`;
  const relativePath = path.join('audio', 'originals', fileName);
  const filePath = path.join(baseDir, relativePath);
  const sourceId = `rec_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  return { filePath, relativePath, sourceId };
}
