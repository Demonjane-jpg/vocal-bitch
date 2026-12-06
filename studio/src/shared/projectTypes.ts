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
  activeRmsDb?: number;
  clippingSamples: number;
  noiseFloorDb: number;
  silenceRatio: number;
  detectedBandwidthHz?: number;
  mudEnergyRatio?: number;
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

export interface AutomationPoint {
  samplePos: number;
  value: number;
}

export interface AutomationLane {
  param: 'volumeDb' | 'pan' | 'sendReverb' | 'sendDelay';
  points: AutomationPoint[];
}

export interface MultibandBandParams {
  thresholdDb: number;
  ratio: number;
  makeupGainDb: number;
}

export interface MasteringParams {
  bypassAll: boolean;
  eq: TrackEffectsParams['eq'];
  multiband: {
    enabled: boolean;
    low: MultibandBandParams;
    mid: MultibandBandParams;
    high: MultibandBandParams;
  };
  imager: {
    enabled: boolean;
    width: number;
    monoBassHz: number;
  };
  limiter: {
    enabled: boolean;
    ceilingDb: number;
    driveDb: number;
    releaseMs: number;
  };
}

export function createDefaultMasteringParams(): MasteringParams {
  const defEq = createDefaultTrackEffects().eq;
  return {
    bypassAll: false,
    eq: {
      ...defEq,
      hpf: { enabled: true, freqHz: 30, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 90, gainDb: 0, q: 0.707 },
      mid1: { enabled: true, freqHz: 420, gainDb: 0, q: 1.0 },
      mid2: { enabled: true, freqHz: 2800, gainDb: 0, q: 1.0 },
      highShelf: { enabled: true, freqHz: 11000, gainDb: 0, q: 0.707 }
    },
    multiband: {
      enabled: false,
      low: { thresholdDb: -18, ratio: 2.4, makeupGainDb: 0.5 },
      mid: { thresholdDb: -18, ratio: 2.5, makeupGainDb: 0.5 },
      high: { thresholdDb: -20, ratio: 2.8, makeupGainDb: 0.5 }
    },
    imager: {
      enabled: false,
      width: 1.0,
      monoBassHz: 120
    },
    limiter: {
      enabled: false,
      ceilingDb: -1.0,
      driveDb: 0.0,
      releaseMs: 60
    }
  };
}

export interface MasteringPreset {
  id: string;
  name: string;
  description: string;
  params: MasteringParams;
}

export const MASTERING_PRESETS: MasteringPreset[] = [
  {
    id: 'streaming_balanced',
    name: 'Streaming Balanced (-14 LUFS)',
    description: 'Clean sub cut, gentle glue multiband, centered low-end, -1.0 dBTP limiter.',
    params: (() => {
      const p = createDefaultMasteringParams();
      p.eq.enabled = true;
      p.eq.highShelf.gainDb = 1.0;
      p.multiband.enabled = true;
      p.imager = { enabled: true, width: 1.08, monoBassHz: 110 };
      p.limiter = { enabled: true, ceilingDb: -1.0, driveDb: 2.0, releaseMs: 65 };
      return p;
    })()
  },
  {
    id: 'warm_bright',
    name: 'Warm & Airy Vocal Master',
    description: 'Enhances 11 kHz air and tames boxy low-mids while keeping vocal warmth.',
    params: (() => {
      const p = createDefaultMasteringParams();
      p.eq.enabled = true;
      p.eq.mid1.gainDb = -1.2;
      p.eq.highShelf.gainDb = 2.2;
      p.multiband.enabled = true;
      p.imager = { enabled: true, width: 1.12, monoBassHz: 120 };
      p.limiter = { enabled: true, ceilingDb: -1.0, driveDb: 2.5, releaseMs: 70 };
      return p;
    })()
  },
  {
    id: 'punchy_modern',
    name: 'Punchy Modern Pop/Rock',
    description: 'Tight sub control, forward upper-mids, assertive multiband density and drive.',
    params: (() => {
      const p = createDefaultMasteringParams();
      p.eq.enabled = true;
      p.eq.mid2.gainDb = 1.4;
      p.eq.highShelf.gainDb = 1.5;
      p.multiband = {
        enabled: true,
        low: { thresholdDb: -20, ratio: 3.0, makeupGainDb: 1.0 },
        mid: { thresholdDb: -19, ratio: 3.0, makeupGainDb: 1.2 },
        high: { thresholdDb: -21, ratio: 3.2, makeupGainDb: 0.8 }
      };
      p.imager = { enabled: true, width: 1.18, monoBassHz: 125 };
      p.limiter = { enabled: true, ceilingDb: -1.0, driveDb: 4.0, releaseMs: 50 };
      return p;
    })()
  },
  {
    id: 'club_loud',
    name: 'Club & Electronic Loud',
    description: 'High loudness push with wide highs, tight mono sub, and fast limiter release.',
    params: (() => {
      const p = createDefaultMasteringParams();
      p.eq.enabled = true;
      p.eq.lowShelf.gainDb = 1.2;
      p.eq.highShelf.gainDb = 1.8;
      p.multiband.enabled = true;
      p.imager = { enabled: true, width: 1.25, monoBassHz: 140 };
      p.limiter = { enabled: true, ceilingDb: -0.8, driveDb: 5.5, releaseMs: 38 };
      return p;
    })()
  },
  {
    id: 'acoustic_gentle',
    name: 'Acoustic & Dynamic Master',
    description: 'Transparent dynamic headroom preservation for ballad and acoustic vocals.',
    params: (() => {
      const p = createDefaultMasteringParams();
      p.eq.enabled = true;
      p.eq.highShelf.gainDb = 0.8;
      p.multiband.enabled = false;
      p.imager = { enabled: true, width: 1.02, monoBassHz: 95 };
      p.limiter = { enabled: true, ceilingDb: -1.5, driveDb: 0.5, releaseMs: 95 };
      return p;
    })()
  }
];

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
  monitorProcessed?: boolean;
  isReference: boolean;
  inputGainDb: number;
  sendReverb: number;
  sendDelay: number;
  effects: TrackEffectsParams;
  automation: AutomationLane[];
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
  referenceAuditionActive: boolean;
  mastering: MasteringParams;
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

function deepMergeEq(rawEq?: Partial<TrackEffectsParams['eq']>): TrackEffectsParams['eq'] {
  const def = createDefaultTrackEffects().eq;
  if (!rawEq || typeof rawEq !== 'object') return def;
  return {
    enabled: rawEq.enabled ?? def.enabled,
    hpf: { ...def.hpf, ...(rawEq.hpf ?? {}) },
    lowShelf: { ...def.lowShelf, ...(rawEq.lowShelf ?? {}) },
    mid1: { ...def.mid1, ...(rawEq.mid1 ?? {}) },
    mid2: { ...def.mid2, ...(rawEq.mid2 ?? {}) },
    highShelf: { ...def.highShelf, ...(rawEq.highShelf ?? {}) }
  };
}

function deepMergeEffects(rawFx?: Partial<TrackEffectsParams>): TrackEffectsParams {
  const def = createDefaultTrackEffects();
  if (!rawFx || typeof rawFx !== 'object') return def;
  return {
    bypassAll: rawFx.bypassAll ?? def.bypassAll,
    gate: { ...def.gate, ...(rawFx.gate ?? {}) },
    eq: deepMergeEq(rawFx.eq),
    deEsser: { ...def.deEsser, ...(rawFx.deEsser ?? {}) },
    compressor: { ...def.compressor, ...(rawFx.compressor ?? {}) },
    saturation: { ...def.saturation, ...(rawFx.saturation ?? {}) },
    delay: { ...def.delay, ...(rawFx.delay ?? {}) },
    reverb: { ...def.reverb, ...(rawFx.reverb ?? {}) }
  };
}

function deepMergeMastering(rawM?: Partial<MasteringParams>): MasteringParams {
  const def = createDefaultMasteringParams();
  if (!rawM || typeof rawM !== 'object') return def;
  return {
    bypassAll: rawM.bypassAll ?? def.bypassAll,
    eq: rawM.eq
      ? {
          enabled: rawM.eq.enabled ?? def.eq.enabled,
          hpf: { ...def.eq.hpf, ...(rawM.eq.hpf ?? {}) },
          lowShelf: { ...def.eq.lowShelf, ...(rawM.eq.lowShelf ?? {}) },
          mid1: { ...def.eq.mid1, ...(rawM.eq.mid1 ?? {}) },
          mid2: { ...def.eq.mid2, ...(rawM.eq.mid2 ?? {}) },
          highShelf: { ...def.eq.highShelf, ...(rawM.eq.highShelf ?? {}) }
        }
      : def.eq,
    multiband: {
      enabled: rawM.multiband?.enabled ?? def.multiband.enabled,
      low: { ...def.multiband.low, ...(rawM.multiband?.low ?? {}) },
      mid: { ...def.multiband.mid, ...(rawM.multiband?.mid ?? {}) },
      high: { ...def.multiband.high, ...(rawM.multiband?.high ?? {}) }
    },
    imager: { ...def.imager, ...(rawM.imager ?? {}) },
    limiter: { ...def.limiter, ...(rawM.limiter ?? {}) }
  };
}

export function normalizeProjectData(raw: Partial<ProjectData>): ProjectData {
  const base = createDefaultProject(raw.name || 'Untitled Vocal Project');
  const rawTracks = Array.isArray(raw.tracks) ? raw.tracks : base.tracks;
  const tracks: ProjectTrack[] = rawTracks.map((t, idx) => {
    const role: TrackRole =
      t.role && t.role in TRACK_ROLE_COLORS ? t.role : 'lead_vocal';
    const clips = Array.isArray(t.clips) ? t.clips : [];
    return {
      ...base.tracks[0],
      ...t,
      id: Number.isFinite(t.id) ? t.id : idx + 1,
      name: typeof t.name === 'string' && t.name.length > 0 ? t.name : `Track ${idx + 1}`,
      role,
      color: t.color || TRACK_ROLE_COLORS[role],
      volumeDb: Number.isFinite(t.volumeDb) ? t.volumeDb : 0,
      pan: Number.isFinite(t.pan) ? Math.max(-1, Math.min(1, t.pan)) : 0,
      mute: Boolean(t.mute),
      solo: Boolean(t.solo),
      armed: Boolean(t.armed),
      monitorInput: Boolean(t.monitorInput),
      monitorProcessed: t.monitorProcessed === undefined ? true : Boolean(t.monitorProcessed),
      isReference: t.isReference ?? role === 'reference',
      inputGainDb: Number.isFinite(t.inputGainDb) ? t.inputGainDb : 0,
      sendReverb: Number.isFinite(t.sendReverb) ? Math.max(0, Math.min(1, t.sendReverb)) : 0,
      sendDelay: Number.isFinite(t.sendDelay) ? Math.max(0, Math.min(1, t.sendDelay)) : 0,
      automation: Array.isArray(t.automation) ? t.automation : [],
      effects: deepMergeEffects(t.effects),
      takes: Array.isArray(t.takes) ? t.takes : [],
      compSegments: Array.isArray(t.compSegments) ? t.compSegments : [],
      clips
    };
  });

  const maxTrackId = tracks.reduce((m, t) => Math.max(m, t.id), 0);
  const maxClipId = tracks.reduce(
    (m, t) => t.clips.reduce((cm, c) => Math.max(cm, Number.isFinite(c.id) ? c.id : 0), m),
    0
  );

  const rawLyrics = raw.lyrics;
  const lyrics: LyricsData = rawLyrics && typeof rawLyrics === 'object'
    ? {
        sections: Array.isArray(rawLyrics.sections) ? rawLyrics.sections : base.lyrics.sections,
        versions: Array.isArray(rawLyrics.versions) ? rawLyrics.versions : [],
        notes: typeof rawLyrics.notes === 'string' ? rawLyrics.notes : ''
      }
    : base.lyrics;

  return {
    ...base,
    ...raw,
    schemaVersion: 2,
    sampleRate: Number.isFinite(raw.sampleRate) && (raw.sampleRate ?? 0) >= 8000 ? raw.sampleRate! : base.sampleRate,
    tempoBpm: Number.isFinite(raw.tempoBpm) && (raw.tempoBpm ?? 0) >= 20 ? Math.min(999, raw.tempoBpm!) : base.tempoBpm,
    timeSignatureNumerator:
      Number.isFinite(raw.timeSignatureNumerator) && (raw.timeSignatureNumerator ?? 0) >= 1
        ? Math.round(raw.timeSignatureNumerator!)
        : base.timeSignatureNumerator,
    timeSignatureDenominator:
      Number.isFinite(raw.timeSignatureDenominator) && (raw.timeSignatureDenominator ?? 0) >= 1
        ? Math.round(raw.timeSignatureDenominator!)
        : base.timeSignatureDenominator,
    masterVolumeDb: Number.isFinite(raw.masterVolumeDb) ? raw.masterVolumeDb! : base.masterVolumeDb,
    metronomeVolumeDb: Number.isFinite(raw.metronomeVolumeDb) ? raw.metronomeVolumeDb! : base.metronomeVolumeDb,
    loopStartSamples: Number.isFinite(raw.loopStartSamples) ? Math.max(0, Math.round(raw.loopStartSamples!)) : base.loopStartSamples,
    loopEndSamples: Number.isFinite(raw.loopEndSamples) ? Math.max(0, Math.round(raw.loopEndSamples!)) : base.loopEndSamples,
    referenceAuditionActive: Boolean(raw.referenceAuditionActive),
    mastering: deepMergeMastering(raw.mastering),
    assets: raw.assets && typeof raw.assets === 'object' ? { ...raw.assets } : {},
    lyrics,
    generationHistory: Array.isArray(raw.generationHistory) ? raw.generationHistory : [],
    tracks,
    nextTrackId: Math.max(Number.isFinite(raw.nextTrackId) ? raw.nextTrackId! : 1, maxTrackId + 1),
    nextClipId: Math.max(Number.isFinite(raw.nextClipId) ? raw.nextClipId! : 1, maxClipId + 1)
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
    referenceAuditionActive: false,
    mastering: createDefaultMasteringParams(),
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
        isReference: false,
        inputGainDb: 0,
        sendReverb: 0,
        sendDelay: 0,
        effects: createDefaultTrackEffects(),
        automation: [],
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
        isReference: false,
        inputGainDb: 0,
        sendReverb: 0,
        sendDelay: 0,
        effects: createDefaultTrackEffects(),
        automation: [],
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
        isReference: false,
        inputGainDb: 0,
        sendReverb: 0,
        sendDelay: 0,
        effects: createDefaultTrackEffects(),
        automation: [],
        takes: [],
        compSegments: [],
        clips: []
      }
    ],
    lyrics: createDefaultLyrics(),
    generationHistory: []
  };
}
