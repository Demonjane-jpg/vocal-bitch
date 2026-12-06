import React, { useEffect, useRef, useState } from 'react';
import { Bot, CheckCircle2, FilePlus2, Play, Send, Trash2 } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import type { WidgetTypeId } from '../../shared/workspaceTypes';
import { MASTERING_PRESETS } from '../../shared/projectTypes';
import { VOCAL_PRESETS } from '../../shared/vocalPresets';
import { projectStore } from '../stores/projectStore';
import { workspaceStore } from '../stores/workspaceStore';

interface ProducerAction {
  type:
    | 'apply_vocal_preset'
    | 'apply_mastering_preset'
    | 'set_tempo_and_key'
    | 'add_track'
    | 'open_widget'
    | 'analyze_mix'
    | 'enhance_vocal';
  label: string;
  presetId?: string;
  mode?: string;
  tempoBpm?: number;
  musicalKey?: string;
  name?: string;
  role?: 'lead_vocal' | 'harmony' | 'backing_vocal' | 'instrumental' | 'ad_lib' | 'fx' | 'reference';
  widgetType?: WidgetTypeId;
}

interface ProducerTurn {
  role: 'user' | 'assistant';
  content: string;
  actions?: ProducerAction[];
  lyrics_draft?: string | null;
}

export const AiProducerWidget: React.FC<WidgetProps> = ({ linkedTrackId }) => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [turns, setTurns] = useState<ProducerTurn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [engineLabel, setEngineLabel] = useState<string>('');
  const [appliedNote, setAppliedNote] = useState<{ text: string; isError: boolean } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  // Hydrate persistent producer history & active LLM status on mount
  useEffect(() => {
    let cancelled = false;
    window.vbApi
      ?.aiRequest('GET', '/producer/history')
      .then((res) => {
        if (cancelled) return;
        const data = res as { history?: ProducerTurn[] };
        if (Array.isArray(data?.history)) {
          setTurns(data.history);
        }
      })
      .catch(() => undefined);
    window.vbApi
      ?.aiRequest('GET', '/producer/status')
      .then((res) => {
        if (cancelled) return;
        const st = res as { llm_installed?: boolean; engine?: string };
        setEngineLabel(st?.llm_installed ? 'Qwen 2.5 3B LLM' : 'Rule Planner');
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns]);

  const activeTrack =
    (linkedTrackId != null ? projSnap.project.tracks.find((t) => t.id === linkedTrackId) : undefined) ??
    projSnap.project.tracks.find((t) => t.id === projSnap.selectedTrackId) ??
    projSnap.project.tracks[0];

  const insertLyricsDraft = (draft: string) => {
    const rawLines = draft
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (rawLines.length === 0) return;
    const base = projSnap.project.lyrics;
    const tag = Date.now().toString(36);
    const newSec = {
      id: `sec_ai_${tag}`,
      type: 'custom' as const,
      title: 'AI Producer Draft',
      lines: rawLines.map((text, idx) => ({ id: `ln_ai_${tag}_${idx}`, text }))
    };
    projectStore.updateLyrics({ ...base, sections: [...base.sections, newSec] }, true);
    setAppliedNote({ text: `Inserted ${rawLines.length} lines into Lyrics Widget.`, isError: false });
    workspaceStore.openOrFocusWidget('lyrics');
  };

  const executeAction = async (act: ProducerAction) => {
    if (actionBusy) return;
    setAppliedNote(null);

    if (act.type === 'apply_vocal_preset' && act.presetId) {
      if (!activeTrack) {
        setAppliedNote({ text: 'Add or select a track first before applying a vocal preset.', isError: true });
        return;
      }
      const preset = VOCAL_PRESETS.find((p) => p.id === act.presetId);
      if (!preset) {
        setAppliedNote({ text: `Unknown vocal preset '${act.presetId}'.`, isError: true });
        return;
      }
      projectStore.updateTrackEffects(activeTrack.id, JSON.parse(JSON.stringify(preset.effects)), true);
      setAppliedNote({ text: `Applied '${preset.name}' to '${activeTrack.name}'.`, isError: false });
    } else if (act.type === 'apply_mastering_preset' && act.presetId) {
      const mp = MASTERING_PRESETS.find((p) => p.id === act.presetId);
      if (!mp) {
        setAppliedNote({ text: `Unknown mastering preset '${act.presetId}'.`, isError: true });
        return;
      }
      projectStore.applyMasteringPreset(act.presetId);
      setAppliedNote({ text: `Applied mastering preset '${mp.name}'.`, isError: false });
    } else if (act.type === 'set_tempo_and_key') {
      const nextBpm =
        act.tempoBpm != null && Number.isFinite(act.tempoBpm)
          ? Math.max(20, Math.min(999, act.tempoBpm))
          : projSnap.project.tempoBpm;
      const nextKey = act.musicalKey?.trim() ? act.musicalKey.trim() : projSnap.project.musicalKey;
      projectStore.setTransportSettings({ tempoBpm: nextBpm, musicalKey: nextKey }, true);
      setAppliedNote({ text: `Updated song to ${nextBpm} BPM · ${nextKey}.`, isError: false });
    } else if (act.type === 'add_track') {
      const trackName = act.name?.trim() || 'New Layer';
      const newId = projectStore.addTrack(trackName, act.role || 'harmony');
      setAppliedNote({ text: `Created track '${trackName}' (#${newId}).`, isError: false });
    } else if (act.type === 'open_widget' && act.widgetType) {
      workspaceStore.openOrFocusWidget(act.widgetType);
      setAppliedNote({ text: `Focused '${act.widgetType}'.`, isError: false });
    } else if (act.type === 'enhance_vocal') {
      const clip = activeTrack?.clips.find((c) => c.id === projSnap.selectedClipId) ?? activeTrack?.clips[0];
      const asset = clip ? projSnap.project.assets[clip.sourceId] : undefined;
      if (!window.vbApi || !activeTrack || !clip || !asset?.absolutePath) {
        workspaceStore.openOrFocusWidget('effects_rack');
        setAppliedNote({ text: 'Select a recorded vocal clip on the timeline first.', isError: true });
        return;
      }
      setActionBusy(true);
      setAppliedNote({ text: 'Restoring & leveling vocal to 48 kHz...', isError: false });
      try {
        const snap = projectStore.getSnapshot();
        const target = window.vbApi.prepareDerivedAudioPath
          ? await window.vbApi.prepareDerivedAudioPath(snap.projectDir, 'renders', `${activeTrack.name}_ai_restored`, 'wav')
          : await window.vbApi.prepareRecordingPath(snap.projectDir, `${activeTrack.name}_ai_restored`);
        const aiRes = (await window.vbApi.aiRequest('POST', '/audio/enhance-vocal', {
          input_wav_path: asset.absolutePath,
          output_path: target.filePath,
          mode: act.mode || 'auto',
          strength: 0.78,
          denoise: true
        })) as { accepted?: boolean; output_path?: string; note?: string; message?: string };
        if (!aiRes?.accepted || !aiRes.output_path) {
          throw new Error(aiRes?.message || 'AI vocal enhancement failed.');
        }
        const loaded = (await window.vbApi.engineCall('audio.loadSource', {
          sourceId: target.sourceId,
          filePath: aiRes.output_path
        })) as { frameCount?: number; originalSampleRate?: number } | null;
        projectStore.updateClip(activeTrack.id, clip.id, { muted: true }, true);
        projectStore.addAssetAndClip(
          activeTrack.id,
          {
            sourceId: target.sourceId,
            name: `${clip.name} (AI Restored 48k)`,
            relativePath: target.relativePath,
            absolutePath: aiRes.output_path,
            sampleRate: snap.project.sampleRate || 48000,
            originalSampleRate: loaded?.originalSampleRate || 48000,
            frameCount: Math.max(1, Math.round(loaded?.frameCount || asset.frameCount)),
            isOriginalRecording: false,
            createdAt: new Date().toISOString()
          },
          clip.timelineStartSamples,
          `${clip.name} (AI Restored 48k)`
        );
        setAppliedNote({ text: aiRes.note || 'AI restored vocal added (original muted & preserved).', isError: false });
      } catch (e) {
        setAppliedNote({ text: e instanceof Error ? e.message : 'Vocal enhance failed.', isError: true });
      } finally {
        setActionBusy(false);
      }
    } else if (act.type === 'analyze_mix') {
      workspaceStore.openOrFocusWidget('song_analyzer');
      if (window.vbApi) {
        setActionBusy(true);
        try {
          const diag = (await window.vbApi.engineCall('audio.measureMixLoudness')) as {
            integratedLufs?: number;
            warnings?: string[];
          };
          const lufs = Number.isFinite(diag?.integratedLufs) ? diag.integratedLufs!.toFixed(1) : 'n/a';
          const warnCount = Array.isArray(diag?.warnings) ? diag.warnings.length : 0;
          setAppliedNote({ text: `Mix Loudness: ${lufs} LUFS · ${warnCount} warning(s).`, isError: false });
        } catch (e) {
          setAppliedNote({
            text: e instanceof Error ? e.message : 'Load audio first to measure mix.',
            isError: true
          });
        } finally {
          setActionBusy(false);
        }
      }
    }
  };

  const sendMessage = async () => {
    if (!window.vbApi || busy || !input.trim()) return;
    const msg = input.trim();
    setInput('');
    setBusy(true);
    setTurns((prev) => [...prev, { role: 'user', content: msg }]);

    try {
      const res = (await window.vbApi.aiRequest('POST', '/producer/chat', {
        message: msg,
        project_context: {
          tempoBpm: projSnap.project.tempoBpm,
          musicalKey: projSnap.project.musicalKey,
          trackCount: projSnap.project.tracks.length,
          selectedTrackId: activeTrack?.id ?? null,
          tracks: projSnap.project.tracks.map((t) => ({ id: t.id, name: t.name, role: t.role }))
        }
      })) as { reply: string; engine?: string; actions?: ProducerAction[]; lyrics_draft?: string | null };
      if (res.engine) {
        setEngineLabel(res.engine === 'rule_planner' ? 'Rule Planner' : 'Qwen 2.5 3B LLM');
      }

      setTurns((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: res.reply || 'Done.',
          actions: Array.isArray(res.actions) ? res.actions : [],
          lyrics_draft: res.lyrics_draft
        }
      ]);
    } catch (e) {
      setTurns((prev) => [
        ...prev,
        { role: 'assistant', content: e instanceof Error ? e.message : 'AI Producer offline.' }
      ]);
    } finally {
      setBusy(false);
    }
  };

  const clearChat = async () => {
    setTurns([]);
    setAppliedNote(null);
    if (window.vbApi) {
      await window.vbApi.aiRequest('DELETE', '/producer/history').catch(() => undefined);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', fontSize: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
        <span style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
          <Bot size={14} style={{ color: 'var(--vb-accent-primary)', flexShrink: 0 }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            AI Producer {activeTrack ? `(${activeTrack.name})` : ''}
          </span>
          {engineLabel && (
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 600,
                padding: '1px 6px',
                borderRadius: 999,
                background: 'var(--vb-surface-muted)',
                border: '1px solid var(--vb-border)',
                color: engineLabel.includes('Qwen') ? 'var(--vb-success)' : 'var(--vb-text-muted)',
                flexShrink: 0
              }}
            >
              {engineLabel}
            </span>
          )}
        </span>
        <button className="vb-btn" disabled={busy} onClick={() => void clearChat()} title="Clear producer history">
          <Trash2 size={12} /> Clear
        </button>
      </div>

      <div ref={scrollRef} className="vb-scroll" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {turns.length === 0 && (
          <div style={{ fontSize: 11.5, color: 'var(--vb-text-secondary)', padding: 6 }}>
            Ask me to configure your session, suggest vocal chains, fix mix hum, or brainstorm lyrics:
            <div style={{ marginTop: 4, fontStyle: 'italic' }}>
              &ldquo;Set 128 BPM A minor, pop vocals, streaming master, and add harmonies&rdquo;
            </div>
          </div>
        )}

        {turns.map((turn, idx) => (
          <div
            key={idx}
            style={{
              padding: 8,
              borderRadius: 10,
              background: turn.role === 'user' ? 'var(--vb-surface-elevated)' : 'var(--vb-surface-muted)',
              border: '1px solid var(--vb-border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6
            }}
          >
            <div style={{ fontWeight: 700, fontSize: 10.5, color: 'var(--vb-accent-primary)' }}>
              {turn.role === 'user' ? 'You' : 'AI Producer'}
            </div>
            <div className="vb-selectable" style={{ wordBreak: 'break-word' }}>{turn.content}</div>
            {turn.lyrics_draft && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <pre
                  className="vb-selectable"
                  style={{
                    margin: 0,
                    padding: 6,
                    borderRadius: 8,
                    background: 'var(--vb-timeline-bg)',
                    fontSize: 11,
                    whiteSpace: 'pre-wrap',
                    fontFamily: 'inherit'
                  }}
                >
                  {turn.lyrics_draft}
                </pre>
                <button
                  className="vb-btn"
                  style={{ alignSelf: 'flex-start', fontSize: 10.5, padding: '2px 8px' }}
                  onClick={() => insertLyricsDraft(turn.lyrics_draft!)}
                >
                  <FilePlus2 size={11} /> Insert into Lyrics
                </button>
              </div>
            )}
            {turn.actions && turn.actions.length > 0 && (
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                {turn.actions.map((act, aIdx) => (
                  <button
                    key={aIdx}
                    className="vb-btn vb-btn-primary"
                    disabled={actionBusy}
                    style={{ fontSize: 11, padding: '3px 7px' }}
                    onClick={() => void executeAction(act)}
                  >
                    <Play size={10} /> {act.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      {appliedNote && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 5,
            fontSize: 11.5,
            color: appliedNote.isError ? 'var(--vb-danger)' : 'var(--vb-success)'
          }}
        >
          <CheckCircle2 size={13} style={{ flexShrink: 0 }} /> <span>{appliedNote.text}</span>
        </div>
      )}

      <div style={{ display: 'flex', gap: 6 }}>
        <input
          className="vb-input"
          placeholder="Tell your producer what you want..."
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !busy && input.trim()) {
              e.preventDefault();
              void sendMessage();
            }
          }}
          style={{ flex: 1 }}
        />
        <button className="vb-btn vb-btn-primary" disabled={busy || !input.trim()} onClick={() => void sendMessage()}>
          <Send size={13} /> {busy ? '...' : 'Ask'}
        </button>
      </div>
    </div>
  );
};
