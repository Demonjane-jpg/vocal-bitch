import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultProject, normalizeProjectData } from '../src/shared/projectTypes';
import { buildAllInOneLayout } from '../src/renderer/workspace/defaultPresets';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    if (fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('Project & Workspace Persistence Schemas', () => {
  it('round-trips ProjectData JSON cleanly with audio assets and tracks', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vb_proj_'));
    tempDirs.push(tmp);

    const proj = createDefaultProject('Midnight Echoes');
    proj.tempoBpm = 136;
    proj.tracks[0].clips.push({
      id: 1,
      name: 'Verse 1',
      sourceId: 'src_v1',
      sourceOffsetSamples: 0,
      timelineStartSamples: 0,
      durationSamples: 96000,
      gainDb: -1.5,
      fadeInSamples: 480,
      fadeOutSamples: 480,
      fadeCurve: 'equal_power',
      muted: false
    });

    const manifestPath = path.join(tmp, 'project.json');
    fs.writeFileSync(manifestPath, JSON.stringify(proj, null, 2), 'utf8');

    const loaded = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(loaded.schemaVersion).toBe(2);
    expect(loaded.name).toBe('Midnight Echoes');
    expect(loaded.tempoBpm).toBe(136);
    expect(loaded.tracks[0].clips[0].fadeCurve).toBe('equal_power');

    // Verify v1 -> v2 backward-compatible project migration
    const migrated = normalizeProjectData({ name: 'Legacy Song', schemaVersion: 1 });
    expect(migrated.schemaVersion).toBe(2);
    expect(migrated.lyrics.sections.length).toBeGreaterThan(0);
    expect(migrated.tracks[0].effects.eq.hpf.freqHz).toBeGreaterThan(0);
  });

  it('round-trips WorkspaceLayoutState preserving nested splits, tabs, and proportions', () => {
    const layout = buildAllInOneLayout();
    const serialized = JSON.stringify(layout);
    const parsed = JSON.parse(serialized);
    expect(parsed.presetId).toBe('all_in_one');
    expect(parsed.mainRoot.kind).toBe('split');
    expect(parsed.mainRoot.sizes).toEqual([0.22, 0.5, 0.28]);
  });
});
