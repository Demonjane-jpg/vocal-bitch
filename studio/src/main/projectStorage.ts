import { app } from 'electron';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { normalizeProjectData, type AudioAsset, type ProjectData } from '../shared/projectTypes';
import type { DerivedAudioSubfolder, UserSettingsData } from '../shared/ipcTypes';
import { computeFileSha256, safeResolveInside, sanitizeSegment, toPosixRel, type PackageManifest } from './portablePackage';

export {
  exportPortablePackage,
  importPortablePackage,
  validateProjectIntegrity,
  type PackageManifest,
  type ProjectIntegrityReport
} from './portablePackage';

let atomicSeq = 0;

export function ensureProjectDirs(projectDir: string): void {
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'audio', 'originals'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'audio', 'imports'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'audio', 'renders'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'audio', 'stems'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'audio', 'midi'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'cache', 'peaks'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'backups'), { recursive: true });
}

export function getDefaultScratchDir(): string {
  const dir = path.join(app.getPath('userData'), 'scratch_session');
  ensureProjectDirs(dir);
  return dir;
}

function uniqueSuffix(): string {
  atomicSeq += 1;
  return `${Date.now().toString(36)}_${atomicSeq}_${crypto.randomBytes(3).toString('hex')}`;
}

export function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${uniqueSuffix()}.tmp`;
  const payload = JSON.stringify(data, null, 2);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, 'w');
    fs.writeFileSync(fd, payload, 'utf8');
    try {
      fs.fsyncSync(fd);
    } catch {
      // Some virtual filesystems do not support fsync
    }
    fs.closeSync(fd);
    fd = null;

    // Retry briefly on Windows EPERM/EBUSY transient antivirus/indexer locks
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if ((code === 'EPERM' || code === 'EBUSY') && attempt < 4) {
          lastErr = err;
          const waitUntil = Date.now() + 25 * (attempt + 1);
          while (Date.now() < waitUntil) {
            // brief synchronous backoff
          }
          continue;
        }
        throw err;
      }
    }
    if (lastErr) throw lastErr;
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

function writeSessionLock(projectDir: string, extra: Record<string, string>): void {
  writeJsonAtomic(path.join(projectDir, '.session.lock'), {
    pid: process.pid,
    ...extra
  });
}

/**
 * Ensures every audio asset referenced by `project` resides inside `targetDir`
 * (copies recordings/imports/renders out of scratch_session or a previous folder on Save / Save As).
 */
export function copyAssetsIntoProjectDir(
  project: ProjectData,
  targetDir: string,
  prevProjectDir: string | null = null
): ProjectData {
  ensureProjectDirs(targetDir);
  const resolvedTarget = path.resolve(targetDir).toLowerCase();
  const nextAssets: Record<string, AudioAsset> = {};

  for (const [sourceId, asset] of Object.entries(project.assets || {})) {
    let srcAbs: string | null = null;
    if (asset.relativePath) {
      const alreadyInTarget = safeResolveInside(targetDir, asset.relativePath);
      if (alreadyInTarget && fs.existsSync(alreadyInTarget)) {
        nextAssets[sourceId] = {
          ...asset,
          relativePath: toPosixRel(asset.relativePath),
          absolutePath: alreadyInTarget
        };
        continue;
      }
      if (prevProjectDir) {
        const inPrev = safeResolveInside(prevProjectDir, asset.relativePath);
        if (inPrev && fs.existsSync(inPrev)) srcAbs = inPrev;
      }
    }
    if (!srcAbs && asset.absolutePath && fs.existsSync(asset.absolutePath)) {
      srcAbs = asset.absolutePath;
    }

    if (!srcAbs) {
      nextAssets[sourceId] = { ...asset };
      continue;
    }

    const resolvedSrc = path.resolve(srcAbs);
    if (resolvedSrc.toLowerCase().startsWith(resolvedTarget + path.sep)) {
      const rel = toPosixRel(path.relative(targetDir, resolvedSrc));
      nextAssets[sourceId] = { ...asset, relativePath: rel, absolutePath: resolvedSrc };
      continue;
    }

    const existingRel = toPosixRel(asset.relativePath || '');
    let relDest = existingRel;
    if (!relDest || !safeResolveInside(targetDir, relDest)) {
      const folder = asset.isOriginalRecording ? 'originals' : 'imports';
      const safeName = sanitizeSegment(path.basename(resolvedSrc), `${sanitizeSegment(sourceId)}.wav`);
      relDest = path.posix.join('audio', folder, safeName);
    }
    let dstAbs = safeResolveInside(targetDir, relDest);
    if (!dstAbs) {
      const safeName = `${sanitizeSegment(sourceId)}_${sanitizeSegment(path.basename(resolvedSrc), 'audio.wav')}`;
      relDest = path.posix.join('audio', asset.isOriginalRecording ? 'originals' : 'imports', safeName);
      dstAbs = path.join(targetDir, relDest);
    }

    fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
    if (path.resolve(dstAbs).toLowerCase() !== resolvedSrc.toLowerCase()) {
      fs.copyFileSync(resolvedSrc, dstAbs);
    }

    nextAssets[sourceId] = {
      ...asset,
      relativePath: toPosixRel(relDest),
      absolutePath: dstAbs
    };
  }

  return { ...project, assets: nextAssets };
}

export function saveProjectBundle(
  project: ProjectData,
  projectDir: string,
  createBackup = true,
  prevProjectDir: string | null = null
): { savedAt: string; project: ProjectData } {
  ensureProjectDirs(projectDir);
  const relocated = copyAssetsIntoProjectDir(project, projectDir, prevProjectDir);
  const savedAt = new Date().toISOString();
  const updated: ProjectData = {
    ...relocated,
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
      try {
        fs.unlinkSync(path.join(backupsDir, oldest));
      } catch {
        // ignore
      }
    }
  }

  writeJsonAtomic(manifestPath, updated);

  // If this project was originally imported from a .vbpkg, keep package_manifest.json's
  // projectJsonSha256 synchronized so Check Integrity never falsely flags normal user saves.
  const pkgManifestPath = path.join(projectDir, 'package_manifest.json');
  if (fs.existsSync(pkgManifestPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgManifestPath, 'utf8')) as PackageManifest;
      if (pkg && typeof pkg === 'object' && pkg.projectJsonSha256) {
        pkg.projectJsonSha256 = computeFileSha256(manifestPath);
        writeJsonAtomic(pkgManifestPath, pkg);
      }
    } catch {
      // Leave corrupt manifest intact so Check Integrity surfaces it honestly
    }
  }

  writeSessionLock(projectDir, { savedAt });
  return { savedAt, project: updated };
}

function tryReadNewestBackup(projectDir: string): ProjectData | null {
  const backupsDir = path.join(projectDir, 'backups');
  if (!fs.existsSync(backupsDir)) return null;
  const files = fs
    .readdirSync(backupsDir)
    .filter((f) => f.startsWith('project_') && f.endsWith('.json'))
    .sort()
    .reverse();

  for (const f of files) {
    try {
      const raw = fs.readFileSync(path.join(backupsDir, f), 'utf8');
      const parsed = JSON.parse(raw) as Partial<ProjectData>;
      if (parsed && typeof parsed === 'object') {
        return normalizeProjectData(parsed);
      }
    } catch {
      // try older backup
    }
  }
  return null;
}

export function loadProjectBundle(projectDir: string): {
  project: ProjectData;
  recoveredCrash: boolean;
  recoveredFromBackup: boolean;
} {
  const manifestPath = path.join(projectDir, 'project.json');
  const lockPath = path.join(projectDir, '.session.lock');

  let recoveredCrash = false;
  if (fs.existsSync(lockPath)) {
    try {
      const lockObj = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { pid?: number };
      const pid = Number(lockObj?.pid ?? 0);
      recoveredCrash = pid !== process.pid && !isPidAlive(pid);
    } catch {
      recoveredCrash = true;
    }
  }

  let parsed: ProjectData | null = null;
  let recoveredFromBackup = false;

  if (fs.existsSync(manifestPath)) {
    try {
      const raw = fs.readFileSync(manifestPath, 'utf8');
      parsed = normalizeProjectData(JSON.parse(raw) as Partial<ProjectData>);
    } catch {
      parsed = tryReadNewestBackup(projectDir);
      if (parsed) {
        recoveredFromBackup = true;
        recoveredCrash = true;
      } else {
        throw new Error(`Corrupt project.json in ${projectDir} and no valid backup found.`);
      }
    }
  } else {
    parsed = tryReadNewestBackup(projectDir);
    if (parsed) {
      recoveredFromBackup = true;
      recoveredCrash = true;
    } else {
      throw new Error(`No project.json found in ${projectDir}`);
    }
  }

  // Re-resolve relative asset paths safely inside projectDir for portability
  for (const asset of Object.values(parsed.assets || {})) {
    if (asset.relativePath) {
      const posixRel = toPosixRel(asset.relativePath);
      const resolved = safeResolveInside(projectDir, posixRel);
      if (resolved && fs.existsSync(resolved)) {
        asset.relativePath = posixRel;
        asset.absolutePath = resolved;
      }
    }
  }

  ensureProjectDirs(projectDir);
  writeSessionLock(projectDir, { openedAt: new Date().toISOString() });
  return { project: parsed, recoveredCrash, recoveredFromBackup };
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

  const ext = sanitizeSegment(path.extname(sourceWavPath) || '.wav', '.wav');
  const normExt = ext.startsWith('.') ? ext : `.${ext}`;
  const stem = sanitizeSegment(path.basename(sourceWavPath, path.extname(sourceWavPath)), 'import');
  const uniqueName = `${stem}_${uniqueSuffix()}${normExt}`;
  const relativePath = path.posix.join('audio', 'imports', uniqueName);
  const destPath = path.join(baseDir, 'audio', 'imports', uniqueName);

  fs.copyFileSync(sourceWavPath, destPath);
  return { destPath, relativePath, fileName: path.basename(sourceWavPath) };
}

export function buildRecordingTargetPath(
  projectDir: string | null,
  trackName: string
): { filePath: string; relativePath: string; sourceId: string } {
  const baseDir = projectDir ?? getDefaultScratchDir();
  ensureProjectDirs(baseDir);

  const safeTrack = sanitizeSegment(trackName, 'vocal');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const rand = crypto.randomBytes(2).toString('hex');
  const fileName = `${safeTrack}_${stamp}_${rand}.wav`;
  const relativePath = path.posix.join('audio', 'originals', fileName);
  const filePath = path.join(baseDir, 'audio', 'originals', fileName);
  const sourceId = `rec_${uniqueSuffix()}`;
  return { filePath, relativePath, sourceId };
}

/**
 * Generates an immutable-safe destination path for derived audio (renders, stems, MIDI),
 * never touching `audio/originals/`.
 */
export function buildDerivedAudioPath(
  projectDir: string | null,
  subfolder: DerivedAudioSubfolder,
  prefix: string,
  ext = '.wav'
): { filePath: string; relativePath: string; sourceId: string; dirPath: string } {
  const allowedSub: DerivedAudioSubfolder =
    subfolder === 'stems' || subfolder === 'midi' ? subfolder : 'renders';
  const baseDir = projectDir ?? getDefaultScratchDir();
  ensureProjectDirs(baseDir);

  const safePrefix = sanitizeSegment(prefix, 'render');
  const cleanExt = ext.startsWith('.') ? `.${sanitizeSegment(ext.slice(1), 'wav')}` : `.${sanitizeSegment(ext, 'wav')}`;
  const tag = uniqueSuffix();
  const fileName = `${safePrefix}_${tag}${cleanExt}`;
  const dirPath = path.join(baseDir, 'audio', allowedSub);
  fs.mkdirSync(dirPath, { recursive: true });
  const relativePath = path.posix.join('audio', allowedSub, fileName);
  const filePath = path.join(dirPath, fileName);
  const sourceId = `drv_${tag}`;
  return { filePath, relativePath, sourceId, dirPath };
}

function getUserSettingsPath(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

export function loadUserSettingsFile(): UserSettingsData | null {
  const p = getUserSettingsPath();
  if (!fs.existsSync(p)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as UserSettingsData;
    if (parsed && typeof parsed === 'object' && parsed.schemaVersion >= 1) {
      return parsed;
    }
  } catch {
    // Ignore corrupt settings file and fall back to defaults
  }
  return null;
}

export function saveUserSettingsFile(settings: UserSettingsData): void {
  writeJsonAtomic(getUserSettingsPath(), {
    ...settings,
    schemaVersion: 1
  });
}
