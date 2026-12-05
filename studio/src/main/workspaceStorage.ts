import { app } from 'electron';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { WorkspacePresetFile } from '../shared/workspaceTypes';
import { writeJsonAtomic } from './projectStorage';

function getPresetsDir(): string {
  const dir = path.join(app.getPath('userData'), 'workspaces');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function presetFileName(id: string): string {
  const safe = id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'preset';
  if (safe === id) return `${safe}.vbworkspace.json`;
  const hash = crypto.createHash('sha1').update(id).digest('hex').slice(0, 8);
  return `${safe}_${hash}.vbworkspace.json`;
}

export function listSavedWorkspacePresets(): WorkspacePresetFile[] {
  const dir = getPresetsDir();
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.vbworkspace.json'));
  const presets: WorkspacePresetFile[] = [];
  for (const f of files) {
    try {
      const raw = fs.readFileSync(path.join(dir, f), 'utf8');
      const parsed = JSON.parse(raw) as WorkspacePresetFile;
      if (parsed && parsed.schemaVersion && parsed.id && (parsed.layout || parsed.themeId || parsed.background)) {
        presets.push(parsed);
      }
    } catch {
      // Skip malformed preset rather than crashing
    }
  }
  return presets.sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || ''));
}

export function saveWorkspacePresetFile(preset: WorkspacePresetFile): void {
  const dir = getPresetsDir();
  const target = path.join(dir, presetFileName(preset.id));
  writeJsonAtomic(target, preset);
}

export function deleteWorkspacePresetFile(presetId: string): void {
  const dir = getPresetsDir();
  const primary = path.join(dir, presetFileName(presetId));
  if (fs.existsSync(primary)) {
    fs.unlinkSync(primary);
    return;
  }
  // Legacy fallback without hash suffix
  const legacy = path.join(dir, `${presetId.replace(/[^a-zA-Z0-9_-]/g, '_')}.vbworkspace.json`);
  if (fs.existsSync(legacy)) {
    fs.unlinkSync(legacy);
  }
}
