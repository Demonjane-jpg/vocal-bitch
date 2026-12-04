import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import type { WorkspacePresetFile } from '../shared/workspaceTypes';
import { writeJsonAtomic } from './projectStorage';

function getPresetsDir(): string {
  const dir = path.join(app.getPath('userData'), 'workspaces');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function listSavedWorkspacePresets(): WorkspacePresetFile[] {
  const dir = getPresetsDir();
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.vbworkspace.json'));
  const presets: WorkspacePresetFile[] = [];
  for (const f of files) {
    try {
      const raw = fs.readFileSync(path.join(dir, f), 'utf8');
      const parsed = JSON.parse(raw) as WorkspacePresetFile;
      if (parsed && parsed.schemaVersion && parsed.id && parsed.layout) {
        presets.push(parsed);
      }
    } catch {
      // Skip malformed preset rather than crashing
    }
  }
  return presets;
}

export function saveWorkspacePresetFile(preset: WorkspacePresetFile): void {
  const dir = getPresetsDir();
  const safeId = preset.id.replace(/[^a-zA-Z0-9_-]/g, '_');
  const target = path.join(dir, `${safeId}.vbworkspace.json`);
  writeJsonAtomic(target, preset);
}

export function deleteWorkspacePresetFile(presetId: string): void {
  const dir = getPresetsDir();
  const safeId = presetId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const target = path.join(dir, `${safeId}.vbworkspace.json`);
  if (fs.existsSync(target)) {
    fs.unlinkSync(target);
  }
}
