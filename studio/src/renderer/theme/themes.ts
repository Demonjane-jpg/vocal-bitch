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

export const OBSIDIAN_CHROME_THEME: ThemeTokens = {
  id: 'obsidian_chrome',
  name: 'Obsidian Chrome',
  description: 'Black glass, graphite surfaces, and polished silver borders.',
  isDark: true,
  appBgGradient: 'linear-gradient(145deg, #090A0D 0%, #16181E 50%, #22262F 100%)',
  surfaceBg: 'rgba(22, 24, 30, 0.82)',
  surfaceElevatedBg: 'rgba(34, 38, 47, 0.90)',
  surfaceMutedBg: 'rgba(13, 15, 19, 0.78)',
  titleBarBg: 'rgba(30, 33, 41, 0.85)',
  backdropBlurPx: 14,
  surfaceOpacity: 0.84,
  borderColor: 'rgba(203, 213, 225, 0.28)',
  borderHighlightColor: 'rgba(248, 250, 252, 0.42)',
  shadowColor: 'rgba(0, 0, 0, 0.6)',
  glowColor: 'rgba(226, 232, 240, 0.24)',
  cornerRadiusPx: 12,
  textPrimary: '#F8FAFC',
  textSecondary: '#CBD5E1',
  textMuted: '#94A3B8',
  accentPrimary: '#CBD5E1',
  accentSecondary: '#94A3B8',
  accentGradient: 'linear-gradient(135deg, #E2E8F0 0%, #94A3B8 100%)',
  recordColor: '#F43F5E',
  successColor: '#34D399',
  warningColor: '#FBBF24',
  dangerColor: '#F43F5E',
  timelineBg: 'rgba(10, 11, 15, 0.8)',
  timelineGridColor: 'rgba(203, 213, 225, 0.12)',
  playheadColor: '#F8FAFC',
  meterGreen: '#34D399',
  meterYellow: '#FBBF24',
  meterRed: '#F43F5E'
};

export const COSMIC_GLASS_THEME: ThemeTokens = {
  id: 'cosmic_glass',
  name: 'Cosmic Glass',
  description: 'Deep celestial navy with aurora cyan and violet glass gradients.',
  isDark: true,
  appBgGradient: 'radial-gradient(circle at 20% 10%, #1D2658 0%, #0E1330 48%, #070919 100%)',
  surfaceBg: 'rgba(18, 26, 58, 0.74)',
  surfaceElevatedBg: 'rgba(28, 38, 82, 0.84)',
  surfaceMutedBg: 'rgba(11, 16, 38, 0.72)',
  titleBarBg: 'rgba(25, 35, 74, 0.74)',
  backdropBlurPx: 16,
  surfaceOpacity: 0.78,
  borderColor: 'rgba(119, 217, 232, 0.30)',
  borderHighlightColor: 'rgba(167, 174, 245, 0.45)',
  shadowColor: 'rgba(4, 6, 18, 0.58)',
  glowColor: 'rgba(119, 217, 232, 0.34)',
  cornerRadiusPx: 16,
  textPrimary: '#EFF6FF',
  textSecondary: '#BFDBFE',
  textMuted: '#7DD3FC',
  accentPrimary: '#60A5FA',
  accentSecondary: '#A78BFA',
  accentGradient: 'linear-gradient(135deg, #38BDF8 0%, #818CF8 55%, #C084FC 100%)',
  recordColor: '#FB7185',
  successColor: '#34D399',
  warningColor: '#FBBF24',
  dangerColor: '#FB7185',
  timelineBg: 'rgba(8, 12, 30, 0.72)',
  timelineGridColor: 'rgba(125, 211, 252, 0.14)',
  playheadColor: '#38BDF8',
  meterGreen: '#34D399',
  meterYellow: '#FBBF24',
  meterRed: '#FB7185'
};

export const ROSE_QUARTZ_THEME: ThemeTokens = {
  id: 'rose_quartz',
  name: 'Rose Quartz',
  description: 'Soft rose, warm champagne pearl, and muted blush glass.',
  isDark: false,
  appBgGradient: 'radial-gradient(circle at 15% 15%, #FFF5F7 0%, #FDE2E8 45%, #F6C9D7 100%)',
  surfaceBg: 'rgba(255, 245, 248, 0.72)',
  surfaceElevatedBg: 'rgba(255, 255, 255, 0.84)',
  surfaceMutedBg: 'rgba(250, 224, 233, 0.56)',
  titleBarBg: 'rgba(255, 250, 251, 0.60)',
  backdropBlurPx: 16,
  surfaceOpacity: 0.74,
  borderColor: 'rgba(230, 148, 176, 0.50)',
  borderHighlightColor: 'rgba(255, 255, 255, 0.88)',
  shadowColor: 'rgba(120, 48, 72, 0.12)',
  glowColor: 'rgba(229, 107, 149, 0.30)',
  cornerRadiusPx: 18,
  textPrimary: '#4A1E2E',
  textSecondary: '#74354B',
  textMuted: '#985970',
  accentPrimary: '#D95B86',
  accentSecondary: '#E79B74',
  accentGradient: 'linear-gradient(135deg, #F082A7 0%, #D95B86 55%, #E79B74 100%)',
  recordColor: '#E11D48',
  successColor: '#15803D',
  warningColor: '#D97706',
  dangerColor: '#BE123C',
  timelineBg: 'rgba(255, 255, 255, 0.5)',
  timelineGridColor: 'rgba(180, 95, 125, 0.16)',
  playheadColor: '#E11D48',
  meterGreen: '#22C55E',
  meterYellow: '#EAB308',
  meterRed: '#E11D48'
};

export const EMERALD_NOIR_THEME: ThemeTokens = {
  id: 'emerald_noir',
  name: 'Emerald Noir',
  description: 'Smoked black glass with dark jade surfaces and emerald accents.',
  isDark: true,
  appBgGradient: 'linear-gradient(155deg, #060B09 0%, #0B1B15 52%, #112A20 100%)',
  surfaceBg: 'rgba(11, 27, 21, 0.78)',
  surfaceElevatedBg: 'rgba(17, 42, 32, 0.86)',
  surfaceMutedBg: 'rgba(7, 15, 12, 0.74)',
  titleBarBg: 'rgba(16, 38, 29, 0.76)',
  backdropBlurPx: 14,
  surfaceOpacity: 0.80,
  borderColor: 'rgba(52, 211, 153, 0.30)',
  borderHighlightColor: 'rgba(110, 231, 183, 0.34)',
  shadowColor: 'rgba(0, 0, 0, 0.55)',
  glowColor: 'rgba(16, 185, 129, 0.32)',
  cornerRadiusPx: 12,
  textPrimary: '#ECFDF5',
  textSecondary: '#A7F3D0',
  textMuted: '#6EE7B7',
  accentPrimary: '#10B981',
  accentSecondary: '#34D399',
  accentGradient: 'linear-gradient(135deg, #059669 0%, #10B981 55%, #34D399 100%)',
  recordColor: '#F43F5E',
  successColor: '#34D399',
  warningColor: '#FBBF24',
  dangerColor: '#F43F5E',
  timelineBg: 'rgba(6, 12, 9, 0.76)',
  timelineGridColor: 'rgba(52, 211, 153, 0.14)',
  playheadColor: '#34D399',
  meterGreen: '#34D399',
  meterYellow: '#FBBF24',
  meterRed: '#F43F5E'
};

export const GOTHIC_ROMANCE_THEME: ThemeTokens = {
  id: 'gothic_romance',
  name: 'Gothic Romance',
  description: 'Charcoal velvet, deep plum, crimson burgundy, and antique silver.',
  isDark: true,
  appBgGradient: 'radial-gradient(circle at 22% 18%, #2E1324 0%, #1A0E17 50%, #0E090D 100%)',
  surfaceBg: 'rgba(30, 16, 26, 0.80)',
  surfaceElevatedBg: 'rgba(46, 22, 38, 0.88)',
  surfaceMutedBg: 'rgba(18, 10, 16, 0.74)',
  titleBarBg: 'rgba(40, 19, 33, 0.80)',
  backdropBlurPx: 14,
  surfaceOpacity: 0.82,
  borderColor: 'rgba(190, 138, 164, 0.34)',
  borderHighlightColor: 'rgba(226, 200, 214, 0.38)',
  shadowColor: 'rgba(0, 0, 0, 0.62)',
  glowColor: 'rgba(190, 24, 93, 0.36)',
  cornerRadiusPx: 10,
  textPrimary: '#FDF2F8',
  textSecondary: '#E5C5D5',
  textMuted: '#B3889E',
  accentPrimary: '#BE185D',
  accentSecondary: '#9D174D',
  accentGradient: 'linear-gradient(135deg, #9D174D 0%, #BE185D 55%, #DB2777 100%)',
  recordColor: '#E11D48',
  successColor: '#34D399',
  warningColor: '#F59E0B',
  dangerColor: '#F43F5E',
  timelineBg: 'rgba(12, 7, 11, 0.78)',
  timelineGridColor: 'rgba(190, 138, 164, 0.14)',
  playheadColor: '#F472B6',
  meterGreen: '#34D399',
  meterYellow: '#FBBF24',
  meterRed: '#F43F5E'
};

export const RETRO_Y2K_THEME: ThemeTokens = {
  id: 'retro_y2k',
  name: 'Retro Y2K',
  description: 'Glossy cyber-aqua, electric magenta, and translucent chrome.',
  isDark: false,
  appBgGradient: 'linear-gradient(135deg, #DDF7FF 0%, #D9E4FF 45%, #F7D9FF 100%)',
  surfaceBg: 'rgba(235, 250, 255, 0.74)',
  surfaceElevatedBg: 'rgba(255, 255, 255, 0.88)',
  surfaceMutedBg: 'rgba(216, 240, 255, 0.60)',
  titleBarBg: 'rgba(210, 238, 255, 0.72)',
  backdropBlurPx: 14,
  surfaceOpacity: 0.78,
  borderColor: 'rgba(56, 189, 248, 0.62)',
  borderHighlightColor: 'rgba(255, 255, 255, 0.95)',
  shadowColor: 'rgba(14, 116, 144, 0.18)',
  glowColor: 'rgba(56, 189, 248, 0.42)',
  cornerRadiusPx: 20,
  textPrimary: '#0F2942',
  textSecondary: '#1E4E79',
  textMuted: '#4A79A4',
  accentPrimary: '#0284C7',
  accentSecondary: '#EC4899',
  accentGradient: 'linear-gradient(135deg, #06B6D4 0%, #3B82F6 50%, #EC4899 100%)',
  recordColor: '#EC4899',
  successColor: '#10B981',
  warningColor: '#F59E0B',
  dangerColor: '#EF4444',
  timelineBg: 'rgba(255, 255, 255, 0.56)',
  timelineGridColor: 'rgba(2, 132, 199, 0.16)',
  playheadColor: '#EC4899',
  meterGreen: '#10B981',
  meterYellow: '#F59E0B',
  meterRed: '#EC4899'
};

export const BUILTIN_THEMES: ThemeTokens[] = [
  IRIDESCENT_GLASS_THEME,
  MIDNIGHT_IRIDESCENCE_THEME,
  OCEANIC_GOTHIC_THEME,
  OBSIDIAN_CHROME_THEME,
  COSMIC_GLASS_THEME,
  ROSE_QUARTZ_THEME,
  EMERALD_NOIR_THEME,
  GOTHIC_ROMANCE_THEME,
  PROFESSIONAL_STUDIO_THEME,
  RETRO_Y2K_THEME,
  ACCESSIBILITY_THEME
];

export function getThemeById(themeId: string, customThemes: ThemeTokens[] = []): ThemeTokens {
  return (
    customThemes.find((t) => t.id === themeId) ??
    BUILTIN_THEMES.find((t) => t.id === themeId) ??
    IRIDESCENT_GLASS_THEME
  );
}

function hexToRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16)
  ];
}

function relLuminance([r, g, b]: [number, number, number]): number {
  const toLin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

export function computeContrastRatio(hexA: string, hexB: string): number | null {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  if (!a || !b) return null;
  const la = relLuminance(a);
  const lb = relLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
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
