import { describe, expect, it } from 'vitest';
import { VOCAL_PRESETS } from '../src/shared/vocalPresets';
import { BUILTIN_THEMES } from '../src/renderer/theme/themes';
import { ProjectStore } from '../src/renderer/stores/projectStore';
import { WorkspaceStore } from '../src/renderer/stores/workspaceStore';
import { collectWidgets } from '../src/renderer/workspace/layoutModel';
import { findRhymeSuggestions, formatLyricsAsLrc } from '../src/renderer/widgets/LyricsWidget';

describe('Stage 2 Vocal Production & Workspace Features', () => {
  it('provides 18 curated vocal presets and all 11 built-in themes', () => {
    expect(VOCAL_PRESETS.length).toBe(18);
    expect(BUILTIN_THEMES.length).toBe(11);
    const ids = new Set(BUILTIN_THEMES.map((t) => t.id));
    expect(ids.has('obsidian_chrome')).toBe(true);
    expect(ids.has('cosmic_glass')).toBe(true);
    expect(ids.has('rose_quartz')).toBe(true);
    expect(ids.has('emerald_noir')).toBe(true);
    expect(ids.has('gothic_romance')).toBe(true);
    expect(ids.has('retro_y2k')).toBe(true);
  });

  it('supports non-destructive vocal comping preserving original takes and undo checkpointing', () => {
    const store = new ProjectStore();
    store.addTake(1, {
      id: 'take_a',
      name: 'Take A',
      sourceId: 'src_a',
      recordedAt: new Date().toISOString(),
      startSample: 0,
      durationSamples: 96000,
      favorite: true,
      rejected: false,
      notes: 'Strong chorus'
    });
    store.addTake(1, {
      id: 'take_b',
      name: 'Take B',
      sourceId: 'src_b',
      recordedAt: new Date().toISOString(),
      startSample: 0,
      durationSamples: 96000,
      favorite: false,
      rejected: false,
      notes: 'Clean verse'
    });

    store.applyCompToTrack(1, [
      { id: 's1', takeId: 'take_b', startSample: 0, endSample: 48000, crossfadeMs: 20 },
      { id: 's2', takeId: 'take_a', startSample: 48000, endSample: 96000, crossfadeMs: 20 }
    ]);

    const t1 = store.getSnapshot().project.tracks[0];
    expect(t1.clips.length).toBe(2);
    expect(t1.clips[0].sourceId).toBe('src_b');
    expect(t1.clips[1].sourceId).toBe('src_a');
    expect(t1.clips[1].fadeInSamples).toBeGreaterThan(0);
    // Original takes remain untouched
    expect(t1.takes.length).toBe(2);

    // Explicit undo checkpointing works cleanly
    store.pushUndoCheckpoint();
    store.updateClip(1, t1.clips[0].id, { timelineStartSamples: 24000 }, false);
    expect(store.getSnapshot().project.tracks[0].clips[0].timelineStartSamples).toBe(24000);
    store.undo();
    expect(store.getSnapshot().project.tracks[0].clips[0].timelineStartSamples).toBe(0);
  });

  it('supports partial workspace restore modes (theme_only and add_missing_widgets)', () => {
    const ws = new WorkspaceStore();
    ws.closeWidget('w_lyrics');
    expect(collectWidgets(ws.getSnapshot().layout.mainRoot).some((w) => w.widgetType === 'lyrics')).toBe(false);

    // Apply theme_only preset -> does not alter open widgets
    ws.loadPresetFile(
      {
        schemaVersion: 1,
        id: 't1',
        name: 'Oceanic',
        savedAt: new Date().toISOString(),
        themeId: 'oceanic_gothic'
      },
      'theme_only'
    );
    expect(ws.getSnapshot().themeId).toBe('oceanic_gothic');
    expect(collectWidgets(ws.getSnapshot().layout.mainRoot).some((w) => w.widgetType === 'lyrics')).toBe(false);

    // Apply add_missing_widgets -> adds lyrics back without resetting theme
    const full = new WorkspaceStore().getSnapshot().layout;
    ws.loadPresetFile(
      {
        schemaVersion: 1,
        id: 'm1',
        name: 'Default',
        savedAt: new Date().toISOString(),
        layout: full
      },
      'add_missing_widgets'
    );
    expect(ws.getSnapshot().themeId).toBe('oceanic_gothic');
    expect(collectWidgets(ws.getSnapshot().layout.mainRoot).some((w) => w.widgetType === 'lyrics')).toBe(true);
  });

  it('generates offline rhyme suggestions and valid LRC lyric export', () => {
    const rhymes = findRhymeSuggestions('night');
    expect(rhymes).toContain('light');
    expect(rhymes).toContain('bright');

    const lrc = formatLyricsAsLrc(
      [
        {
          id: 's1',
          type: 'chorus',
          title: 'Chorus',
          lines: [{ id: 'l1', text: 'Sing it louder tonight', timestampSec: 12.5 }]
        }
      ],
      'Test Song'
    );
    expect(lrc).toContain('[ti:Test Song]');
    expect(lrc).toContain('[00:12.50]Sing it louder tonight');
  });
});
