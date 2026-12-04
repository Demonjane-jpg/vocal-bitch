import { describe, expect, it } from 'vitest';
import { BUILTIN_THEMES, computeContrastRatio, getThemeById } from '../src/renderer/theme/themes';
import {
  DEFAULT_SHORTCUTS,
  findShortcutConflicts,
  WorkspaceStore
} from '../src/renderer/stores/workspaceStore';
import { midiToNoteName } from '../src/renderer/widgets/PitchEditorWidget';
import { WIDGET_REGISTRY } from '../src/renderer/workspace/widgetRegistry';
import { buildAllInOneLayout } from '../src/renderer/workspace/defaultPresets';
import { collectWidgets } from '../src/renderer/workspace/layoutModel';

describe('Stage 3 Studio Features', () => {
  it('computes WCAG contrast ratios accurately', () => {
    const bw = computeContrastRatio('#FFFFFF', '#000000');
    expect(bw).toBeCloseTo(21, 1);

    const same = computeContrastRatio('#30234E', '#30234E');
    expect(same).toBeCloseTo(1, 2);

    const low = computeContrastRatio('#888888', '#999999');
    expect(low).not.toBeNull();
    expect(low!).toBeLessThan(4.5);

    expect(computeContrastRatio('not-a-hex', '#FFFFFF')).toBeNull();
  });

  it('saves, switches to, and deletes custom themes', () => {
    const store = new WorkspaceStore();
    const custom = {
      ...BUILTIN_THEMES[0],
      id: 'custom_velvet_rose',
      name: 'Velvet Rose'
    };

    store.saveCustomTheme(custom);
    let snap = store.getSnapshot();
    expect(snap.themeId).toBe('custom_velvet_rose');
    expect(snap.customThemes).toHaveLength(1);
    expect(getThemeById('custom_velvet_rose', snap.customThemes).name).toBe('Velvet Rose');

    // Update existing custom theme cleanly without duplicating
    store.saveCustomTheme({ ...custom, name: 'Velvet Rose v2' });
    snap = store.getSnapshot();
    expect(snap.customThemes).toHaveLength(1);
    expect(getThemeById('custom_velvet_rose', snap.customThemes).name).toBe('Velvet Rose v2');

    store.deleteCustomTheme('custom_velvet_rose');
    snap = store.getSnapshot();
    expect(snap.customThemes).toHaveLength(0);
    expect(snap.themeId).toBe('iridescent_glass');
  });

  it('detects keyboard shortcut conflicts and supports customization & reset', () => {
    expect(findShortcutConflicts(DEFAULT_SHORTCUTS)).toEqual([]);

    const store = new WorkspaceStore();
    const first = DEFAULT_SHORTCUTS[0];
    const second = DEFAULT_SHORTCUTS[1];

    store.updateShortcut(second.id, first.keys);
    const conflicts = findShortcutConflicts(store.getSnapshot().shortcuts);
    expect(conflicts.length).toBeGreaterThan(0);

    store.resetShortcuts();
    expect(findShortcutConflicts(store.getSnapshot().shortcuts)).toEqual([]);
  });

  it('converts MIDI note numbers to pitch names', () => {
    expect(midiToNoteName(60)).toBe('C4');
    expect(midiToNoteName(69)).toBe('A4');
    expect(midiToNoteName(72)).toBe('C5');
    expect(midiToNoteName(69.2)).toBe('A4');
  });

  it('registers all Stage 3 widgets and includes Pitch Editor in All-in-One preset', () => {
    expect(Object.keys(WIDGET_REGISTRY)).toEqual(
      expect.arrayContaining([
        'pitch_editor',
        'harmony_doubler',
        'voice_profiles',
        'theme_creator',
        'shortcuts_guide'
      ])
    );

    const layout = buildAllInOneLayout();
    const widgets = collectWidgets(layout.mainRoot);
    expect(widgets.some((w) => w.widgetType === 'pitch_editor')).toBe(true);
  });
});
