import React, { useEffect, useState } from 'react';
import { Bot, CheckCircle2, Play, Send, Trash2 } from 'lucide-react';
import type { WidgetProps } from '../workspace/widgetRegistry';
import type { WidgetTypeId } from '../../shared/workspaceTypes';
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
    | 'analyze_mix';
  label: string;
  presetId?: string;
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

export const AiProducerWidget: React.FC<WidgetProps> = () => {
  const [projSnap, setProjSnap] = useState(() => projectStore.getSnapshot());
  const [turns, setTurns] = useState<ProducerTurn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [appliedNote, setAppliedNote] = useState<string | null>(null);

  useEffect(() => projectStore.subscribe(setProjSnap), []);

  const executeAction = async (act: ProducerAction) => {
    setAppliedNote(null);
    const trackId = projSnap.selectedTrackId ?? projSnap.project.tracks[0]?.id ?? 1;

    if (act.type === 'apply_vocal_preset' && act.presetId) {
      const preset = VOCAL_PRESETS.find((p) => p.id === act.presetId);
      if (preset) {
        projectStore.updateTrackEffects(trackId, JSON.parse(JSON.stringify(preset.effects)), true);
        setAppliedNote(`Applied '${preset.name}' to track #${trackId}.`);
      }
    } else if (act.type === 'apply_mastering_preset' && act.presetId) {
      projectStore.applyMasteringPreset(act.presetId);
      setAppliedNote(`Applied mastering preset '${act.presetId}'.`);
    } else if (act.type === 'set_tempo_and_key') {
      projectStore.setTransportSettings({
        tempoBpm: act.tempoBpm ?? projSnap.project.tempoBpm,
        musicalKey: act.musicalKey ?? projSnap.project.musicalKey
      });
      setAppliedNote(`Updated song to ${act.tempoBpm} BPM · ${act.musicalKey}.`);
    } else if (act.type === 'add_track') {
      const newId = projectStore.addTrack(act.name || 'New Layer', act.role || 'harmony');
      setAppliedNote(`Created track '${act.name}' (#${newId}).`);
    } else if (act.type === 'open_widget' && act.widgetType) {
      workspaceStore.openOrFocusWidget(act.widgetType);
      setAppliedNote(`Focused '${act.widgetType}'.`);
    } else if (act.type === 'analyze_mix') {
      workspaceStore.openOrFocusWidget('song_analyzer');
      if (window.vbApi) {
        try {
          const diag = (await window.vbApi.engineCall('audio.measureMixLoudness')) as {
            integratedLufs: number;
            warnings: string[];
          };
          setAppliedNote(`Mix Loudness: ${diag.integratedLufs.toFixed(1)} LUFS · ${diag.warnings.length} warnings.`);
        } catch (e) {
          setAppliedNote(e instanceof Error ? e.message : 'Load audio first to measure mix.');
        }
      }
    }
  };

  const sendMessage = async () => {
    if (!window.vbApi || !input.trim()) return;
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
          selectedTrackId: projSnap.selectedTrackId,
          tracks: projSnap.project.tracks.map((t) => ({ id: t.id, name: t.name, role: t.role }))
        }
      })) as { reply: string; actions: ProducerAction[]; lyrics_draft?: string | null };

      setTurns((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: res.reply,
          actions: res.actions,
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
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 5 }}>
          <Bot size={14} style={{ color: 'var(--vb-accent-primary)' }} /> Conversational AI Producer
        </span>
        <button className="vb-btn" onClick={() => void clearChat()} title="Clear producer history">
          <Trash2 size={12} /> Clear
        </button>
      </div>

      <div className="vb-scroll" style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {turns.length === 0 && (
          <div style={{ fontSize: 11.5, color: 'var(--vb-text-secondary)', padding: 6 }}>
            Ask me to configure your session, suggest vocal chains, fix mix hum, or brainstorm lyrics:
            <div style={{ marginTop: 4, fontStyle: 'italic' }}>
              "Set 128 BPM A minor, pop vocals, streaming master, and add harmonies"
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
            <div>{turn.content}</div>
            {turn.lyrics_draft && (
              <pre
                style={{
                  margin: 0,
                  padding: 6,
                  borderRadius: 8,
                  background: 'var(--vb-timeline-bg)',
                  fontSize: 11,
                  whiteSpace: 'pre-wrap'
                }}
              >
                {turn.lyrics_draft}
              </pre>
            )}
            {turn.actions && turn.actions.length > 0 && (
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                {turn.actions.map((act, aIdx) => (
                  <button
                    key={aIdx}
                    className="vb-btn vb-btn-primary"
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
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: 'var(--vb-success)' }}>
          <CheckCircle2 size={13} /> {appliedNote}
        </div>
      )}

      <div style={{ display: 'flex', gap: 6 }}>
        <input
          className="vb-input"
          placeholder="Tell your producer what you want..."
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void sendMessage();
          }}
          style={{ flex: 1 }}
        />
        <button className="vb-btn vb-btn-primary" disabled={busy || !input.trim()} onClick={() => void sendMessage()}>
          <Send size={13} /> Ask
        </button>
      </div>
    </div>
  );
};
