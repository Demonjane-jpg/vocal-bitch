import React, { useEffect, useState } from 'react';
import { BookOpen, Keyboard, RotateCcw } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import {
  eventToShortcutString,
  findShortcutConflicts,
  normalizeShortcutString,
  workspaceStore
} from '../stores/workspaceStore';

const AUDIO_CONCEPTS = [
  { term: 'Gain & Headroom', desc: 'Keep vocal peaks around -12 to -6 dBFS during recording so loud notes never clip.' },
  { term: 'EQ (HPF)', desc: 'A High-Pass Filter around 80–100 Hz clears mic rumble and plosives without thinning vocals.' },
  { term: 'Compression', desc: 'Evens out quiet verses and loud belts; aim for 3–6 dB of gain reduction on peaks.' },
  { term: 'Pitch & Formants', desc: 'Corrects pitch center while preserving formants so your voice still sounds like you.' },
  { term: 'Latency', desc: 'Buffer delay between mic and headphones; use 128–256 frames or WASAPI Exclusive for tight monitoring.' }
];

export const ShortcutsAndGuideWidget: React.FC<WidgetProps> = () => {
  const [wsSnap, setWsSnap] = useState(() => workspaceStore.getSnapshot());
  const [tab, setTab] = useState<'shortcuts' | 'guide'>('shortcuts');
  const [capturingId, setCapturingId] = useState<string | null>(null);

  useEffect(() => workspaceStore.subscribe(setWsSnap), []);

  const conflicts = findShortcutConflicts(wsSnap.shortcuts);
  const keyCounts = new Map<string, number>();
  for (const s of wsSnap.shortcuts) {
    const norm = normalizeShortcutString(s.keys).toLowerCase();
    if (!norm) continue;
    keyCounts.set(norm, (keyCounts.get(norm) ?? 0) + 1);
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', minWidth: 0, fontSize: 12 }}>
      <div role="tablist" aria-label="Shortcuts and Guide tabs" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button
          role="tab"
          aria-selected={tab === 'shortcuts'}
          className={`vb-btn ${tab === 'shortcuts' ? 'vb-btn-primary' : ''}`}
          onClick={() => setTab('shortcuts')}
        >
          <Keyboard size={13} /> Keyboard Shortcuts
        </button>
        <button
          role="tab"
          aria-selected={tab === 'guide'}
          className={`vb-btn ${tab === 'guide' ? 'vb-btn-primary' : ''}`}
          onClick={() => setTab('guide')}
        >
          <BookOpen size={13} /> Vocal Production Guide
        </button>
      </div>

      {tab === 'shortcuts' ? (
        <div className="vb-scroll" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 11, color: 'var(--vb-text-muted)' }}>
            Click a field and press any key combo to bind (Esc cancels, Backspace clears).
          </div>
          {conflicts.length > 0 && (
            <div
              role="alert"
              style={{
                padding: '5px 8px',
                borderRadius: 8,
                border: '1px solid var(--vb-danger)',
                background: 'var(--vb-surface-muted)',
                color: 'var(--vb-danger)',
                fontSize: 11,
                fontWeight: 600
              }}
            >
              Shortcut conflict detected: {conflicts.join(' | ')}
            </div>
          )}
          {wsSnap.shortcuts.map((s) => {
            const norm = normalizeShortcutString(s.keys).toLowerCase();
            const isConflicting = Boolean(norm) && (keyCounts.get(norm) ?? 0) > 1;
            const isCapturing = capturingId === s.id;
            return (
              <div
                key={s.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                  padding: '2px 0'
                }}
              >
                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {s.label}
                </span>
                <input
                  className="vb-input"
                  readOnly
                  data-vb-shortcut-capture="true"
                  aria-label={`Keyboard shortcut for ${s.label}`}
                  placeholder={isCapturing ? 'Press keys...' : 'Unbound'}
                  value={isCapturing ? 'Press keys...' : s.keys}
                  onFocus={() => setCapturingId(s.id)}
                  onBlur={() => setCapturingId((curr) => (curr === s.id ? null : curr))}
                  onKeyDown={(e) => {
                    if (e.key === 'Tab') return;
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
                      setCapturingId(null);
                      e.currentTarget.blur();
                      return;
                    }
                    if (
                      (e.key === 'Backspace' || e.key === 'Delete') &&
                      !e.ctrlKey &&
                      !e.altKey &&
                      !e.shiftKey &&
                      !e.metaKey
                    ) {
                      workspaceStore.updateShortcut(s.id, '');
                      setCapturingId(null);
                      return;
                    }
                    const combo = eventToShortcutString(e.nativeEvent);
                    if (combo) {
                      workspaceStore.updateShortcut(s.id, combo);
                      setCapturingId(null);
                      e.currentTarget.blur();
                    }
                  }}
                  style={{
                    width: 132,
                    flexShrink: 0,
                    textAlign: 'center',
                    fontFamily: 'Consolas, monospace',
                    cursor: 'pointer',
                    borderColor: isConflicting
                      ? 'var(--vb-danger)'
                      : isCapturing
                      ? 'var(--vb-accent-primary)'
                      : undefined
                  }}
                />
              </div>
            );
          })}
          <button
            className="vb-btn"
            style={{ alignSelf: 'flex-start', marginTop: 2 }}
            onClick={() => workspaceStore.resetShortcuts()}
          >
            <RotateCcw size={12} /> Reset Defaults
          </button>
        </div>
      ) : (
        <div className="vb-scroll" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {AUDIO_CONCEPTS.map((c) => (
            <div
              key={c.term}
              style={{
                padding: 8,
                borderRadius: 10,
                background: 'var(--vb-surface-muted)',
                border: '1px solid var(--vb-border)'
              }}
            >
              <strong>{c.term}</strong>
              <div style={{ fontSize: 11.5, color: 'var(--vb-text-secondary)', marginTop: 2 }}>{c.desc}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
