import React, { useEffect, useState } from 'react';
import { AlertTriangle, CopyPlus, Palette, Plus, Save, Trash2 } from 'lucide-react';
import type { ThemeTokens } from '../../shared/themeTypes';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { workspaceStore } from '../stores/workspaceStore';
import {
  computeContrastRatio,
  getThemeById,
  IRIDESCENT_GLASS_THEME,
  MIDNIGHT_IRIDESCENCE_THEME,
  pickReadableOnAccent
} from '../theme/themes';

function toSafeHex(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed;
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
  }
  return fallback;
}

function firstHexStop(cssBg: string, fallback: string): string {
  const m = cssBg.match(/#[0-9a-fA-F]{6}\b/);
  return m ? m[0] : fallback;
}

function newCustomId(): string {
  return `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export const ThemeCreatorWidget: React.FC<WidgetProps> = () => {
  const [wsSnap, setWsSnap] = useState(() => workspaceStore.getSnapshot());
  const [draft, setDraft] = useState<ThemeTokens>(() => {
    const cur = getThemeById(
      workspaceStore.getSnapshot().themeId,
      workspaceStore.getSnapshot().customThemes
    );
    return {
      ...cur,
      id: newCustomId(),
      name: 'My Custom Theme',
      onAccentText: cur.onAccentText || pickReadableOnAccent(cur.accentPrimary)
    };
  });
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => workspaceStore.subscribe(setWsSnap), []);

  const backdropHex = firstHexStop(draft.appBgGradient, draft.isDark ? '#141024' : '#E8DFFF');
  const textContrast = computeContrastRatio(draft.textPrimary, draft.surfaceBg, backdropHex);
  const lowTextContrast = textContrast !== null && textContrast < 4.5;

  const computedOnAccent = pickReadableOnAccent(toSafeHex(draft.accentPrimary, '#7B3AC8'));
  const btnContrast = computeContrastRatio(computedOnAccent, toSafeHex(draft.accentPrimary, '#7B3AC8'));
  const lowBtnContrast = btnContrast !== null && btnContrast < 4.5;

  const toggleDarkSurfaces = (nextDark: boolean) => {
    const base = nextDark ? MIDNIGHT_IRIDESCENCE_THEME : IRIDESCENT_GLASS_THEME;
    setDraft((prev) => ({
      ...prev,
      isDark: nextDark,
      appBgGradient: base.appBgGradient,
      surfaceBg: base.surfaceBg,
      surfaceElevatedBg: base.surfaceElevatedBg,
      surfaceMutedBg: base.surfaceMutedBg,
      titleBarBg: base.titleBarBg,
      optionBg: base.optionBg,
      borderColor: base.borderColor,
      borderHighlightColor: base.borderHighlightColor,
      shadowColor: base.shadowColor,
      timelineBg: base.timelineBg,
      timelineGridColor: base.timelineGridColor,
      textPrimary: base.textPrimary,
      textSecondary: base.textSecondary,
      textMuted: base.textMuted
    }));
  };

  const trimmedName = draft.name.trim();
  const isEditingExisting = wsSnap.customThemes.some((t) => t.id === draft.id);

  const saveTheme = (asNew: boolean) => {
    if (!trimmedName) return;
    const accentPrimary = toSafeHex(draft.accentPrimary, '#7B3AC8');
    const accentSecondary = toSafeHex(draft.accentSecondary, '#B53584');
    const payload: ThemeTokens = {
      ...draft,
      id: asNew ? newCustomId() : draft.id,
      name: trimmedName,
      textPrimary: toSafeHex(draft.textPrimary, draft.isDark ? '#F3EEFF' : '#30234E'),
      accentPrimary,
      accentSecondary,
      playheadColor: toSafeHex(draft.playheadColor, '#C92466'),
      onAccentText: pickReadableOnAccent(accentPrimary),
      optionBg: draft.optionBg || (draft.isDark ? '#1E1736' : '#F3EEFF'),
      accentGradient: `linear-gradient(135deg, ${accentSecondary} 0%, ${accentPrimary} 100%)`
    };
    const saved = workspaceStore.saveCustomTheme(payload);
    setDraft(saved);
    setStatus(`Saved & applied '${saved.name}'.`);
  };

  const startFresh = () => {
    const base = getThemeById(wsSnap.themeId, wsSnap.customThemes);
    setDraft({
      ...base,
      id: newCustomId(),
      name: `Custom Theme ${wsSnap.customThemes.length + 1}`,
      onAccentText: base.onAccentText || pickReadableOnAccent(base.accentPrimary)
    });
    setStatus('Started a new custom theme draft.');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0, fontSize: 12 }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <Palette size={14} style={{ color: 'var(--vb-accent-primary)', flexShrink: 0 }} />
        <input
          className="vb-input"
          aria-label="Custom theme name"
          placeholder="Theme name..."
          value={draft.name}
          onChange={(e) => {
            const val = e.target.value;
            setDraft((prev) => ({ ...prev, name: val }));
          }}
          style={{ flex: 1, minWidth: 120 }}
        />
        <button
          className="vb-btn"
          onClick={startFresh}
          title="Start a new theme draft from the active theme"
        >
          <Plus size={13} /> New
        </button>
        <button
          className="vb-btn vb-btn-primary"
          disabled={!trimmedName}
          onClick={() => saveTheme(false)}
        >
          <Save size={13} /> {isEditingExisting ? 'Update' : 'Save & Apply'}
        </button>
        {isEditingExisting && (
          <button
            className="vb-btn"
            disabled={!trimmedName}
            onClick={() => saveTheme(true)}
            title="Save a separate copy with a new ID"
          >
            <CopyPlus size={13} /> Save as New
          </button>
        )}
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
          gap: 6,
          fontSize: 11.5
        }}
      >
        <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
          <span>Text Color</span>
          <input
            type="color"
            value={toSafeHex(draft.textPrimary, draft.isDark ? '#F3EEFF' : '#30234E')}
            onChange={(e) => {
              const val = e.target.value;
              setDraft((prev) => ({ ...prev, textPrimary: val }));
            }}
          />
        </label>
        <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
          <span>Accent Primary</span>
          <input
            type="color"
            value={toSafeHex(draft.accentPrimary, '#7B3AC8')}
            onChange={(e) => {
              const val = e.target.value;
              setDraft((prev) => ({
                ...prev,
                accentPrimary: val,
                onAccentText: pickReadableOnAccent(val),
                accentGradient: `linear-gradient(135deg, ${toSafeHex(prev.accentSecondary, '#B53584')} 0%, ${val} 100%)`
              }));
            }}
          />
        </label>
        <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
          <span>Accent Secondary</span>
          <input
            type="color"
            value={toSafeHex(draft.accentSecondary, '#B53584')}
            onChange={(e) => {
              const val = e.target.value;
              setDraft((prev) => ({
                ...prev,
                accentSecondary: val,
                accentGradient: `linear-gradient(135deg, ${val} 0%, ${toSafeHex(prev.accentPrimary, '#7B3AC8')} 100%)`
              }));
            }}
          />
        </label>
        <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
          <span>Playhead Color</span>
          <input
            type="color"
            value={toSafeHex(draft.playheadColor, '#C92466')}
            onChange={(e) => {
              const val = e.target.value;
              setDraft((prev) => ({ ...prev, playheadColor: val }));
            }}
          />
        </label>
      </div>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', fontSize: 11.5 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          Blur: {draft.backdropBlurPx}px
          <input
            type="range"
            min={0}
            max={28}
            value={draft.backdropBlurPx}
            onChange={(e) => {
              const val = Number(e.target.value);
              setDraft((prev) => ({ ...prev, backdropBlurPx: val }));
            }}
          />
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          Radius: {draft.cornerRadiusPx}px
          <input
            type="range"
            min={2}
            max={26}
            value={draft.cornerRadiusPx}
            onChange={(e) => {
              const val = Number(e.target.value);
              setDraft((prev) => ({ ...prev, cornerRadiusPx: val }));
            }}
          />
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <input
            type="checkbox"
            checked={draft.isDark}
            onChange={(e) => toggleDarkSurfaces(e.target.checked)}
          />
          Dark Mode Surfaces
        </label>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11 }}>
        {textContrast !== null && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              color: lowTextContrast ? 'var(--vb-warning)' : 'var(--vb-success)'
            }}
          >
            {lowTextContrast && <AlertTriangle size={13} />}
            Surface Text Contrast: {textContrast}:1{' '}
            {lowTextContrast ? '(Below WCAG 4.5:1 AA)' : '(WCAG AA+ Readable)'}
          </div>
        )}
        {btnContrast !== null && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              color: lowBtnContrast ? 'var(--vb-warning)' : 'var(--vb-success)'
            }}
          >
            {lowBtnContrast && <AlertTriangle size={13} />}
            Button Label Contrast ({computedOnAccent} on Accent): {btnContrast}:1{' '}
            {lowBtnContrast ? '(Low contrast)' : '(WCAG AA+ Readable)'}
          </div>
        )}
      </div>

      {status && <div style={{ fontSize: 11, color: 'var(--vb-success)' }}>{status}</div>}

      {wsSnap.customThemes.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--vb-text-secondary)' }}>
            Saved Custom Themes ({wsSnap.customThemes.length}) — click to apply &amp; edit
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
            {wsSnap.customThemes.map((t) => (
              <div key={t.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                <button
                  className={`vb-btn ${wsSnap.themeId === t.id ? 'vb-btn-primary' : ''}`}
                  onClick={() => {
                    workspaceStore.setTheme(t.id);
                    setDraft({ ...t });
                    setStatus(`Loaded '${t.name}' into editor.`);
                  }}
                >
                  {t.name}
                </button>
                <button
                  className="vb-btn-icon"
                  title={`Delete custom theme '${t.name}'`}
                  aria-label={`Delete custom theme ${t.name}`}
                  onClick={() => {
                    workspaceStore.deleteCustomTheme(t.id);
                    if (draft.id === t.id) {
                      setDraft((prev) => ({ ...prev, id: newCustomId() }));
                    }
                    setStatus(`Deleted custom theme '${t.name}'.`);
                  }}
                >
                  <Trash2 size={11} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
