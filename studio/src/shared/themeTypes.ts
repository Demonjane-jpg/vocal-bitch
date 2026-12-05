export interface ThemeTokens {
  id: string;
  name: string;
  description: string;
  isDark: boolean;

  // Background & Glass Surfaces
  appBgGradient: string;
  surfaceBg: string;
  surfaceElevatedBg: string;
  surfaceMutedBg: string;
  titleBarBg: string;
  optionBg?: string;
  backdropBlurPx: number;
  surfaceOpacity: number;

  // Borders, Shadows & Highlights
  borderColor: string;
  borderHighlightColor: string;
  shadowColor: string;
  glowColor: string;
  cornerRadiusPx: number;

  // Typography
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  onAccentText?: string;

  // Accents & Controls
  accentPrimary: string;
  accentSecondary: string;
  accentGradient: string;
  recordColor: string;
  successColor: string;
  warningColor: string;
  dangerColor: string;

  // Audio Visualization
  timelineBg: string;
  timelineGridColor: string;
  playheadColor: string;
  meterGreen: string;
  meterYellow: string;
  meterRed: string;
}
