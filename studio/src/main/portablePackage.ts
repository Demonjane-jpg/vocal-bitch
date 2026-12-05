import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { normalizeProjectData, type AudioAsset, type ProjectData } from '../shared/projectTypes';

export interface PackageManifest {
  schemaVersion: number;
  exportedAt: string;
  projectName: string;
  projectJsonSha256?: string;
  files: Record<string, string>; // relativePath (POSIX) -> sha256
}

export interface ProjectIntegrityReport {
  ok: boolean;
  missingAssets: string[];
  corruptedAssets: string[];
  verifiedCount: number;
}

const HASH_CHUNK_BYTES = 1024 * 1024; // 1 MiB streaming buffer

export function computeFileSha256(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export function toPosixRel(relPath: string): string {
  return relPath.replace(/\\/g, '/');
}

export function sanitizeSegment(raw: string, fallback = 'item'): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '');
  return cleaned.length > 0 ? cleaned : fallback;
}

/**
 * Resolves `relPath` strictly inside `rootDir`, rejecting absolute paths,
 * drive letters, null bytes, and `..` path traversal escapes.
 */
export function safeResolveInside(rootDir: string, relPath: string): string | null {
  if (!relPath || relPath.includes('\0')) return null;
  const posix = toPosixRel(relPath).trim();
  if (!posix || posix.startsWith('/') || /^[a-zA-Z]:/.test(posix)) return null;
  const rootResolved = path.resolve(rootDir);
  const candidate = path.resolve(rootResolved, posix);
  const rel = path.relative(rootResolved, candidate);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return candidate;
}

function isSymlink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function resolveFolderForAsset(asset: AudioAsset): string {
  if (asset.isOriginalRecording) return 'originals';
  const rel = toPosixRel(asset.relativePath || '').toLowerCase();
  if (rel.startsWith('audio/stems/')) return 'stems';
  if (rel.startsWith('audio/renders/')) return 'renders';
  if (rel.startsWith('audio/midi/')) return 'midi';
  return 'imports';
}

function pathsOverlap(a: string, b: string): boolean {
  const ra = path.resolve(a).toLowerCase();
  const rb = path.resolve(b).toLowerCase();
  return ra === rb || ra.startsWith(rb + path.sep) || rb.startsWith(ra + path.sep);
}

export function exportPortablePackage(
  project: ProjectData,
  projectDir: string | null,
  destDir: string
): { packageDir: string; assetCount: number; manifestPath: string; missingAssets: string[] } {
  if (projectDir && pathsOverlap(projectDir, destDir)) {
    throw new Error('Export destination cannot be the same as or inside the active project folder.');
  }

  fs.mkdirSync(destDir, { recursive: true });
  fs.mkdirSync(path.join(destDir, 'audio', 'imports'), { recursive: true });
  fs.mkdirSync(path.join(destDir, 'audio', 'originals'), { recursive: true });
  fs.mkdirSync(path.join(destDir, 'audio', 'renders'), { recursive: true });
  fs.mkdirSync(path.join(destDir, 'audio', 'stems'), { recursive: true });
  fs.mkdirSync(path.join(destDir, 'cache', 'peaks'), { recursive: true });
  fs.mkdirSync(path.join(destDir, 'backups'), { recursive: true });

  const bundledAssets: Record<string, AudioAsset> = {};
  const fileHashes: Record<string, string> = {};
  const missingAssets: string[] = [];

  for (const [sourceId, asset] of Object.entries(project.assets || {})) {
    let candidateAbs: string | null = null;
    if (projectDir && asset.relativePath) {
      const safe = safeResolveInside(projectDir, asset.relativePath);
      if (safe && fs.existsSync(safe) && !isSymlink(safe)) {
        candidateAbs = safe;
      }
    }
    if (!candidateAbs && asset.absolutePath && fs.existsSync(asset.absolutePath) && !isSymlink(asset.absolutePath)) {
      candidateAbs = asset.absolutePath;
    }

    if (!candidateAbs) {
      missingAssets.push(asset.relativePath || asset.name || sourceId);
      bundledAssets[sourceId] = { ...asset, absolutePath: '' };
      continue;
    }

    const folder = resolveFolderForAsset(asset);
    const safeId = sanitizeSegment(sourceId, 'src');
    const safeBase = sanitizeSegment(path.basename(candidateAbs), 'audio.wav');
    const rel = toPosixRel(path.posix.join('audio', folder, `${safeId}_${safeBase}`));
    const targetAbs = safeResolveInside(destDir, rel);
    if (!targetAbs) {
      throw new Error(`Unsafe asset path rejected during package export: ${rel}`);
    }
    fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
    fs.copyFileSync(candidateAbs, targetAbs);

    fileHashes[rel] = computeFileSha256(targetAbs);
    bundledAssets[sourceId] = {
      ...asset,
      relativePath: rel,
      absolutePath: '' // Strip machine-local path for true portability
    };
  }

  const portableProject: ProjectData = {
    ...project,
    assets: bundledAssets,
    modifiedAt: new Date().toISOString()
  };

  const projectJsonPath = path.join(destDir, 'project.json');
  fs.writeFileSync(projectJsonPath, JSON.stringify(portableProject, null, 2), 'utf8');
  const projectJsonSha256 = computeFileSha256(projectJsonPath);

  const manifest: PackageManifest = {
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    projectName: project.name,
    projectJsonSha256,
    files: fileHashes
  };
  const manifestPath = path.join(destDir, 'package_manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  return {
    packageDir: destDir,
    assetCount: Object.keys(fileHashes).length,
    manifestPath,
    missingAssets
  };
}

export function validateProjectIntegrity(projectDir: string): ProjectIntegrityReport {
  const manifestJsonPath = path.join(projectDir, 'project.json');
  if (!fs.existsSync(manifestJsonPath) || isSymlink(manifestJsonPath)) {
    return { ok: false, missingAssets: ['project.json'], corruptedAssets: [], verifiedCount: 0 };
  }

  const missingAssets: string[] = [];
  const corruptedAssets: string[] = [];

  const pkgManifestPath = path.join(projectDir, 'package_manifest.json');
  let pkgManifest: PackageManifest | null = null;
  if (fs.existsSync(pkgManifestPath)) {
    if (isSymlink(pkgManifestPath)) {
      return { ok: false, missingAssets: [], corruptedAssets: ['package_manifest.json'], verifiedCount: 0 };
    }
    try {
      pkgManifest = JSON.parse(fs.readFileSync(pkgManifestPath, 'utf8')) as PackageManifest;
    } catch {
      return { ok: false, missingAssets: [], corruptedAssets: ['package_manifest.json'], verifiedCount: 0 };
    }
  }

  if (pkgManifest?.projectJsonSha256) {
    const actualProjHash = computeFileSha256(manifestJsonPath);
    if (actualProjHash.toLowerCase() !== pkgManifest.projectJsonSha256.toLowerCase()) {
      corruptedAssets.push('project.json');
    }
  }

  let project: ProjectData;
  try {
    project = normalizeProjectData(
      JSON.parse(fs.readFileSync(manifestJsonPath, 'utf8')) as ProjectData
    );
  } catch {
    if (!corruptedAssets.includes('project.json')) corruptedAssets.push('project.json');
    return { ok: false, missingAssets, corruptedAssets, verifiedCount: 0 };
  }

  let verifiedCount = 0;
  const checkedRelKeys = new Set<string>();

  for (const asset of Object.values(project.assets || {})) {
    let resolved: string | null = null;
    const relKey = asset.relativePath ? toPosixRel(asset.relativePath) : '';

    if (relKey) {
      resolved = safeResolveInside(projectDir, relKey);
      if (!resolved) {
        corruptedAssets.push(relKey);
        continue;
      }
      checkedRelKeys.add(relKey);
    } else if (asset.absolutePath) {
      resolved = asset.absolutePath;
    }

    if (!resolved || !fs.existsSync(resolved) || isSymlink(resolved)) {
      missingAssets.push(relKey || asset.name || asset.sourceId);
      continue;
    }

    if (pkgManifest?.files && relKey) {
      const expectedHash = pkgManifest.files[relKey];
      if (expectedHash) {
        const actualHash = computeFileSha256(resolved);
        if (actualHash.toLowerCase() !== expectedHash.toLowerCase()) {
          corruptedAssets.push(relKey);
          continue;
        }
      }
    }

    verifiedCount += 1;
  }

  // Also verify any manifest file entry not directly referenced (catches path-traversal or removed bundle files)
  if (pkgManifest?.files && typeof pkgManifest.files === 'object') {
    for (const [relKey, expectedHash] of Object.entries(pkgManifest.files)) {
      const posix = toPosixRel(relKey);
      if (checkedRelKeys.has(posix)) continue;
      const resolved = safeResolveInside(projectDir, posix);
      if (!resolved || isSymlink(resolved)) {
        corruptedAssets.push(posix);
        continue;
      }
      if (!fs.existsSync(resolved)) {
        missingAssets.push(posix);
        continue;
      }
      if (typeof expectedHash === 'string' && expectedHash.length > 0) {
        const actualHash = computeFileSha256(resolved);
        if (actualHash.toLowerCase() !== expectedHash.toLowerCase()) {
          corruptedAssets.push(posix);
        }
      }
    }
  }

  return {
    ok: missingAssets.length === 0 && corruptedAssets.length === 0,
    missingAssets,
    corruptedAssets,
    verifiedCount
  };
}

export function importPortablePackage(
  pkgDir: string,
  targetDir: string
): { project: ProjectData; integrity: ProjectIntegrityReport } {
  if (pathsOverlap(pkgDir, targetDir)) {
    throw new Error('Import destination cannot be the same as or inside the source package folder.');
  }

  const integrity = validateProjectIntegrity(pkgDir);
  if (!integrity.ok) {
    throw new Error(
      `Portable package integrity failed (missing: ${integrity.missingAssets.length}, corrupted: ${integrity.corruptedAssets.length}).`
    );
  }

  fs.mkdirSync(targetDir, { recursive: true });
  fs.mkdirSync(path.join(targetDir, 'audio', 'originals'), { recursive: true });
  fs.mkdirSync(path.join(targetDir, 'audio', 'imports'), { recursive: true });
  fs.mkdirSync(path.join(targetDir, 'audio', 'renders'), { recursive: true });
  fs.mkdirSync(path.join(targetDir, 'audio', 'stems'), { recursive: true });
  fs.mkdirSync(path.join(targetDir, 'cache', 'peaks'), { recursive: true });
  fs.mkdirSync(path.join(targetDir, 'backups'), { recursive: true });

  const pkgManifestPath = path.join(pkgDir, 'package_manifest.json');
  const pkgManifest = fs.existsSync(pkgManifestPath)
    ? (JSON.parse(fs.readFileSync(pkgManifestPath, 'utf8')) as PackageManifest)
    : null;

  const raw = JSON.parse(fs.readFileSync(path.join(pkgDir, 'project.json'), 'utf8')) as ProjectData;
  const project = normalizeProjectData(raw);

  // Copy ONLY validated asset files (never copy symlinks or .session.lock!)
  const relFilesToCopy = new Set<string>();
  if (pkgManifest?.files) {
    for (const rel of Object.keys(pkgManifest.files)) relFilesToCopy.add(toPosixRel(rel));
  }
  for (const asset of Object.values(project.assets || {})) {
    if (asset.relativePath) relFilesToCopy.add(toPosixRel(asset.relativePath));
  }

  for (const rel of relFilesToCopy) {
    const srcAbs = safeResolveInside(pkgDir, rel);
    const dstAbs = safeResolveInside(targetDir, rel);
    if (!srcAbs || !dstAbs || isSymlink(srcAbs) || !fs.existsSync(srcAbs)) {
      throw new Error(`Unsafe or missing file in portable package: ${rel}`);
    }
    fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
    fs.copyFileSync(srcAbs, dstAbs);
  }

  for (const asset of Object.values(project.assets || {})) {
    if (asset.relativePath) {
      const posixRel = toPosixRel(asset.relativePath);
      const resolved = safeResolveInside(targetDir, posixRel);
      if (resolved && fs.existsSync(resolved)) {
        asset.relativePath = posixRel;
        asset.absolutePath = resolved;
      }
    }
  }

  const targetProjJson = path.join(targetDir, 'project.json');
  fs.writeFileSync(targetProjJson, JSON.stringify(project, null, 2), 'utf8');

  if (pkgManifest) {
    const updatedManifest: PackageManifest = {
      ...pkgManifest,
      projectJsonSha256: computeFileSha256(targetProjJson)
    };
    fs.writeFileSync(
      path.join(targetDir, 'package_manifest.json'),
      JSON.stringify(updatedManifest, null, 2),
      'utf8'
    );
  }

  return { project, integrity };
}
