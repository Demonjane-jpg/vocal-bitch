import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BarChart2, Clock, Download, History, Plus, Sparkles, Trash2, Wand2 } from 'lucide-react';
import type { LyricSection, SongSectionType } from '../../shared/projectTypes';
import type { EngineTelemetryPayload } from '../../shared/ipcTypes';
import type { WidgetProps } from '../workspace/widgetRegistry';
import { projectStore } from '../stores/projectStore';
import { telemetryStore } from '../stores/telemetryStore';

function countSyllables(line: string): number {
  const words = line.toLowerCase().match(/[a-z\u00C0-\u024F']+/g);
  if (!words) return 0;
  let total = 0;
  for (const w of words) {
    const letters = w.replace(/[^a-z\u00C0-\u024F]/g, '');
    if (!letters) continue; // skip bare apostrophes
    const clean = letters.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '');
    const m = clean.match(/[aeiouy\u00E0-\u00FF]+/g);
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

/**
 * Formats sections into standard LRC using integer centiseconds so 59.996s
 * rolls cleanly over to `[01:00.00]` instead of `[00:60.00]`, and clamps negatives to `[00:00.00]`.
 */
export function formatLyricsAsLrc(sections: LyricSection[], title: string): string {
  const out = [`[ti:${title}]`];
  for (const sec of sections) {
    out.push(`[${sec.title}]`);
    for (const ln of sec.lines) {
      if (ln.timestampSec != null && Number.isFinite(ln.timestampSec)) {
        const totalCs = Math.max(0, Math.round(ln.timestampSec * 100));
        const mm = String(Math.floor(totalCs / 6000)).padStart(2, '0');
        const remCs = totalCs % 6000;
        const ss = String(Math.floor(remCs / 100)).padStart(2, '0');
        const cs = String(remCs % 100).padStart(2, '0');
        out.push(`[${mm}:${ss}.${cs}]${ln.text}`);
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
  const [showDrafts, setShowDrafts] = useState(false);
  const [showAiWriter, setShowAiWriter] = useState(false);
  const [aiTopic, setAiTopic] = useState('');
  const [aiGenre, setAiGenre] = useState('Modern Pop');
  const [aiMood, setAiMood] = useState('emotional, anthemic');
  const [aiWriting, setAiWriting] = useState(false);
  const [rhymeInput, setRhymeInput] = useState('');
  const [newSectionType, setNewSectionType] = useState<SongSectionType>('verse');
  const [status, setStatus] = useState<{ text: string; isError: boolean } | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const uidRef = useRef(1);

  const nextId = (prefix: string) =>
    `${prefix}_${Date.now().toString(36)}_${uidRef.current++}_${Math.random().toString(36).slice(2, 5)}`;

  useEffect(() => projectStore.subscribe(setProjSnap), []);
  useEffect(() => telemetryStore.subscribe(setTelemetry), []);

  const lyrics = projSnap.project.lyrics;
  const currentSec =
    telemetry.playheadSamples / Math.max(1, telemetry.sampleRate || projSnap.project.sampleRate || 48000);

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

  const updateSections = (sections: LyricSection[], recordUndo = true) => {
    projectStore.updateLyrics({ ...lyrics, sections }, recordUndo);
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
    updateSections(
      [
        ...lyrics.sections,
        {
          id: nextId('sec'),
          type: newSectionType,
          title: `${labelMap[newSectionType]} ${count}`,
          lines: [{ id: nextId('ln'), text: '' }]
        }
      ],
      true
    );
  };

  const deleteSection = (sIdx: number) => {
    const next = lyrics.sections.filter((_, i) => i !== sIdx);
    updateSections(next, true);
  };

  const deleteLine = (sIdx: number, lIdx: number) => {
    const next = structuredClone(lyrics.sections);
    if (next[sIdx].lines.length <= 1) {
      next[sIdx].lines[0] = { ...next[sIdx].lines[0], text: '', timestampSec: undefined };
    } else {
      next[sIdx].lines.splice(lIdx, 1);
    }
    updateSections(next, true);
  };

  const saveVersionSnapshot = () => {
    projectStore.updateLyrics(
      {
        ...lyrics,
        versions: [
          ...lyrics.versions,
          {
            id: nextId('lver'),
            name: `Draft ${lyrics.versions.length + 1} (${new Date().toLocaleTimeString()})`,
            savedAt: new Date().toISOString(),
            sections: structuredClone(lyrics.sections)
          }
        ]
      },
      true
    );
    setStatus({ text: `Saved Draft ${lyrics.versions.length + 1}.`, isError: false });
  };

  const restoreDraft = (draftId: string) => {
    const draft = lyrics.versions.find((v) => v.id === draftId);
    if (!draft) return;
    if (!window.confirm(`Restore '${draft.name}'? (Undoable with Ctrl+Z)`)) return;
    projectStore.updateLyrics({ ...lyrics, sections: structuredClone(draft.sections) }, true);
    setStatus({ text: `Restored '${draft.name}'.`, isError: false });
  };

  const deleteDraft = (draftId: string) => {
    projectStore.updateLyrics(
      { ...lyrics, versions: lyrics.versions.filter((v) => v.id !== draftId) },
      true
    );
  };

  const exportLrc = async () => {
    if (!window.vbApi) return;
    setStatus(null);
    try {
      const text = formatLyricsAsLrc(lyrics.sections, projSnap.project.songTitle || projSnap.project.name);
      const saved = await window.vbApi.saveTextDialog(`${projSnap.project.name || 'song'}_lyrics.lrc`, text, [
        { name: 'Synchronized Lyrics (LRC)', extensions: ['lrc'] },
        { name: 'Plain Text', extensions: ['txt'] }
      ]);
      if (saved) setStatus({ text: `Exported LRC to ${saved}`, isError: false });
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'LRC export failed.', isError: true });
    }
  };

  const runLyricAnalysis = async () => {
    if (!window.vbApi || analyzing) return;
    const text = formatLyricsAsLrc(lyrics.sections, projSnap.project.songTitle || projSnap.project.name);
    setAnalyzing(true);
    setStatus(null);
    try {
      const res = (await window.vbApi.aiRequest('POST', '/lyrics/analyze', { lyrics: text })) as {
        line_count?: number;
        total_syllables?: number;
        total_words?: number;
        performance_tags?: string[];
        section_tags?: string[];
        lines?: { syllable_count?: number; text?: string }[];
      };
      const linesArr = Array.isArray(res?.lines) ? res.lines : [];
      const linesN = res?.line_count ?? linesArr.length;
      const sylN =
        res?.total_syllables ??
        linesArr.reduce((sum, l) => sum + (Number.isFinite(l.syllable_count) ? l.syllable_count! : 0), 0);
      const wordsN =
        res?.total_words ??
        linesArr.reduce((sum, l) => sum + ((l.text || '').trim() ? (l.text || '').trim().split(/\s+/).length : 0), 0);
      const tags = Array.isArray(res?.performance_tags)
        ? res.performance_tags.length
        : Array.isArray(res?.section_tags)
        ? res.section_tags.length
        : 0;
      setStatus({
        text: `Lyric analysis: ${linesN} lines · ${wordsN} words · ${sylN} syllables · ${tags} tag(s).`,
        isError: false
      });
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'AI worker offline for analysis.', isError: true });
    } finally {
      setAnalyzing(false);
    }
  };

  const generateAiLyrics = async () => {
    if (!window.vbApi || !aiTopic.trim() || aiWriting) return;
    setAiWriting(true);
    setStatus({ text: 'Writing custom lyrics with local AI (Qwen 2.5)...', isError: false });
    try {
      const existing = lyrics.sections
        .flatMap((s) => s.lines.map((l) => l.text.trim()))
        .filter(Boolean)
        .join('\n');
      const res = (await window.vbApi.aiRequest('POST', '/lyrics/generate', {
        topic: aiTopic.trim(),
        genre: aiGenre,
        mood: aiMood,
        tempo_bpm: projSnap.project.tempoBpm || 120,
        musical_key: projSnap.project.musicalKey || 'A Minor',
        existing_lyrics: existing
      })) as { lyrics?: string; engine?: string; note?: string };
      const raw = (res?.lyrics || '').trim();
      if (!raw) throw new Error('AI returned empty lyrics.');

      const parsedSections: LyricSection[] = [];
      let curSec: LyricSection | null = null;
      const inferType = (title: string): SongSectionType => {
        const lo = title.toLowerCase();
        if (lo.includes('pre-chorus') || lo.includes('pre chorus')) return 'pre_chorus';
        if (lo.includes('post-chorus')) return 'post_chorus';
        if (lo.includes('chorus') || lo.includes('hook')) return 'chorus';
        if (lo.includes('bridge')) return 'bridge';
        if (lo.includes('intro')) return 'intro';
        if (lo.includes('outro')) return 'outro';
        if (lo.includes('breakdown')) return 'breakdown';
        if (lo.includes('verse')) return 'verse';
        return 'custom';
      };

      for (const rawLine of raw.split(/\r?\n/)) {
        const ln = rawLine.trim();
        if (!ln) continue;
        const hdr = /^\[([^\]]+)\]$/.exec(ln);
        if (hdr) {
          const title = hdr[1].trim();
          curSec = { id: nextId('sec'), type: inferType(title), title, lines: [] };
          parsedSections.push(curSec);
        } else {
          if (!curSec) {
            curSec = { id: nextId('sec'), type: 'verse', title: 'Verse 1', lines: [] };
            parsedSections.push(curSec);
          }
          curSec.lines.push({ id: nextId('ln'), text: ln });
        }
      }
      const nonEmpty = parsedSections.filter((s) => s.lines.length > 0);
      if (nonEmpty.length > 0) {
        const hasExistingText = lyrics.sections.some((s) => s.lines.some((l) => l.text.trim().length > 0));
        updateSections(hasExistingText ? [...lyrics.sections, ...nonEmpty] : nonEmpty, true);
        setShowAiWriter(false);
        setStatus({
          text: res.note || `Added ${nonEmpty.length} section(s) via ${res.engine || 'local AI'} (Ctrl+Z to undo).`,
          isError: false
        });
      }
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : 'AI lyric generation failed.', isError: true });
    } finally {
      setAiWriting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', fontSize: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
        <select
          aria-label="New lyric section type"
          className="vb-select"
          value={newSectionType}
          onChange={(e) => setNewSectionType(e.target.value as SongSectionType)}
        >
          <option value="intro">Intro</option>
          <option value="verse">Verse</option>
          <option value="pre_chorus">Pre-Chorus</option>
          <option value="chorus">Chorus</option>
          <option value="post_chorus">Post-Chorus</option>
          <option value="bridge">Bridge</option>
          <option value="breakdown">Breakdown</option>
          <option value="outro">Outro</option>
          <option value="custom">Custom</option>
        </select>
        <button className="vb-btn" onClick={addSection}>
          <Plus size={12} /> Section
        </button>

        <button
          className={`vb-btn ${showAiWriter ? 'vb-btn-primary' : ''}`}
          onClick={() => setShowAiWriter((v) => !v)}
          title="Write original verses, chorus, and bridge locally with Qwen 2.5 AI"
        >
          <Wand2 size={12} /> AI Write
        </button>

        <button
          className={`vb-btn ${teleprompter ? 'vb-btn-primary' : ''}`}
          onClick={() => setTeleprompter((v) => !v)}
        >
          {teleprompter ? 'Edit' : 'Stage View'}
        </button>

        <button className="vb-btn" onClick={saveVersionSnapshot} title="Save a lyric version snapshot">
          Save Draft
        </button>

        <button
          className={`vb-btn ${showDrafts ? 'vb-btn-primary' : ''}`}
          onClick={() => setShowDrafts((v) => !v)}
          title="View / restore saved lyric drafts"
        >
          <History size={12} /> Drafts ({lyrics.versions.length})
        </button>

        <button className="vb-btn" onClick={() => void exportLrc()} title="Export synchronized .lrc">
          <Download size={12} /> LRC
        </button>

        {complexity !== 'simple' && (
          <button
            className="vb-btn"
            disabled={analyzing}
            onClick={() => void runLyricAnalysis()}
            title="Analyze syllables, meter, and tags via AI worker"
          >
            <BarChart2 size={12} /> {analyzing ? '...' : 'Analyze'}
          </button>
        )}
      </div>

      {status && (
        <div
          style={{
            fontSize: 11,
            color: status.isError ? 'var(--vb-danger)' : 'var(--vb-success)',
            wordBreak: 'break-word'
          }}
        >
          {status.text}
        </div>
      )}

      {showAiWriter && !teleprompter && (
        <div
          style={{
            padding: 8,
            borderRadius: 10,
            background: 'var(--vb-surface-elevated)',
            border: '1px solid var(--vb-border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
            fontSize: 11.5
          }}
        >
          <strong>AI Lyricist (Local Qwen 2.5)</strong>
          <input
            className="vb-input"
            placeholder="Song topic / story (e.g. driving alone at 2am after a breakup)..."
            value={aiTopic}
            onChange={(e) => setAiTopic(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && aiTopic.trim() && !aiWriting) {
                e.preventDefault();
                void generateAiLyrics();
              }
            }}
          />
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            <input
              className="vb-input"
              placeholder="Genre"
              value={aiGenre}
              onChange={(e) => setAiGenre(e.target.value)}
              style={{ flex: 1, minWidth: 100 }}
            />
            <input
              className="vb-input"
              placeholder="Mood"
              value={aiMood}
              onChange={(e) => setAiMood(e.target.value)}
              style={{ flex: 1, minWidth: 110 }}
            />
            <button
              className="vb-btn vb-btn-primary"
              disabled={aiWriting || !aiTopic.trim()}
              onClick={() => void generateAiLyrics()}
            >
              <Sparkles size={12} /> {aiWriting ? 'Writing...' : 'Generate'}
            </button>
          </div>
        </div>
      )}

      {showDrafts && (
        <div
          style={{
            padding: 7,
            borderRadius: 10,
            background: 'var(--vb-surface-elevated)',
            border: '1px solid var(--vb-border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            fontSize: 11
          }}
        >
          <strong>Saved Drafts</strong>
          {lyrics.versions.length === 0 ? (
            <span style={{ color: 'var(--vb-text-muted)' }}>No drafts saved yet.</span>
          ) : (
            lyrics.versions.map((ver) => (
              <div key={ver.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ver.name}</span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button className="vb-btn" style={{ padding: '1px 6px', fontSize: 10.5 }} onClick={() => restoreDraft(ver.id)}>
                    Restore
                  </button>
                  <button className="vb-btn-icon" onClick={() => deleteDraft(ver.id)} title="Delete draft">
                    <Trash2 size={11} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {complexity !== 'simple' && !teleprompter && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <Sparkles size={13} style={{ color: 'var(--vb-accent-primary)' }} />
          <input
            className="vb-input"
            placeholder="Rhyme finder (type a word)..."
            value={rhymeInput}
            onChange={(e) => setRhymeInput(e.target.value)}
            style={{ width: 170 }}
          />
          {rhymeMatches.length > 0 && (
            <span className="vb-selectable" style={{ fontSize: 11, color: 'var(--vb-text-secondary)' }}>
              {rhymeMatches.join(', ')}
            </span>
          )}
        </div>
      )}

      <div className="vb-scroll" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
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
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <span style={{ fontWeight: 800, color: 'var(--vb-accent-primary)', fontSize: teleprompter ? 14 : 12 }}>
                [{sec.title}]
              </span>
              {!teleprompter && lyrics.sections.length > 1 && (
                <button
                  className="vb-btn-icon"
                  title={`Delete ${sec.title}`}
                  onClick={() => deleteSection(sIdx)}
                >
                  <Trash2 size={11} />
                </button>
              )}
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
                      color: isActive ? 'var(--vb-on-accent-text)' : 'var(--vb-text-primary)'
                    }}
                  >
                    {ln.text || '...'}
                  </div>
                );
              }
              return (
                <div key={ln.id} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <input
                    className="vb-input"
                    placeholder="Write lyric line..."
                    value={ln.text}
                    onFocus={() => projectStore.pushUndoCheckpoint()}
                    onChange={(e) => {
                      const next = structuredClone(lyrics.sections);
                      next[sIdx].lines[lIdx].text = e.target.value;
                      updateSections(next, false);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const next = structuredClone(lyrics.sections);
                        next[sIdx].lines.splice(lIdx + 1, 0, {
                          id: nextId('ln'),
                          text: ''
                        });
                        updateSections(next, true);
                      }
                    }}
                    style={{
                      flex: 1,
                      borderColor: isActive ? 'var(--vb-accent-primary)' : undefined
                    }}
                  />
                  <span
                    title="Syllable count"
                    style={{ fontSize: 10, color: 'var(--vb-text-muted)', minWidth: 32, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}
                  >
                    {countSyllables(ln.text)} syl
                  </span>
                  <button
                    className="vb-btn-icon"
                    title="Stamp current playhead time to line"
                    onClick={() => {
                      const next = structuredClone(lyrics.sections);
                      next[sIdx].lines[lIdx].timestampSec = Number(currentSec.toFixed(2));
                      updateSections(next, true);
                    }}
                  >
                    <Clock size={11} />
                  </button>
                  {ln.timestampSec != null && Number.isFinite(ln.timestampSec) && (
                    <span style={{ fontSize: 10, fontFamily: 'Consolas, monospace', color: 'var(--vb-text-muted)' }}>
                      {ln.timestampSec.toFixed(1)}s
                    </span>
                  )}
                  <button
                    className="vb-btn-icon"
                    title="Remove line"
                    onClick={() => deleteLine(sIdx, lIdx)}
                  >
                    <Trash2 size={10} />
                  </button>
                </div>
              );
            })}

            {!teleprompter && (
              <button
                className="vb-btn"
                style={{ alignSelf: 'flex-start', padding: '2px 8px', fontSize: 11 }}
                onClick={() => {
                  const next = structuredClone(lyrics.sections);
                  next[sIdx].lines.push({ id: nextId('ln'), text: '' });
                  updateSections(next, true);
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
