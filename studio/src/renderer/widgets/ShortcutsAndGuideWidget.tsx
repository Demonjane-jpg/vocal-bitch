import React, { useEffect, useState } from 'react';
import { BookOpen, Keyboard, RotateCcw } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { findShortcutConflicts, workspaceStore } from '../stores/workspaceStore';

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

  useEffect(() => workspaceStore.subscribe(setWsSnap), []);
  const conflicts = findShortcutConflicts(wsSnap.shortcuts);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', fontSize: 12 }}>
      <div style={{ display: 'flex', gap: 6 }}>
        <button className={`vb-btn ${tab === 'shortcuts' ? 'vb-btn-primary' : ''}`} onClick={() => setTab('shortcuts')}>
          <Keyboard size={13} /> Keyboard Shortcuts
        </button>
        <button className={`vb-btn ${tab === 'guide' ? 'vb-btn-primary' : ''}`} onClick={() => setTab('guide')}>
          <BookOpen size={13} /> Vocal Production Guide
        </button>
      </div>

      {tab === 'shortcuts' ? (
        <div className="vb-scroll" style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {conflicts.length > 0 && (
            <div style={{ color: 'var(--vb-warning)', fontSize: 11 }}>
              Shortcut conflict detected: {conflicts.join(' | ')}
            </div>
          )}
          {wsSnap.shortcuts.map((s) => (
            <div key={s.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span>{s.label}</span>
              <input
                className="vb-input"
                value={s.keys}
                onChange={(e) => workspaceStore.updateShortcut(s.id, e.target.value)}
                style={{ width: 120, textAlign: 'center', fontFamily: 'Consolas, monospace' }}
              />
            </div>
          ))}
          <button className="vb-btn" style={{ alignSelf: 'flex-start' }} onClick={() => workspaceStore.resetShortcuts()}>
            <RotateCcw size={12} /> Reset Defaults
          </button>
        </div>
      ) : (
        <div className="vb-scroll" style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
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
