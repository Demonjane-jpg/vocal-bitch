import React, { useEffect, useState } from 'react';
import { AlertTriangle, Palette, Save } from 'lucide-react';
import type { ThemeTokens } from '../../shared/themeTypes';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { workspaceStore } from '../stores/workspaceStore';
import { computeContrastRatio, getThemeById } from '../theme/themes';

export const ThemeCreatorWidget: React.FC<WidgetProps> = () => {
  const [wsSnap, setWsSnap] = useState(() => workspaceStore.getSnapshot());
  const [draft, setDraft] = useState<ThemeTokens>(() => ({
    ...getThemeById(workspaceStore.getSnapshot().themeId, workspaceStore.getSnapshot().customThemes),
    id: `custom_${Date.now().toString(36)}`,
    name: 'My Custom Theme'
  }));

  useEffect(() => workspaceStore.subscribe(setWsSnap), []);

  const contrast = computeContrastRatio(draft.textPrimary, draft.isDark ? '#141220' : '#FFFFFF');
  const lowContrast = contrast !== null && contrast < 4.5;

  const saveAndApply = () => {
    workspaceStore.saveCustomTheme({ ...draft });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <Palette size={14} style={{ color: 'var(--vb-accent-primary)' }} />
        <input
          className="vb-input"
          value={draft.name}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          style={{ flex: 1 }}
        />
        <button className="vb-btn vb-btn-primary" onClick={saveAndApply}>
          <Save size={13} /> Save & Apply
        </button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, fontSize: 11.5 }}>
        <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>Text Color</span>
          <input
            type="color"
            value={draft.textPrimary}
            onChange={(e) => setDraft({ ...draft, textPrimary: e.target.value })}
          />
        </label>
        <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>Accent Primary</span>
          <input
            type="color"
            value={draft.accentPrimary}
            onChange={(e) =>
              setDraft({
                ...draft,
                accentPrimary: e.target.value,
                accentGradient: `linear-gradient(135deg, ${draft.accentSecondary} 0%, ${e.target.value} 100%)`
              })
            }
          />
        </label>
        <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>Accent Secondary</span>
          <input
            type="color"
            value={draft.accentSecondary}
            onChange={(e) =>
              setDraft({
                ...draft,
                accentSecondary: e.target.value,
                accentGradient: `linear-gradient(135deg, ${e.target.value} 0%, ${draft.accentPrimary} 100%)`
              })
            }
          />
        </label>
        <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>Playhead Color</span>
          <input
            type="color"
            value={draft.playheadColor}
            onChange={(e) => setDraft({ ...draft, playheadColor: e.target.value })}
          />
        </label>
      </div>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 11.5 }}>
        <label>
          Blur: {draft.backdropBlurPx}px
          <input
            type="range"
            min={0}
            max={28}
            value={draft.backdropBlurPx}
            onChange={(e) => setDraft({ ...draft, backdropBlurPx: Number(e.target.value) })}
          />
        </label>
        <label>
          Radius: {draft.cornerRadiusPx}px
          <input
            type="range"
            min={2}
            max={26}
            value={draft.cornerRadiusPx}
            onChange={(e) => setDraft({ ...draft, cornerRadiusPx: Number(e.target.value) })}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={draft.isDark}
            onChange={(e) => setDraft({ ...draft, isDark: e.target.checked })}
          />{' '}
          Dark Mode Surfaces
        </label>
      </div>

      {contrast !== null && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 11,
            color: lowContrast ? 'var(--vb-warning)' : 'var(--vb-success)'
          }}
        >
          {lowContrast && <AlertTriangle size={13} />}
          Estimated Text Contrast: {contrast}:1 {lowContrast ? '(Below WCAG 4.5:1 recommended)' : '(Readable WCAG AA+)'}
        </div>
      )}

      {wsSnap.customThemes.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
          {wsSnap.customThemes.map((t) => (
            <button
              key={t.id}
              className={`vb-btn ${wsSnap.themeId === t.id ? 'vb-btn-primary' : ''}`}
              onClick={() => workspaceStore.setTheme(t.id)}
            >
              {t.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
