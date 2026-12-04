import { describe, expect, it } from 'vitest';
import {
  BUILTIN_THEMES,
  getThemeById,
  IRIDESCENT_GLASS_THEME,
  OCEANIC_GOTHIC_THEME,
  resolveWidgetThemeStyle
} from '../src/renderer/theme/themes';

describe('Theme Engine & Token Inheritance', () => {
  it('provides all 5 built-in Stage 1 themes with required palettes', () => {
    expect(BUILTIN_THEMES.length).toBe(5);
    expect(getThemeById('iridescent_glass').textPrimary).toBe('#30234E');
    expect(OCEANIC_GOTHIC_THEME.appBgGradient).toContain('#0D110F');
    expect(OCEANIC_GOTHIC_THEME.appBgGradient).toContain('#204A7A');
    expect(OCEANIC_GOTHIC_THEME.accentPrimary).toBe('#3569A3');
  });

  it('supports per-widget token overrides while falling back cleanly', () => {
    const vars = resolveWidgetThemeStyle(IRIDESCENT_GLASS_THEME, {
      accentColor: '#3569A3',
      borderRadius: 10
    });
    expect(vars['--vb-accent-primary']).toBe('#3569A3');
    expect(vars['--vb-radius']).toBe('10px');
    expect(vars['--vb-surface-bg']).toBeUndefined();
  });
});
