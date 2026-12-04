import type { ThemeTokens } from '../../shared/themeTypes';

export const IRIDESCENT_GLASS_THEME: ThemeTokens = {
  id: 'iridescent_glass',
  name: 'Iridescent Glass',
  description: 'Frosted pearl glass with lavender, orchid pink, periwinkle and aqua highlights.',
  isDark: false,
  appBgGradient:
    'radial-gradient(circle at 12% 15%, #F5F1FF 0%, #E8DFFF 35%, #D2C0F7 68%, #B9D4FA 100%)',
  surfaceBg: 'rgba(245, 241, 255, 0.68)',
  surfaceElevatedBg: 'rgba(255, 255, 255, 0.80)',
  surfaceMutedBg: 'rgba(232, 223, 255, 0.52)',
  titleBarBg: 'rgba(255, 255, 255, 0.50)',
  backdropBlurPx: 18,
  surfaceOpacity: 0.72,
  borderColor: 'rgba(167, 174, 245, 0.55)',
  borderHighlightColor: 'rgba(255, 255, 255, 0.85)',
  shadowColor: 'rgba(63, 44, 114, 0.14)',
  glowColor: 'rgba(241, 140, 203, 0.35)',
  cornerRadiusPx: 18,
  textPrimary: '#30234E',
  textSecondary: '#4E3F76',
  textMuted: '#6D5E94',
  accentPrimary: '#A66BE8',
  accentSecondary: '#F18CCB',
  accentGradient: 'linear-gradient(135deg, #F18CCB 0%, #A66BE8 52%, #77D9E8 100%)',
  recordColor: '#EE4B8C',
  successColor: '#1E9E6A',
  warningColor: '#D9822B',
  dangerColor: '#D93B58',
  timelineBg: 'rgba(255, 255, 255, 0.45)',
  timelineGridColor: 'rgba(128, 108, 184, 0.18)',
  playheadColor: '#EE4B8C',
  meterGreen: '#43C88E',
  meterYellow: '#EAB348',
  meterRed: '#F14C7A'
};

export const MIDNIGHT_IRIDESCENCE_THEME: ThemeTokens = {
  id: 'midnight_iridescence',
  name: 'Midnight Iridescence',
  description: 'Deep nocturnal violet glass with controlled orchid and cyan reflections.',
  isDark: true,
  appBgGradient:
    'radial-gradient(circle at 18% 12%, #24193E 0%, #141024 45%, #0B0D18 100%)',
  surfaceBg: 'rgba(28, 22, 48, 0.74)',
  surfaceElevatedBg: 'rgba(38, 30, 66, 0.86)',
  surfaceMutedBg: 'rgba(20, 16, 36, 0.65)',
  titleBarBg: 'rgba(42, 32, 72, 0.68)',
  backdropBlurPx: 16,
  surfaceOpacity: 0.76,
  borderColor: 'rgba(167, 174, 245, 0.25)',
  borderHighlightColor: 'rgba(241, 140, 203, 0.35)',
  shadowColor: 'rgba(0, 0, 0, 0.48)',
  glowColor: 'rgba(166, 107, 232, 0.35)',
  cornerRadiusPx: 16,
  textPrimary: '#F3EEFF',
  textSecondary: '#C8BBE8',
  textMuted: '#9285B8',
  accentPrimary: '#B884F5',
  accentSecondary: '#77D9E8',
  accentGradient: 'linear-gradient(135deg, #F18CCB 0%, #A66BE8 55%, #77D9E8 100%)',
  recordColor: '#FF538E',
  successColor: '#3ED196',
  warningColor: '#F3A84B',
  dangerColor: '#FF566E',
  timelineBg: 'rgba(13, 11, 24, 0.68)',
  timelineGridColor: 'rgba(167, 174, 245, 0.14)',
  playheadColor: '#F18CCB',
  meterGreen: '#43D497',
  meterYellow: '#F0BD4F',
  meterRed: '#FF5678'
};

export const OCEANIC_GOTHIC_THEME: ThemeTokens = {
  id: 'oceanic_gothic',
  name: 'Oceanic Gothic',
  description: 'Stormy coastal palette with Chaos Black, Oceanic Noir, and Theatre Blue.',
  isDark: true,
  appBgGradient:
    'linear-gradient(155deg, #0D110F 0%, #172B35 46%, #1C3A51 78%, #204A7A 100%)',
  surfaceBg: 'rgba(23, 43, 53, 0.78)',
  surfaceElevatedBg: 'rgba(28, 58, 81, 0.85)',
  surfaceMutedBg: 'rgba(13, 17, 15, 0.70)',
  titleBarBg: 'rgba(28, 58, 81, 0.74)',
  backdropBlurPx: 14,
  surfaceOpacity: 0.80,
  borderColor: 'rgba(53, 105, 163, 0.45)',
  borderHighlightColor: 'rgba(135, 191, 245, 0.32)',
  shadowColor: 'rgba(4, 8, 10, 0.62)',
  glowColor: 'rgba(53, 105, 163, 0.38)',
  cornerRadiusPx: 12,
  textPrimary: '#E6F0F7',
  textSecondary: '#A8C3D8',
  textMuted: '#7391A8',
  accentPrimary: '#3569A3',
  accentSecondary: '#204A7A',
  accentGradient: 'linear-gradient(135deg, #204A7A 0%, #3569A3 60%, #5893CF 100%)',
  recordColor: '#E04F6D',
  successColor: '#3BB88B',
  warningColor: '#E0A44B',
  dangerColor: '#E55365',
  timelineBg: 'rgba(13, 17, 15, 0.75)',
  timelineGridColor: 'rgba(53, 105, 163, 0.22)',
  playheadColor: '#6EB5F7',
  meterGreen: '#42C293',
  meterYellow: '#E3B04B',
  meterRed: '#E85668'
};

export const PROFESSIONAL_STUDIO_THEME: ThemeTokens = {
  id: 'professional_studio',
  name: 'Professional Studio',
  description: 'Neutral dark charcoal console with crisp contrast and minimal decoration.',
  isDark: true,
  appBgGradient: 'linear-gradient(180deg, #16181D 0%, #1E2128 100%)',
  surfaceBg: 'rgba(34, 37, 44, 0.96)',
  surfaceElevatedBg: 'rgba(44, 48, 57, 0.98)',
  surfaceMutedBg: 'rgba(24, 26, 31, 0.96)',
  titleBarBg: 'rgba(40, 44, 52, 0.98)',
  backdropBlurPx: 0,
  surfaceOpacity: 0.98,
  borderColor: 'rgba(255, 255, 255, 0.11)',
  borderHighlightColor: 'rgba(255, 255, 255, 0.18)',
  shadowColor: 'rgba(0, 0, 0, 0.45)',
  glowColor: 'rgba(84, 153, 255, 0.25)',
  cornerRadiusPx: 8,
  textPrimary: '#F0F2F5',
  textSecondary: '#B5BCC9',
  textMuted: '#848C9C',
  accentPrimary: '#5499FF',
  accentSecondary: '#3EC4A0',
  accentGradient: 'linear-gradient(135deg, #5499FF 0%, #3B7CE6 100%)',
  recordColor: '#E64553',
  successColor: '#3EC48B',
  warningColor: '#E8A838',
  dangerColor: '#E64553',
  timelineBg: '#15171C',
  timelineGridColor: 'rgba(255, 255, 255, 0.08)',
  playheadColor: '#FF6B57',
  meterGreen: '#3EC48B',
  meterYellow: '#E8B838',
  meterRed: '#EE4D5B'
};

export const ACCESSIBILITY_THEME: ThemeTokens = {
  id: 'accessibility',
  name: 'Accessibility (High Contrast)',
  description: 'Opaque high-contrast surfaces, bold borders, zero blur, clear state contrast.',
  isDark: true,
  appBgGradient: '#000000',
  surfaceBg: '#0F1117',
  surfaceElevatedBg: '#191D26',
  surfaceMutedBg: '#08090C',
  titleBarBg: '#1B202C',
  backdropBlurPx: 0,
  surfaceOpacity: 1,
  borderColor: '#FFFFFF',
  borderHighlightColor: '#FFD600',
  shadowColor: 'rgba(0, 0, 0, 0)',
  glowColor: 'rgba(255, 214, 0, 0.4)',
  cornerRadiusPx: 6,
  textPrimary: '#FFFFFF',
  textSecondary: '#F2F5FA',
  textMuted: '#CBD5E1',
  accentPrimary: '#FFD600',
  accentSecondary: '#38BDF8',
  accentGradient: 'linear-gradient(135deg, #FFD600 0%, #F59E0B 100%)',
  recordColor: '#FF3B30',
  successColor: '#22C55E',
  warningColor: '#FACC15',
  dangerColor: '#FF453A',
  timelineBg: '#000000',
  timelineGridColor: 'rgba(255, 255, 255, 0.25)',
  playheadColor: '#FFD600',
  meterGreen: '#22C55E',
  meterYellow: '#FACC15',
  meterRed: '#FF3B30'
};

export const BUILTIN_THEMES: ThemeTokens[] = [
  IRIDESCENT_GLASS_THEME,
  MIDNIGHT_IRIDESCENCE_THEME,
  OCEANIC_GOTHIC_THEME,
  PROFESSIONAL_STUDIO_THEME,
  ACCESSIBILITY_THEME
];

export function getThemeById(themeId: string): ThemeTokens {
  return BUILTIN_THEMES.find((t) => t.id === themeId) ?? IRIDESCENT_GLASS_THEME;
}

export function resolveWidgetThemeStyle(
  globalTheme: ThemeTokens,
  override?: { accentColor?: string; surfaceBg?: string; opacity?: number; borderRadius?: number }
): Record<string, string> {
  if (!override) return {};
  const vars: Record<string, string> = {};
  if (override.accentColor) vars['--vb-accent-primary'] = override.accentColor;
  if (override.surfaceBg) vars['--vb-surface-bg'] = override.surfaceBg;
  if (override.borderRadius != null) vars['--vb-radius'] = `${override.borderRadius}px`;
  if (override.opacity != null) vars['--vb-surface-opacity'] = String(override.opacity);
  void globalTheme;
  return vars;
}

export function applyThemeToDocument(
  theme: ThemeTokens,
  effectiveBlurPx: number,
  reduceMotion: boolean
): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.setProperty('--vb-app-bg', theme.appBgGradient);
  root.style.setProperty('--vb-surface-bg', theme.surfaceBg);
  root.style.setProperty('--vb-surface-elevated', theme.surfaceElevatedBg);
  root.style.setProperty('--vb-surface-muted', theme.surfaceMutedBg);
  root.style.setProperty('--vb-titlebar-bg', theme.titleBarBg);
  root.style.setProperty('--vb-blur', `${effectiveBlurPx}px`);
  root.style.setProperty('--vb-border', theme.borderColor);
  root.style.setProperty('--vb-border-highlight', theme.borderHighlightColor);
  root.style.setProperty('--vb-shadow', theme.shadowColor);
  root.style.setProperty('--vb-glow', theme.glowColor);
  root.style.setProperty('--vb-radius', `${theme.cornerRadiusPx}px`);
  root.style.setProperty('--vb-text-primary', theme.textPrimary);
  root.style.setProperty('--vb-text-secondary', theme.textSecondary);
  root.style.setProperty('--vb-text-muted', theme.textMuted);
  root.style.setProperty('--vb-accent-primary', theme.accentPrimary);
  root.style.setProperty('--vb-accent-secondary', theme.accentSecondary);
  root.style.setProperty('--vb-accent-gradient', theme.accentGradient);
  root.style.setProperty('--vb-record', theme.recordColor);
  root.style.setProperty('--vb-success', theme.successColor);
  root.style.setProperty('--vb-warning', theme.warningColor);
  root.style.setProperty('--vb-danger', theme.dangerColor);
  root.style.setProperty('--vb-timeline-bg', theme.timelineBg);
  root.style.setProperty('--vb-timeline-grid', theme.timelineGridColor);
  root.style.setProperty('--vb-playhead', theme.playheadColor);
  root.style.setProperty('--vb-meter-green', theme.meterGreen);
  root.style.setProperty('--vb-meter-yellow', theme.meterYellow);
  root.style.setProperty('--vb-meter-red', theme.meterRed);
  root.style.setProperty('--vb-transition-ms', reduceMotion ? '0ms' : '140ms');
  root.dataset.themeMode = theme.isDark ? 'dark' : 'light';
}
