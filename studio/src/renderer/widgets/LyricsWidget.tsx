import React, { useEffect, useMemo, useState } from 'react';
import { Clock, Download, Plus, Sparkles } from 'lucide-react';
import type { LyricSection, SongSectionType } from '../../shared/projectTypes';
import type { EngineTelemetryPayload } from '../../shared/ipcTypes';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';
import { telemetryStore } from '../stores/telemetryStore';

function countSyllables(line: string): number {
  const words = line.toLowerCase().match(/[a-z']+/g);
  if (!words) return 0;
  let total = 0;
  for (const w of words) {
    const clean = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '');
    const m = clean.match(/[aeiouy]{1,2}/g);
    total += m ? Math.max(1, m.length) : 1;
  }
  return total;
}

const COMMON_RHYME_BANK = [
  'night', 'light', 'bright', 'fight', 'sight', 'flight', 'tight', 'height',
  'fire', 'wire', 'higher', 'desire', 'choir', 'liar',
  'heart', 'apart', 'start', 'dark', 'spark', 'mark',
  'fall', 'call', 'wall', 'all', 'small', 'tall',
  'rain', 'pain', 'vein', 'chain', 'remain', 'stain', 'again',
  'ghost', 'most', 'coast', 'lost', 'crossed',
  'sky', 'fly', 'high', 'cry', 'lie', 'die', 'goodbye',
  'breath', 'death', 'left', 'rest', 'chest', 'confess',
  'mind', 'find', 'blind', 'behind', 'kind', 'rewind',
  'sound', 'ground', 'found', 'around', 'drown', 'crown',
  'voice', 'choice', 'noise',
  'dream', 'scream', 'seem', 'stream', 'beam',
  'gold', 'cold', 'hold', 'bold', 'told', 'soul', 'control',
  'shadow', 'echo', 'hollow', 'follow', 'tomorrow', 'sorrow'
];

export function findRhymeSuggestions(word: string): string[] {
  const w = word.trim().toLowerCase().replace(/[^a-z]/g, '');
  if (w.length < 2) return [];
  const tail3 = w.slice(-3);
  const tail2 = w.slice(-2);
  const exact = COMMON_RHYME_BANK.filter((c) => c !== w && c.endsWith(tail3));
  const near = COMMON_RHYME_BANK.filter((c) => c !== w && !exact.includes(c) && c.endsWith(tail2));
  return [...exact, ...near].slice(0, 12);
}

export function formatLyricsAsLrc(sections: LyricSection[], title: string): string {
  const out = [`[ti:${title}]`];
  for (const sec of sections) {
    out.push(`[${sec.title}]`);
    for (const ln of sec.lines) {
      if (ln.timestampSec != null) {
        const mm = String(Math.floor(ln.timestampSec / 60)).padStart(2, '0');
        const ss = (ln.timestampSec % 60).toFixed(2).padStart(5, '0');
        out.push(`[${mm}:${ss}]${ln.text}`);
      } else if (ln.text.trim()) {
        out.push(ln.text);
      }
    }
  }
  return out.join('\n');
}

export const LyricsWidget: React.FC<WidgetProps> = ({ complexity }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [telemetry, setTelemetry] = useState<EngineTelemetryPayload>(() => telemetryStore.get());
  const [teleprompter, setTeleprompter] = useState(false);
  const [rhymeInput, setRhymeInput] = useState('');
  const [newSectionType, setNewSectionType] = useState<SongSectionType>('verse');

  useEffect(() => projectStore.subscribe(setProjSnap), []);
  useEffect(() => telemetryStore.subscribe(setTelemetry), []);

  const lyrics = projSnap.project.lyrics;
  const currentSec = telemetry.playheadSamples / Math.max(1, telemetry.sampleRate || projSnap.project.sampleRate);

  const activeLineId = useMemo(() => {
    let bestId: string | null = null;
    let bestTime = -1;
    for (const sec of lyrics.sections) {
      for (const ln of sec.lines) {
        if (ln.timestampSec != null && ln.timestampSec <= currentSec && ln.timestampSec > bestTime) {
          bestTime = ln.timestampSec;
          bestId = ln.id;
        }
      }
    }
    return bestId;
  }, [lyrics.sections, currentSec]);

  const rhymeMatches = useMemo(() => findRhymeSuggestions(rhymeInput), [rhymeInput]);

  const updateSections = (sections: LyricSection[]) => {
    projectStore.updateLyrics({ ...lyrics, sections }, true);
  };

  const addSection = () => {
    const labelMap: Record<SongSectionType, string> = {
      intro: 'Intro',
      verse: 'Verse',
      pre_chorus: 'Pre-Chorus',
      chorus: 'Chorus',
      post_chorus: 'Post-Chorus',
      bridge: 'Bridge',
      breakdown: 'Breakdown',
      outro: 'Outro',
      custom: 'Custom'
    };
    const count = lyrics.sections.filter((s) => s.type === newSectionType).length + 1;
    updateSections([
      ...lyrics.sections,
      {
        id: `sec_${Date.now().toString(36)}`,
        type: newSectionType,
        title: `${labelMap[newSectionType]} ${count}`,
        lines: [{ id: `ln_${Date.now().toString(36)}`, text: '' }]
      }
    ]);
  };

  const saveVersionSnapshot = () => {
    projectStore.updateLyrics(
      {
        ...lyrics,
        versions: [
          ...lyrics.versions,
          {
            id: `lver_${Date.now().toString(36)}`,
            name: `Draft ${lyrics.versions.length + 1} (${new Date().toLocaleTimeString()})`,
            savedAt: new Date().toISOString(),
            sections: structuredClone(lyrics.sections)
          }
        ]
      },
      true
    );
  };

  const exportLrc = async () => {
    if (!window.vbApi) return;
    const text = formatLyricsAsLrc(lyrics.sections, projSnap.project.songTitle || projSnap.project.name);
    await window.vbApi.saveTextDialog(`${projSnap.project.name}_lyrics.lrc`, text, [
      { name: 'Synchronized Lyrics (LRC)', extensions: ['lrc'] },
      { name: 'Plain Text', extensions: ['txt'] }
    ]);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', fontSize: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <select
          className="vb-select"
          value={newSectionType}
          onChange={(e) => setNewSectionType(e.target.value as SongSectionType)}
        >
          <option value="intro">Intro</option>
          <option value="verse">Verse</option>
          <option value="pre_chorus">Pre-Chorus</option>
          <option value="chorus">Chorus</option>
          <option value="bridge">Bridge</option>
          <option value="breakdown">Breakdown</option>
          <option value="outro">Outro</option>
        </select>
        <button className="vb-btn" onClick={addSection}>
          <Plus size={12} /> Section
        </button>

        <button
          className={`vb-btn ${teleprompter ? 'vb-btn-primary' : ''}`}
          onClick={() => setTeleprompter((v) => !v)}
        >
          {teleprompter ? 'Edit Mode' : 'Performance View'}
        </button>

        <button className="vb-btn" onClick={saveVersionSnapshot}>
          Save Draft ({lyrics.versions.length})
        </button>

        <button className="vb-btn" onClick={() => void exportLrc()}>
          <Download size={12} /> LRC
        </button>
      </div>

      {complexity !== 'simple' && !teleprompter && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <Sparkles size={13} style={{ color: 'var(--vb-accent-primary)' }} />
          <input
            className="vb-input"
            placeholder="Rhyme finder (type a word)..."
            value={rhymeInput}
            onChange={(e) => setRhymeInput(e.target.value)}
            style={{ width: 175 }}
          />
          {rhymeMatches.length > 0 && (
            <span style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>
              {rhymeMatches.join(', ')}
            </span>
          )}
        </div>
      )}

      <div className="vb-scroll" style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 10 }}>
        {lyrics.sections.map((sec, sIdx) => (
          <div
            key={sec.id}
            style={{
              padding: teleprompter ? 12 : 8,
              borderRadius: 12,
              background: 'var(--vb-surface-muted)',
              border: '1px solid var(--vb-border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6
            }}
          >
            <div style={{ fontWeight: 800, color: 'var(--vb-accent-primary)', fontSize: teleprompter ? 14 : 12 }}>
              [{sec.title}]
            </div>

            {sec.lines.map((ln, lIdx) => {
              const isActive = ln.id === activeLineId;
              if (teleprompter) {
                return (
                  <div
                    key={ln.id}
                    style={{
                      fontSize: 20,
                      fontWeight: isActive ? 800 : 500,
                      padding: '4px 8px',
                      borderRadius: 8,
                      background: isActive ? 'var(--vb-accent-gradient)' : 'transparent',
                      color: isActive ? '#ffffff' : 'var(--vb-text-primary)'
                    }}
                  >
                    {ln.text || '...'}
                  </div>
                );
              }
              return (
                <div key={ln.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input
                    className="vb-input"
                    placeholder="Write lyric line..."
                    value={ln.text}
                    onChange={(e) => {
                      const next = structuredClone(lyrics.sections);
                      next[sIdx].lines[lIdx].text = e.target.value;
                      updateSections(next);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const next = structuredClone(lyrics.sections);
                        next[sIdx].lines.splice(lIdx + 1, 0, {
                          id: `ln_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
                          text: ''
                        });
                        updateSections(next);
                      }
                    }}
                    style={{
                      flex: 1,
                      borderColor: isActive ? 'var(--vb-accent-primary)' : undefined
                    }}
                  />
                  <span style={{ fontSize: 10.5, color: 'var(--vb-text-muted)', width: 26, textAlign: 'right' }}>
                    {countSyllables(ln.text)}s
                  </span>
                  <button
                    className="vb-btn-icon"
                    title="Stamp current playhead time to line"
                    onClick={() => {
                      const next = structuredClone(lyrics.sections);
                      next[sIdx].lines[lIdx].timestampSec = Number(currentSec.toFixed(2));
                      updateSections(next);
                    }}
                  >
                    <Clock size={12} />
                  </button>
                  {ln.timestampSec != null && (
                    <span style={{ fontSize: 10.5, fontFamily: 'Consolas, monospace', color: 'var(--vb-text-muted)' }}>
                      {ln.timestampSec.toFixed(1)}s
                    </span>
                  )}
                </div>
              );
            })}

            {!teleprompter && (
              <button
                className="vb-btn"
                style={{ alignSelf: 'flex-start', padding: '2px 8px', fontSize: 11 }}
                onClick={() => {
                  const next = structuredClone(lyrics.sections);
                  next[sIdx].lines.push({
                    id: `ln_${Date.now().toString(36)}`,
                    text: ''
                  });
                  updateSections(next);
                }}
              >
                + Line
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};
