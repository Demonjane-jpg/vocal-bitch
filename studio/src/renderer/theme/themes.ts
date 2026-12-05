import type { ThemeTokens } from '../../shared/themeTypes';

export const IRIDESCENT_GLASS_THEME: ThemeTokens = {
  id: 'iridescent_glass',
  name: 'Iridescent Glass',
  description: 'Frosted pearl glass with lavender, orchid pink, periwinkle and aqua highlights.',
  isDark: false,
  appBgGradient:
    'radial-gradient(circle at 12% 15%, #F5F1FF 0%, #E8DFFF 35%, #D2C0F7 68%, #B9D4FA 100%)',
  surfaceBg: 'rgba(245, 241, 255, 0.72)',
  surfaceElevatedBg: 'rgba(255, 255, 255, 0.86)',
  surfaceMutedBg: 'rgba(232, 223, 255, 0.56)',
  titleBarBg: 'rgba(255, 255, 255, 0.58)',
  optionBg: '#F3EEFF',
  backdropBlurPx: 18,
  surfaceOpacity: 0.76,
  borderColor: 'rgba(132, 124, 212, 0.55)',
  borderHighlightColor: 'rgba(255, 255, 255, 0.88)',
  shadowColor: 'rgba(63, 44, 114, 0.14)',
  glowColor: 'rgba(181, 53, 132, 0.28)',
  cornerRadiusPx: 18,
  textPrimary: '#30234E',
  textSecondary: '#46366B',
  textMuted: '#5A4982',
  onAccentText: '#FFFFFF',
  accentPrimary: '#7B3AC8',
  accentSecondary: '#B53584',
  accentGradient: 'linear-gradient(135deg, #B53584 0%, #7B3AC8 52%, #0D7A94 100%)',
  recordColor: '#C92466',
  successColor: '#137A50',
  warningColor: '#9A540E',
  dangerColor: '#B82341',
  timelineBg: 'rgba(255, 255, 255, 0.52)',
  timelineGridColor: 'rgba(112, 92, 168, 0.20)',
  playheadColor: '#C92466',
  meterGreen: '#22A86E',
  meterYellow: '#C98A14',
  meterRed: '#D92658'
};

export const MIDNIGHT_IRIDESCENCE_THEME: ThemeTokens = {
  id: 'midnight_iridescence',
  name: 'Midnight Iridescence',
  description: 'Deep nocturnal violet glass with controlled orchid and cyan reflections.',
  isDark: true,
  appBgGradient:
    'radial-gradient(circle at 18% 12%, #24193E 0%, #141024 45%, #0B0D18 100%)',
  surfaceBg: 'rgba(24, 18, 42, 0.86)',
  surfaceElevatedBg: 'rgba(40, 31, 68, 0.94)',
  surfaceMutedBg: 'rgba(18, 14, 33, 0.78)',
  titleBarBg: 'rgba(36, 27, 62, 0.86)',
  optionBg: '#1E1736',
  backdropBlurPx: 14,
  surfaceOpacity: 0.86,
  borderColor: 'rgba(167, 174, 245, 0.32)',
  borderHighlightColor: 'rgba(241, 140, 203, 0.28)',
  shadowColor: 'rgba(0, 0, 0, 0.52)',
  glowColor: 'rgba(166, 107, 232, 0.35)',
  cornerRadiusPx: 16,
  textPrimary: '#F5F0FF',
  textSecondary: '#D2C6F0',
  textMuted: '#B8ACD9',
  onAccentText: '#140C26',
  accentPrimary: '#B884F5',
  accentSecondary: '#77D9E8',
  accentGradient: 'linear-gradient(135deg, #F18CCB 0%, #B884F5 55%, #77D9E8 100%)',
  recordColor: '#D62869',
  successColor: '#3ED196',
  warningColor: '#F3A84B',
  dangerColor: '#FF6B81',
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
  surfaceBg: 'rgba(20, 38, 48, 0.82)',
  surfaceElevatedBg: 'rgba(28, 56, 76, 0.88)',
  surfaceMutedBg: 'rgba(13, 17, 15, 0.74)',
  titleBarBg: 'rgba(26, 52, 72, 0.78)',
  optionBg: '#172B35',
  backdropBlurPx: 14,
  surfaceOpacity: 0.82,
  borderColor: 'rgba(72, 128, 188, 0.48)',
  borderHighlightColor: 'rgba(135, 191, 245, 0.34)',
  shadowColor: 'rgba(4, 8, 10, 0.62)',
  glowColor: 'rgba(53, 105, 163, 0.38)',
  cornerRadiusPx: 12,
  textPrimary: '#E6F0F7',
  textSecondary: '#B5CFE3',
  textMuted: '#92B4CD',
  onAccentText: '#FFFFFF',
  accentPrimary: '#3569A3',
  accentSecondary: '#7AB8F5',
  accentGradient: 'linear-gradient(135deg, #1E4673 0%, #2D5C91 60%, #3569A3 100%)',
  recordColor: '#C92B4D',
  successColor: '#48C798',
  warningColor: '#E8AF54',
  dangerColor: '#F26B7A',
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
  optionBg: '#22252C',
  backdropBlurPx: 0,
  surfaceOpacity: 0.98,
  borderColor: 'rgba(255, 255, 255, 0.14)',
  borderHighlightColor: 'rgba(255, 255, 255, 0.20)',
  shadowColor: 'rgba(0, 0, 0, 0.45)',
  glowColor: 'rgba(84, 153, 255, 0.25)',
  cornerRadiusPx: 8,
  textPrimary: '#F0F2F5',
  textSecondary: '#C2C9D6',
  textMuted: '#9CA5B5',
  onAccentText: '#09101D',
  accentPrimary: '#5499FF',
  accentSecondary: '#3EC4A0',
  accentGradient: 'linear-gradient(135deg, #6EA9FF 0%, #5499FF 100%)',
  recordColor: '#C92C3A',
  successColor: '#43CC92',
  warningColor: '#EDB144',
  dangerColor: '#F56572',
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
  optionBg: '#0F1117',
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
  onAccentText: '#000000',
  accentPrimary: '#FFD600',
  accentSecondary: '#38BDF8',
  accentGradient: 'linear-gradient(135deg, #FFD600 0%, #F59E0B 100%)',
  recordColor: '#CC1F1A',
  successColor: '#4ADE80',
  warningColor: '#FACC15',
  dangerColor: '#FF6961',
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
  surfaceBg: 'rgba(22, 24, 30, 0.84)',
  surfaceElevatedBg: 'rgba(34, 38, 47, 0.92)',
  surfaceMutedBg: 'rgba(13, 15, 19, 0.80)',
  titleBarBg: 'rgba(30, 33, 41, 0.88)',
  optionBg: '#16181E',
  backdropBlurPx: 14,
  surfaceOpacity: 0.84,
  borderColor: 'rgba(203, 213, 225, 0.30)',
  borderHighlightColor: 'rgba(248, 250, 252, 0.42)',
  shadowColor: 'rgba(0, 0, 0, 0.6)',
  glowColor: 'rgba(226, 232, 240, 0.24)',
  cornerRadiusPx: 12,
  textPrimary: '#F8FAFC',
  textSecondary: '#CBD5E1',
  textMuted: '#A1AEBF',
  onAccentText: '#0B0D12',
  accentPrimary: '#CBD5E1',
  accentSecondary: '#94A3B8',
  accentGradient: 'linear-gradient(135deg, #E2E8F0 0%, #CBD5E1 100%)',
  recordColor: '#CC2141',
  successColor: '#34D399',
  warningColor: '#FBBF24',
  dangerColor: '#FB7185',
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
  surfaceBg: 'rgba(18, 26, 58, 0.78)',
  surfaceElevatedBg: 'rgba(28, 38, 82, 0.88)',
  surfaceMutedBg: 'rgba(11, 16, 38, 0.76)',
  titleBarBg: 'rgba(25, 35, 74, 0.78)',
  optionBg: '#131B3B',
  backdropBlurPx: 16,
  surfaceOpacity: 0.78,
  borderColor: 'rgba(119, 217, 232, 0.32)',
  borderHighlightColor: 'rgba(167, 174, 245, 0.45)',
  shadowColor: 'rgba(4, 6, 18, 0.58)',
  glowColor: 'rgba(119, 217, 232, 0.34)',
  cornerRadiusPx: 16,
  textPrimary: '#EFF6FF',
  textSecondary: '#BFDBFE',
  textMuted: '#8AD8FD',
  onAccentText: '#080D21',
  accentPrimary: '#60A5FA',
  accentSecondary: '#A78BFA',
  accentGradient: 'linear-gradient(135deg, #38BDF8 0%, #818CF8 55%, #C084FC 100%)',
  recordColor: '#CC2649',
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
  surfaceBg: 'rgba(255, 245, 248, 0.76)',
  surfaceElevatedBg: 'rgba(255, 255, 255, 0.88)',
  surfaceMutedBg: 'rgba(250, 224, 233, 0.60)',
  titleBarBg: 'rgba(255, 250, 251, 0.66)',
  optionBg: '#FFF4F7',
  backdropBlurPx: 16,
  surfaceOpacity: 0.76,
  borderColor: 'rgba(204, 118, 148, 0.52)',
  borderHighlightColor: 'rgba(255, 255, 255, 0.88)',
  shadowColor: 'rgba(120, 48, 72, 0.12)',
  glowColor: 'rgba(176, 48, 94, 0.28)',
  cornerRadiusPx: 18,
  textPrimary: '#4A1E2E',
  textSecondary: '#662C41',
  textMuted: '#783B52',
  onAccentText: '#FFFFFF',
  accentPrimary: '#B0305E',
  accentSecondary: '#9E4226',
  accentGradient: 'linear-gradient(135deg, #B83565 0%, #A32855 55%, #9E4226 100%)',
  recordColor: '#BE123C',
  successColor: '#15703A',
  warningColor: '#9A4E04',
  dangerColor: '#A81036',
  timelineBg: 'rgba(255, 255, 255, 0.54)',
  timelineGridColor: 'rgba(180, 95, 125, 0.18)',
  playheadColor: '#BE123C',
  meterGreen: '#16A34A',
  meterYellow: '#CA8A04',
  meterRed: '#BE123C'
};

export const EMERALD_NOIR_THEME: ThemeTokens = {
  id: 'emerald_noir',
  name: 'Emerald Noir',
  description: 'Smoked black glass with dark jade surfaces and emerald accents.',
  isDark: true,
  appBgGradient: 'linear-gradient(155deg, #060B09 0%, #0B1B15 52%, #112A20 100%)',
  surfaceBg: 'rgba(11, 27, 21, 0.80)',
  surfaceElevatedBg: 'rgba(17, 42, 32, 0.88)',
  surfaceMutedBg: 'rgba(7, 15, 12, 0.76)',
  titleBarBg: 'rgba(16, 38, 29, 0.80)',
  optionBg: '#0B1B15',
  backdropBlurPx: 14,
  surfaceOpacity: 0.80,
  borderColor: 'rgba(52, 211, 153, 0.32)',
  borderHighlightColor: 'rgba(110, 231, 183, 0.36)',
  shadowColor: 'rgba(0, 0, 0, 0.55)',
  glowColor: 'rgba(16, 185, 129, 0.32)',
  cornerRadiusPx: 12,
  textPrimary: '#ECFDF5',
  textSecondary: '#A7F3D0',
  textMuted: '#6EE7B7',
  onAccentText: '#04150E',
  accentPrimary: '#10B981',
  accentSecondary: '#34D399',
  accentGradient: 'linear-gradient(135deg, #10B981 0%, #22C58B 55%, #34D399 100%)',
  recordColor: '#CC2141',
  successColor: '#34D399',
  warningColor: '#FBBF24',
  dangerColor: '#FB7185',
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
  surfaceBg: 'rgba(30, 16, 26, 0.82)',
  surfaceElevatedBg: 'rgba(46, 22, 38, 0.90)',
  surfaceMutedBg: 'rgba(18, 10, 16, 0.76)',
  titleBarBg: 'rgba(40, 19, 33, 0.82)',
  optionBg: '#1E101A',
  backdropBlurPx: 14,
  surfaceOpacity: 0.82,
  borderColor: 'rgba(190, 138, 164, 0.36)',
  borderHighlightColor: 'rgba(226, 200, 214, 0.38)',
  shadowColor: 'rgba(0, 0, 0, 0.62)',
  glowColor: 'rgba(190, 24, 93, 0.36)',
  cornerRadiusPx: 10,
  textPrimary: '#FDF2F8',
  textSecondary: '#E5C5D5',
  textMuted: '#C49BB0',
  onAccentText: '#FFFFFF',
  accentPrimary: '#BE185D',
  accentSecondary: '#F472B6',
  accentGradient: 'linear-gradient(135deg, #9D174D 0%, #B01555 55%, #BE185D 100%)',
  recordColor: '#BE123C',
  successColor: '#34D399',
  warningColor: '#FBBF24',
  dangerColor: '#FB7185',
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
  surfaceBg: 'rgba(235, 250, 255, 0.78)',
  surfaceElevatedBg: 'rgba(255, 255, 255, 0.90)',
  surfaceMutedBg: 'rgba(216, 240, 255, 0.64)',
  titleBarBg: 'rgba(210, 238, 255, 0.76)',
  optionBg: '#EAF8FF',
  backdropBlurPx: 14,
  surfaceOpacity: 0.78,
  borderColor: 'rgba(2, 132, 199, 0.50)',
  borderHighlightColor: 'rgba(255, 255, 255, 0.95)',
  shadowColor: 'rgba(14, 116, 144, 0.18)',
  glowColor: 'rgba(3, 105, 161, 0.32)',
  cornerRadiusPx: 20,
  textPrimary: '#0F2942',
  textSecondary: '#1A446B',
  textMuted: '#2B5B84',
  onAccentText: '#FFFFFF',
  accentPrimary: '#0369A1',
  accentSecondary: '#BE185D',
  accentGradient: 'linear-gradient(135deg, #0E7490 0%, #1D4ED8 50%, #BE185D 100%)',
  recordColor: '#BE185D',
  successColor: '#047857',
  warningColor: '#9A5104',
  dangerColor: '#B91C1C',
  timelineBg: 'rgba(255, 255, 255, 0.58)',
  timelineGridColor: 'rgba(2, 132, 199, 0.18)',
  playheadColor: '#BE185D',
  meterGreen: '#059669',
  meterYellow: '#D97706',
  meterRed: '#BE185D'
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

export function parseCssColorToRgba(input: string): [number, number, number, number] | null {
  const s = input.trim();
  const hexMatch = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(s);
  if (hexMatch) {
    const h = hexMatch[1];
    if (h.length === 3) {
      return [
        parseInt(h[0] + h[0], 16),
        parseInt(h[1] + h[1], 16),
        parseInt(h[2] + h[2], 16),
        1
      ];
    }
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return [r, g, b, a];
  }
  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(s);
  if (rgbMatch) {
    const r = Math.max(0, Math.min(255, Number(rgbMatch[1])));
    const g = Math.max(0, Math.min(255, Number(rgbMatch[2])));
    const b = Math.max(0, Math.min(255, Number(rgbMatch[3])));
    const a = rgbMatch[4] !== undefined ? Math.max(0, Math.min(1, Number(rgbMatch[4]))) : 1;
    return [r, g, b, a];
  }
  return null;
}

export function compositeRgbaOver(
  fg: [number, number, number, number],
  bg: [number, number, number]
): [number, number, number] {
  const a = fg[3];
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a)
  ];
}

function relLuminance([r, g, b]: [number, number, number]): number {
  const toLin = (c: number) => {
    const s = c / 255;
    // WCAG 2.1 exact IEC 61966-2-1 linearization threshold (0.04045)
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

/**
 * Computes WCAG 2.1 contrast ratio between two CSS colors (supports #rgb, #rrggbb, #rrggbbaa, rgb(), rgba()).
 * Semi-transparent backgrounds are composited over `backdropColor` (defaults to white).
 */
export function computeContrastRatio(
  colorA: string,
  colorB: string,
  backdropColor = '#ffffff'
): number | null {
  const a = parseCssColorToRgba(colorA);
  const b = parseCssColorToRgba(colorB);
  if (!a || !b) return null;
  const backRaw = parseCssColorToRgba(backdropColor) ?? [255, 255, 255, 1];
  const backRgb: [number, number, number] = [backRaw[0], backRaw[1], backRaw[2]];
  const rgbB = b[3] < 1 ? compositeRgbaOver(b, backRgb) : ([b[0], b[1], b[2]] as [number, number, number]);
  const rgbA = a[3] < 1 ? compositeRgbaOver(a, rgbB) : ([a[0], a[1], a[2]] as [number, number, number]);
  const la = relLuminance(rgbA);
  const lb = relLuminance(rgbB);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
}

export function pickReadableOnAccent(accentHex: string): '#FFFFFF' | '#090D16' {
  const whiteRatio = computeContrastRatio('#FFFFFF', accentHex) ?? 0;
  const darkRatio = computeContrastRatio('#090D16', accentHex) ?? 0;
  return darkRatio > whiteRatio ? '#090D16' : '#FFFFFF';
}

export function resolveWidgetThemeStyle(
  globalTheme: ThemeTokens,
  override?: { accentColor?: string; surfaceBg?: string; opacity?: number; borderRadius?: number }
): Record<string, string> {
  if (!override) return {};
  const vars: Record<string, string> = {};
  if (override.accentColor) {
    vars['--vb-accent-primary'] = override.accentColor;
    vars['--vb-on-accent-text'] = pickReadableOnAccent(override.accentColor);
  }
  if (override.surfaceBg) vars['--vb-surface-bg'] = override.surfaceBg;
  if (override.borderRadius != null) vars['--vb-radius'] = `${override.borderRadius}px`;
  if (override.opacity != null) vars['--vb-surface-opacity'] = String(override.opacity);
  void globalTheme;
  return vars;
}

export function applyThemeToDocument(
  theme: ThemeTokens,
  effectiveBlurPx: number,
  reduceMotion: boolean,
  overlayOpacity = 1
): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const safeBlur = Math.max(0, Number.isFinite(effectiveBlurPx) ? effectiveBlurPx : 0);
  const onAccent = theme.onAccentText || pickReadableOnAccent(theme.accentPrimary);
  const optionBg = theme.optionBg || (theme.isDark ? '#1c1f29' : '#f4f2ff');
  const clampedOverlay = Math.max(0.2, Math.min(1, Number.isFinite(overlayOpacity) ? overlayOpacity : 1));
  const dimAlpha = Number((1 - clampedOverlay).toFixed(3));

  root.style.colorScheme = theme.isDark ? 'dark' : 'light';
  root.style.setProperty('--vb-app-bg', theme.appBgGradient);
  root.style.setProperty('--vb-bg-overlay-opacity', String(dimAlpha));
  root.style.setProperty('--vb-surface-bg', theme.surfaceBg);
  root.style.setProperty('--vb-surface-elevated', theme.surfaceElevatedBg);
  root.style.setProperty('--vb-surface-muted', theme.surfaceMutedBg);
  root.style.setProperty('--vb-titlebar-bg', theme.titleBarBg);
  root.style.setProperty('--vb-option-bg', optionBg);
  root.style.setProperty('--vb-surface-opacity', String(theme.surfaceOpacity));
  root.style.setProperty('--vb-blur', `${safeBlur}px`);
  root.style.setProperty('--vb-backdrop-filter', safeBlur > 0 ? `blur(${safeBlur}px)` : 'none');
  root.style.setProperty('--vb-border', theme.borderColor);
  root.style.setProperty('--vb-border-highlight', theme.borderHighlightColor);
  root.style.setProperty('--vb-shadow', theme.shadowColor);
  root.style.setProperty('--vb-glow', theme.glowColor);
  root.style.setProperty('--vb-radius', `${theme.cornerRadiusPx}px`);
  root.style.setProperty('--vb-text-primary', theme.textPrimary);
  root.style.setProperty('--vb-text-secondary', theme.textSecondary);
  root.style.setProperty('--vb-text-muted', theme.textMuted);
  root.style.setProperty('--vb-on-accent-text', onAccent);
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
