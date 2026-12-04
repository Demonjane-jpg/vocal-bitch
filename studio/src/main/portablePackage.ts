import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { normalizeProjectData, type AudioAsset, type ProjectData } from '../shared/projectTypes';

export interface PackageManifest {
  schemaVersion: number;
  exportedAt: string;
  projectName: string;
  files: Record<string, string>; // relativePath (POSIX) -> sha256
}

export interface ProjectIntegrityReport {
  ok: boolean;
  missingAssets: string[];
  corruptedAssets: string[];
  verifiedCount: number;
}

export function computeFileSha256(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const buf = fs.readFileSync(filePath);
  hash.update(buf);
  return hash.digest('hex');
}

function toPosixRel(relPath: string): string {
  return relPath.replace(/\\/g, '/');
}

export function exportPortablePackage(
  project: ProjectData,
  projectDir: string | null,
  destDir: string
): { packageDir: string; assetCount: number; manifestPath: string } {
  fs.mkdirSync(destDir, { recursive: true });
  fs.mkdirSync(path.join(destDir, 'audio', 'imports'), { recursive: true });
  fs.mkdirSync(path.join(destDir, 'audio', 'originals'), { recursive: true });
  fs.mkdirSync(path.join(destDir, 'backups'), { recursive: true });

  const bundledAssets: Record<string, AudioAsset> = {};
  const fileHashes: Record<string, string> = {};

  for (const [sourceId, asset] of Object.entries(project.assets || {})) {
    const candidateAbs =
      asset.absolutePath && fs.existsSync(asset.absolutePath)
        ? asset.absolutePath
        : projectDir && asset.relativePath
        ? path.join(projectDir, asset.relativePath)
        : null;

    if (!candidateAbs || !fs.existsSync(candidateAbs)) {
      bundledAssets[sourceId] = { ...asset };
      continue;
    }

    const folder = asset.isOriginalRecording ? 'originals' : 'imports';
    const baseName = path.basename(candidateAbs);
    const rel = toPosixRel(path.join('audio', folder, `${sourceId}_${baseName}`));
    const targetAbs = path.join(destDir, rel);
    fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
    fs.copyFileSync(candidateAbs, targetAbs);

    fileHashes[rel] = computeFileSha256(targetAbs);
    bundledAssets[sourceId] = {
      ...asset,
      relativePath: rel,
      absolutePath: targetAbs
    };
  }

  const portableProject: ProjectData = {
    ...project,
    assets: bundledAssets,
    modifiedAt: new Date().toISOString()
  };

  fs.writeFileSync(path.join(destDir, 'project.json'), JSON.stringify(portableProject, null, 2), 'utf8');

  const manifest: PackageManifest = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    projectName: project.name,
    files: fileHashes
  };
  const manifestPath = path.join(destDir, 'package_manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  return {
    packageDir: destDir,
    assetCount: Object.keys(fileHashes).length,
    manifestPath
  };
}

export function validateProjectIntegrity(projectDir: string): ProjectIntegrityReport {
  const manifestJsonPath = path.join(projectDir, 'project.json');
  if (!fs.existsSync(manifestJsonPath)) {
    return { ok: false, missingAssets: ['project.json'], corruptedAssets: [], verifiedCount: 0 };
  }

  const project = normalizeProjectData(
    JSON.parse(fs.readFileSync(manifestJsonPath, 'utf8')) as ProjectData
  );
  const pkgManifestPath = path.join(projectDir, 'package_manifest.json');
  const pkgManifest = fs.existsSync(pkgManifestPath)
    ? (JSON.parse(fs.readFileSync(pkgManifestPath, 'utf8')) as PackageManifest)
    : null;

  const missingAssets: string[] = [];
  const corruptedAssets: string[] = [];
  let verifiedCount = 0;

  for (const asset of Object.values(project.assets || {})) {
    const resolved = asset.relativePath
      ? path.join(projectDir, asset.relativePath)
      : asset.absolutePath;

    if (!resolved || !fs.existsSync(resolved)) {
      missingAssets.push(asset.relativePath || asset.name || asset.sourceId);
      continue;
    }

    if (pkgManifest?.files) {
      const relKey = toPosixRel(asset.relativePath || '');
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
  const integrity = validateProjectIntegrity(pkgDir);
  if (!integrity.ok) {
    throw new Error(
      `Portable package integrity failed (missing: ${integrity.missingAssets.length}, corrupted: ${integrity.corruptedAssets.length}).`
    );
  }

  fs.mkdirSync(targetDir, { recursive: true });
  fs.cpSync(pkgDir, targetDir, { recursive: true, force: true });

  const raw = JSON.parse(fs.readFileSync(path.join(targetDir, 'project.json'), 'utf8')) as ProjectData;
  const project = normalizeProjectData(raw);
  for (const asset of Object.values(project.assets || {})) {
    if (asset.relativePath) {
      const resolved = path.join(targetDir, asset.relativePath);
      if (fs.existsSync(resolved)) {
        asset.absolutePath = resolved;
      }
    }
  }
  return { project, integrity };
}
