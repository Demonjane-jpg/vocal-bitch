import React from 'react';
import {
  Activity,
  AudioWaveform,
  BookOpen,
  Bot,
  Brush,
  Cpu,
  Download,
  FileText,
  Film,
  FolderArchive,
  HardDrive,
  Headphones,
  Layers,
  LayoutGrid,
  Mic,
  Music,
  Music2,
  Palette,
  Play,
  Radio,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Sparkles,
  Split,
  UserCheck,
  Users,
  Volume2,
  Wand2
} from 'lucide-react';
import type { WidgetComplexity, WidgetTypeId } from '../../shared/workspaceTypes';
import { RecordWidget } from '../widgets/RecordWidget';
import { TransportWidget } from '../widgets/TransportWidget';
import { TimelineWidget } from '../widgets/TimelineWidget';
import { MixerWidget } from '../widgets/MixerWidget';
import { MasterWidget } from '../widgets/MasterWidget';
import { MasteringWidget } from '../widgets/MasteringWidget';
import { EffectsRackWidget } from '../widgets/EffectsRackWidget';
import { StemSeparatorWidget } from '../widgets/StemSeparatorWidget';
import { SongAnalyzerWidget } from '../widgets/SongAnalyzerWidget';
import { AiRemixStudioWidget } from '../widgets/AiRemixStudioWidget';
import { TakeCompWidget } from '../widgets/TakeCompWidget';
import { LyricsWidget } from '../widgets/LyricsWidget';
import { AiGenerateWidget } from '../widgets/AiGenerateWidget';
import { AiProducerWidget } from '../widgets/AiProducerWidget';
import { LoraStudioWidget } from '../widgets/LoraStudioWidget';
import { VocalPracticeWidget } from '../widgets/VocalPracticeWidget';
import { ProjectTemplatesWidget } from '../widgets/ProjectTemplatesWidget';
import { MidiStudioWidget } from '../widgets/MidiStudioWidget';
import { SoundSpeechWidget } from '../widgets/SoundSpeechWidget';
import { LyricVisualsWidget } from '../widgets/LyricVisualsWidget';
import { LivePerformanceWidget } from '../widgets/LivePerformanceWidget';
import { ModelManagerWidget } from '../widgets/ModelManagerWidget';
import { PitchEditorWidget } from '../widgets/PitchEditorWidget';
import { HarmonyDoublerWidget } from '../widgets/HarmonyDoublerWidget';
import { ThemeCreatorWidget } from '../widgets/ThemeCreatorWidget';
import { ShortcutsAndGuideWidget } from '../widgets/ShortcutsAndGuideWidget';
import { VoiceProfileWidget } from '../widgets/VoiceProfileWidget';
import { AudioDeviceWidget } from '../widgets/AudioDeviceWidget';
import { ExportWidget } from '../widgets/ExportWidget';
import { WidgetLibraryWidget } from '../widgets/WidgetLibraryWidget';
import { WorkspaceSettingsWidget } from '../widgets/WorkspaceSettingsWidget';
import { SystemMonitorWidget } from '../widgets/SystemMonitorWidget';

export interface WidgetProps {
  widgetId: string;
  complexity: WidgetComplexity;
  linkedTrackId?: number | null;
}

export interface WidgetMeta {
  type: WidgetTypeId;
  title: string;
  category: 'Recording' | 'Editing' | 'Mixing' | 'Technical' | 'Workspace';
  description: string;
  icon: React.ReactNode;
  allowMultiple: boolean;
  defaultComplexity: WidgetComplexity;
  render: (props: WidgetProps) => React.ReactNode;
}

export const WIDGET_REGISTRY: Record<WidgetTypeId, WidgetMeta> = {
  record: {
    type: 'record',
    title: 'Record Vocals',
    category: 'Recording',
    description: 'Arm tracks, monitor live microphone levels, and record crash-safe WAV takes.',
    icon: <Mic size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <RecordWidget {...p} />
  },
  transport: {
    type: 'transport',
    title: 'Transport & Timing',
    category: 'Recording',
    description: 'Playback, loop, timecode, BPM, and metronome click controls.',
    icon: <Play size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <TransportWidget {...p} />
  },
  timeline: {
    type: 'timeline',
    title: 'Multitrack Timeline',
    category: 'Editing',
    description: 'High-resolution cached waveforms and non-destructive clip editing.',
    icon: <AudioWaveform size={14} />,
    allowMultiple: true,
    defaultComplexity: 'standard',
    render: (p) => <TimelineWidget {...p} />
  },
  mixer: {
    type: 'mixer',
    title: 'Mixer',
    category: 'Mixing',
    description: 'Channel faders, panning, mute/solo/arm, and live L/R peak/RMS metering.',
    icon: <Sliders size={14} />,
    allowMultiple: true,
    defaultComplexity: 'standard',
    render: (p) => <MixerWidget {...p} />
  },
  master: {
    type: 'master',
    title: 'Master Output',
    category: 'Mixing',
    description: 'Stereo master metering, clipping indicator, and master output gain.',
    icon: <Activity size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <MasterWidget {...p} />
  },
  mastering: {
    type: 'mastering',
    title: 'Mastering Suite & LUFS',
    category: 'Mixing',
    description: 'Master EQ, 3-band multiband comp, stereo imager, true-peak limiter, LUFS meters & Reference A/B.',
    icon: <Sliders size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <MasteringWidget {...p} />
  },
  song_analyzer: {
    type: 'song_analyzer',
    title: 'Song & Mix Diagnostics',
    category: 'Technical',
    description: 'BPM, key, LUFS, true-peak, stereo correlation, 50/60 Hz hum, clipping & preset advisor.',
    icon: <Activity size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <SongAnalyzerWidget {...p} />
  },
  stem_separator: {
    type: 'stem_separator',
    title: 'Stem Separator',
    category: 'Editing',
    description: 'Isolate vocals, bass, drums, and other stems offline onto separate multitrack lanes.',
    icon: <Split size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <StemSeparatorWidget {...p} />
  },
  ai_remix_studio: {
    type: 'ai_remix_studio',
    title: 'AI Extend, Inpaint & Cover',
    category: 'Technical',
    description: 'Audio-conditioned song extension, section replacement, and style remixing.',
    icon: <RefreshCw size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <AiRemixStudioWidget {...p} />
  },
  effects_rack: {
    type: 'effects_rack',
    title: 'Vocal Effects & Presets',
    category: 'Mixing',
    description: 'Real-time Gate, 5-Band EQ, De-Esser, Compressor, Saturation, Delay, Reverb & Denoise.',
    icon: <Sparkles size={14} />,
    allowMultiple: true,
    defaultComplexity: 'standard',
    render: (p) => <EffectsRackWidget {...p} />
  },
  take_comp: {
    type: 'take_comp',
    title: 'Takes & Comping',
    category: 'Recording',
    description: 'Audition takes, analyze quality metrics, and assemble crossfaded vocal comps.',
    icon: <Layers size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <TakeCompWidget {...p} />
  },
  lyrics: {
    type: 'lyrics',
    title: 'Lyrics & Teleprompter',
    category: 'Editing',
    description: 'Song sections, syllable counter, rhyme finder, LRC sync, and performance display.',
    icon: <FileText size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <LyricsWidget {...p} />
  },
  ai_generate: {
    type: 'ai_generate',
    title: 'AI Song Studio',
    category: 'Technical',
    description: 'Local text-to-music generation using installed open-weight models.',
    icon: <Wand2 size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <AiGenerateWidget {...p} />
  },
  model_manager: {
    type: 'model_manager',
    title: 'AI Model Manager',
    category: 'Technical',
    description: 'Inspect licenses, download local checkpoints, and manage model storage.',
    icon: <HardDrive size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <ModelManagerWidget {...p} />
  },
  audio_device: {
    type: 'audio_device',
    title: 'Audio Hardware',
    category: 'Technical',
    description: 'WASAPI / DirectSound / ASIO device routing, buffer size, and latency auto-test.',
    icon: <Headphones size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <AudioDeviceWidget {...p} />
  },
  export: {
    type: 'export',
    title: 'Export Audio',
    category: 'Technical',
    description: 'Offline mixdown to WAV (16/24/32f), FLAC, OGG, MP3, AAC, plus batch stem export.',
    icon: <Download size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <ExportWidget {...p} />
  },
  widget_library: {
    type: 'widget_library',
    title: 'Widget Library',
    category: 'Workspace',
    description: 'Browse, open, locate, and restore modular studio widgets and presets.',
    icon: <LayoutGrid size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <WidgetLibraryWidget {...p} />
  },
  workspace_settings: {
    type: 'workspace_settings',
    title: 'Themes & Workspaces',
    category: 'Workspace',
    description: 'Live theme engine, graphics performance profiles, and layout presets.',
    icon: <Palette size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <WorkspaceSettingsWidget {...p} />
  },
  system_monitor: {
    type: 'system_monitor',
    title: 'Resource Monitor',
    category: 'Technical',
    description: 'Real audio engine latency/XRuns and live GPU / CPU / RAM hardware telemetry.',
    icon: <Cpu size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <SystemMonitorWidget {...p} />
  },
  pitch_editor: {
    type: 'pitch_editor',
    title: 'Pitch & Vibrato Editor',
    category: 'Editing',
    description: 'Interactive F0 note lane, key/scale correction, vibrato depth, and formant preservation.',
    icon: <Music size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <PitchEditorWidget {...p} />
  },
  harmony_doubler: {
    type: 'harmony_doubler',
    title: 'Harmony, Doubler & Timing',
    category: 'Editing',
    description: 'Scale-aware harmonies, stereo vocal doublers, choir ensemble, and phase-vocoder time stretch.',
    icon: <Users size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <HarmonyDoublerWidget {...p} />
  },
  voice_profiles: {
    type: 'voice_profiles',
    title: 'AI Voice Profiles',
    category: 'Technical',
    description: 'Authorized personal vocal profiles, acoustic F0 profiling, and synthetic vocalists.',
    icon: <UserCheck size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <VoiceProfileWidget {...p} />
  },
  theme_creator: {
    type: 'theme_creator',
    title: 'Theme Creator',
    category: 'Workspace',
    description: 'Design, contrast-check (WCAG), save, and apply custom studio themes.',
    icon: <Brush size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <ThemeCreatorWidget {...p} />
  },
  shortcuts_guide: {
    type: 'shortcuts_guide',
    title: 'Shortcuts & Audio Guide',
    category: 'Workspace',
    description: 'Customizable keybindings with conflict detection and beginner vocal production glossary.',
    icon: <BookOpen size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <ShortcutsAndGuideWidget {...p} />
  },
  ai_producer: {
    type: 'ai_producer',
    title: 'AI Producer Assistant',
    category: 'Technical',
    description: 'Conversational co-producer recommending validated preset, tempo/key, and workflow actions.',
    icon: <Bot size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <AiProducerWidget {...p} />
  },
  lora_studio: {
    type: 'lora_studio',
    title: 'Artist LoRA Studio',
    category: 'Technical',
    description: 'Rights-attested LoRA style project manager, SHA-256 dataset auditor, and training gate.',
    icon: <ShieldCheck size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <LoraStudioWidget {...p} />
  },
  vocal_practice: {
    type: 'vocal_practice',
    title: 'Vocal Practice & Guide',
    category: 'Recording',
    description: 'Warm-up scale guide synthesizer and beginner vocal song production checklist.',
    icon: <Music2 size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <VocalPracticeWidget {...p} />
  },
  project_templates: {
    type: 'project_templates',
    title: 'Templates & Portable .vbpkg',
    category: 'Workspace',
    description: 'Start from genre templates and export/import SHA-256 verified portable project bundles.',
    icon: <FolderArchive size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <ProjectTemplatesWidget {...p} />
  },
  midi_studio: {
    type: 'midi_studio',
    title: 'MIDI & Synth Studio',
    category: 'Editing',
    description: 'Audio-to-MIDI transcription, SMF .mid export, and polyphonic piano/pad/bass synthesis.',
    icon: <Music size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <MidiStudioWidget {...p} />
  },
  sound_speech_studio: {
    type: 'sound_speech_studio',
    title: 'SFX, Loops & Spoken TTS',
    category: 'Technical',
    description: 'Generate tempo-synced drum loops, risers, drones, and offline spoken tags.',
    icon: <Volume2 size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <SoundSpeechWidget {...p} />
  },
  lyric_visuals: {
    type: 'lyric_visuals',
    title: 'Lyric & Audio Visualizer',
    category: 'Workspace',
    description: 'Real-time canvas visualizer synced to RMS/peak loudness & lyrics with PNG cover export.',
    icon: <Film size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <LyricVisualsWidget {...p} />
  },
  live_performance: {
    type: 'live_performance',
    title: 'Live Stage Mode',
    category: 'Recording',
    description: 'High-contrast stage monitor, live mic clip bar, giant cue teleprompter & instant Stop.',
    icon: <Radio size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: (p) => <LivePerformanceWidget {...p} />
  }
};

export function getWidgetMeta(type: WidgetTypeId): WidgetMeta {
  const found = WIDGET_REGISTRY[type];
  if (found) return found;
  return {
    type,
    title: `Unknown Widget (${String(type)})`,
    category: 'Workspace',
    description: 'Unrecognized widget type from an external workspace file.',
    icon: <LayoutGrid size={14} />,
    allowMultiple: false,
    defaultComplexity: 'standard',
    render: () => (
      <div style={{ padding: 12, fontSize: 12, color: 'var(--vb-text-muted)' }}>
        Unknown widget type <code>{String(type)}</code>. You can safely close this panel.
      </div>
    )
  };
}
