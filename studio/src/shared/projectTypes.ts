export type TrackRole =
  | 'lead_vocal'
  | 'harmony'
  | 'backing_vocal'
  | 'instrumental'
  | 'ad_lib'
  | 'fx'
  | 'reference';

export type ClipFadeCurve = 'linear' | 'equal_power';

export interface EqBandParams {
  enabled: boolean;
  freqHz: number;
  gainDb: number;
  q: number;
}

export interface TrackEffectsParams {
  bypassAll: boolean;
  gate: {
    enabled: boolean;
    thresholdDb: number;
    attackMs: number;
    holdMs: number;
    releaseMs: number;
    rangeDb: number;
  };
  eq: {
    enabled: boolean;
    hpf: EqBandParams;
    lowShelf: EqBandParams;
    mid1: EqBandParams;
    mid2: EqBandParams;
    highShelf: EqBandParams;
  };
  deEsser: {
    enabled: boolean;
    freqHz: number;
    q: number;
    thresholdDb: number;
    maxReductionDb: number;
  };
  compressor: {
    enabled: boolean;
    thresholdDb: number;
    ratio: number;
    attackMs: number;
    releaseMs: number;
    kneeDb: number;
    makeupGainDb: number;
    wetDryMix: number;
  };
  saturation: {
    enabled: boolean;
    driveDb: number;
    warmth: number;
    toneHz: number;
    wetDryMix: number;
  };
  delay: {
    enabled: boolean;
    delayMsL: number;
    delayMsR: number;
    pingPong: boolean;
    feedback: number;
    lowCutHz: number;
    highCutHz: number;
    wetDryMix: number;
  };
  reverb: {
    enabled: boolean;
    roomSize: number;
    damping: number;
    preDelayMs: number;
    lowCutHz: number;
    width: number;
    wetDryMix: number;
  };
}

export function createDefaultTrackEffects(): TrackEffectsParams {
  return {
    bypassAll: false,
    gate: {
      enabled: false,
      thresholdDb: -48,
      attackMs: 2,
      holdMs: 60,
      releaseMs: 140,
      rangeDb: -36
    },
    eq: {
      enabled: false,
      hpf: { enabled: true, freqHz: 85, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 180, gainDb: 0, q: 0.707 },
      mid1: { enabled: true, freqHz: 800, gainDb: 0, q: 1.2 },
      mid2: { enabled: true, freqHz: 3200, gainDb: 0, q: 1.1 },
      highShelf: { enabled: true, freqHz: 9500, gainDb: 0, q: 0.707 }
    },
    deEsser: {
      enabled: false,
      freqHz: 6500,
      q: 2.2,
      thresholdDb: -22,
      maxReductionDb: 8
    },
    compressor: {
      enabled: false,
      thresholdDb: -18,
      ratio: 3.2,
      attackMs: 8,
      releaseMs: 95,
      kneeDb: 4,
      makeupGainDb: 2.5,
      wetDryMix: 1
    },
    saturation: {
      enabled: false,
      driveDb: 3,
      warmth: 0.3,
      toneHz: 14000,
      wetDryMix: 0.45
    },
    delay: {
      enabled: false,
      delayMsL: 240,
      delayMsR: 360,
      pingPong: true,
      feedback: 0.25,
      lowCutHz: 250,
      highCutHz: 5500,
      wetDryMix: 0.16
    },
    reverb: {
      enabled: false,
      roomSize: 0.55,
      damping: 0.45,
      preDelayMs: 22,
      lowCutHz: 180,
      width: 0.85,
      wetDryMix: 0.2
    }
  };
}

export interface AudioAsset {
  sourceId: string;
  name: string;
  relativePath: string;
  absolutePath: string;
  sampleRate: number;
  originalSampleRate: number;
  frameCount: number;
  isOriginalRecording: boolean;
  createdAt: string;
}

export interface AudioClip {
  id: number;
  name: string;
  sourceId: string;
  sourceOffsetSamples: number;
  timelineStartSamples: number;
  durationSamples: number;
  gainDb: number;
  fadeInSamples: number;
  fadeOutSamples: number;
  fadeCurve: ClipFadeCurve;
  muted: boolean;
  color?: string;
}

export interface TakeMetrics {
  peakDb: number;
  rmsDb: number;
  clippingSamples: number;
  noiseFloorDb: number;
  silenceRatio: number;
}

export interface VocalTake {
  id: string;
  name: string;
  sourceId: string;
  recordedAt: string;
  startSample: number;
  durationSamples: number;
  favorite: boolean;
  rejected: boolean;
  notes: string;
  metrics?: TakeMetrics;
}

export interface CompSegment {
  id: string;
  takeId: string;
  startSample: number; // timeline start
  endSample: number;   // timeline end
  crossfadeMs: number;
}

export interface ProjectTrack {
  id: number;
  name: string;
  role: TrackRole;
  color: string;
  volumeDb: number;
  pan: number;
  mute: boolean;
  solo: boolean;
  armed: boolean;
  monitorInput: boolean;
  inputGainDb: number;
  effects: TrackEffectsParams;
  takes: VocalTake[];
  compSegments: CompSegment[];
  clips: AudioClip[];
}

export type SongSectionType =
  | 'intro'
  | 'verse'
  | 'pre_chorus'
  | 'chorus'
  | 'post_chorus'
  | 'bridge'
  | 'breakdown'
  | 'outro'
  | 'custom';

export interface LyricLine {
  id: string;
  text: string;
  timestampSec?: number;
}

export interface LyricSection {
  id: string;
  type: SongSectionType;
  title: string;
  lines: LyricLine[];
}

export interface LyricVersion {
  id: string;
  name: string;
  savedAt: string;
  sections: LyricSection[];
}

export interface LyricsData {
  sections: LyricSection[];
  versions: LyricVersion[];
  notes: string;
}

export interface GenerationRecord {
  id: string;
  createdAt: string;
  modelId: string;
  prompt: string;
  lyrics: string;
  status: string;
  outputPath?: string;
  seed?: number;
}

export interface ProjectData {
  schemaVersion: number;
  id: string;
  name: string;
  artist: string;
  songTitle: string;
  description: string;
  createdAt: string;
  modifiedAt: string;
  sampleRate: number;
  tempoBpm: number;
  musicalKey: string;
  timeSignatureNumerator: number;
  timeSignatureDenominator: number;
  metronomeEnabled: boolean;
  metronomeVolumeDb: number;
  loopEnabled: boolean;
  loopStartSamples: number;
  loopEndSamples: number;
  masterVolumeDb: number;
  nextTrackId: number;
  nextClipId: number;
  assets: Record<string, AudioAsset>;
  tracks: ProjectTrack[];
  lyrics: LyricsData;
  generationHistory: GenerationRecord[];
}

export const TRACK_ROLE_COLORS: Record<TrackRole, string> = {
  lead_vocal: '#A66BE8',
  harmony: '#A7AEF5',
  backing_vocal: '#87BFF5',
  instrumental: '#77D9E8',
  ad_lib: '#F18CCB',
  fx: '#9E7CF0',
  reference: '#8B95A5'
};

export function createDefaultLyrics(): LyricsData {
  return {
    sections: [
      {
        id: 'sec_verse1',
        type: 'verse',
        title: 'Verse 1',
        lines: [{ id: 'ln_1', text: '' }]
      },
      {
        id: 'sec_chorus',
        type: 'chorus',
        title: 'Chorus',
        lines: [{ id: 'ln_2', text: '' }]
      }
    ],
    versions: [],
    notes: ''
  };
}

export function normalizeProjectData(raw: Partial<ProjectData>): ProjectData {
  const base = createDefaultProject(raw.name || 'Untitled Vocal Project');
  return {
    ...base,
    ...raw,
    schemaVersion: 2,
    lyrics: raw.lyrics ?? base.lyrics,
    generationHistory: raw.generationHistory ?? [],
    tracks: (raw.tracks ?? base.tracks).map((t) => ({
      ...t,
      effects: t.effects ?? createDefaultTrackEffects(),
      takes: t.takes ?? [],
      compSegments: t.compSegments ?? [],
      clips: t.clips ?? []
    }))
  };
}

export function createDefaultProject(name = 'Untitled Vocal Project'): ProjectData {
  const now = new Date().toISOString();
  return {
    schemaVersion: 2,
    id: `proj_${Date.now().toString(36)}`,
    name,
    artist: '',
    songTitle: name,
    description: '',
    createdAt: now,
    modifiedAt: now,
    sampleRate: 48000,
    tempoBpm: 120,
    musicalKey: 'C Minor',
    timeSignatureNumerator: 4,
    timeSignatureDenominator: 4,
    metronomeEnabled: false,
    metronomeVolumeDb: -6.0,
    loopEnabled: false,
    loopStartSamples: 0,
    loopEndSamples: 48000 * 8,
    masterVolumeDb: 0.0,
    nextTrackId: 4,
    nextClipId: 1,
    assets: {},
    tracks: [
      {
        id: 1,
        name: 'Lead Vocals',
        role: 'lead_vocal',
        color: TRACK_ROLE_COLORS.lead_vocal,
        volumeDb: 0,
        pan: 0,
        mute: false,
        solo: false,
        armed: true,
        monitorInput: false,
        inputGainDb: 0,
        effects: createDefaultTrackEffects(),
        takes: [],
        compSegments: [],
        clips: []
      },
      {
        id: 2,
        name: 'Harmonies',
        role: 'harmony',
        color: TRACK_ROLE_COLORS.harmony,
        volumeDb: -2.5,
        pan: 0,
        mute: false,
        solo: false,
        armed: false,
        monitorInput: false,
        inputGainDb: 0,
        effects: createDefaultTrackEffects(),
        takes: [],
        compSegments: [],
        clips: []
      },
      {
        id: 3,
        name: 'Backing Track',
        role: 'instrumental',
        color: TRACK_ROLE_COLORS.instrumental,
        volumeDb: -1.5,
        pan: 0,
        mute: false,
        solo: false,
        armed: false,
        monitorInput: false,
        inputGainDb: 0,
        effects: createDefaultTrackEffects(),
        takes: [],
        compSegments: [],
        clips: []
      }
    ],
    lyrics: createDefaultLyrics(),
    generationHistory: []
  };
}
