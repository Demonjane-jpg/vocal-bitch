import { describe, expect, it } from 'vitest';
import {
  createDefaultMasteringParams,
  MASTERING_PRESETS
} from '../src/shared/projectTypes';
import { ProjectStore } from '../src/renderer/stores/projectStore';
import { WIDGET_REGISTRY } from '../src/renderer/workspace/widgetRegistry';
import { buildAllInOneLayout } from '../src/renderer/workspace/defaultPresets';
import { collectWidgets } from '../src/renderer/workspace/layoutModel';

describe('Stage 4 Studio Features', () => {
  it('provides mastering presets and keeps unmastered default limiter zero-latency', () => {
    const def = createDefaultMasteringParams();
    expect(def.limiter.enabled).toBe(false);
    expect(def.eq.enabled).toBe(false);
    expect(def.multiband.enabled).toBe(false);
    expect(MASTERING_PRESETS.length).toBeGreaterThanOrEqual(5);
    expect(MASTERING_PRESETS.some((p) => p.id === 'streaming_balanced')).toBe(true);
  });

  it('supports mastering preset updates, reference A/B toggle, aux sends, and automation with undo/redo', () => {
    const store = new ProjectStore();
    expect(store.getSnapshot().project.mastering.limiter.enabled).toBe(false);

    store.applyMasteringPreset('punchy_modern');
    expect(store.getSnapshot().project.mastering.limiter.enabled).toBe(true);
    expect(store.getSnapshot().project.mastering.limiter.driveDb).toBe(4.0);

    expect(store.undo()).toBe(true);
    expect(store.getSnapshot().project.mastering.limiter.enabled).toBe(false);

    expect(store.redo()).toBe(true);
    expect(store.getSnapshot().project.mastering.limiter.driveDb).toBe(4.0);

    // Reference A/B audition toggle
    store.toggleReferenceAudition();
    expect(store.getSnapshot().project.referenceAuditionActive).toBe(true);
    store.toggleReferenceAudition(false);
    expect(store.getSnapshot().project.referenceAuditionActive).toBe(false);

    // Track aux sends & automation lane
    store.setTrackSends(1, { sendReverb: 0.35, sendDelay: 0.2 }, true);
    store.setTrackAutomation(1, {
      param: 'volumeDb',
      points: [
        { samplePos: 0, value: -18 },
        { samplePos: 48000, value: 0 }
      ]
    });
    const t1 = store.getSnapshot().project.tracks.find((t) => t.id === 1)!;
    expect(t1.sendReverb).toBeCloseTo(0.35, 3);
    expect(t1.sendDelay).toBeCloseTo(0.2, 3);
    expect(t1.automation).toHaveLength(1);

    expect(store.undo()).toBe(true);
    expect(store.getSnapshot().project.tracks.find((t) => t.id === 1)!.automation).toHaveLength(0);
  });

  it('registers all 24 Stage 1-4 widgets including mastering, analyzer, stems & remix', () => {
    const keys = Object.keys(WIDGET_REGISTRY);
    expect(keys.length).toBeGreaterThanOrEqual(24);
    expect(keys).toEqual(
      expect.arrayContaining(['mastering', 'song_analyzer', 'stem_separator', 'ai_remix_studio'])
    );

    const layout = buildAllInOneLayout();
    const widgets = collectWidgets(layout.mainRoot);
    expect(widgets.some((w) => w.widgetType === 'mastering')).toBe(true);
  });
});
