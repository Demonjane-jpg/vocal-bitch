export type TrackRole =
  | 'lead_vocal'
  | 'harmony'
  | 'backing_vocal'
  | 'instrumental'
  | 'ad_lib'
  | 'fx'
  | 'reference';

export type ClipFadeCurve = 'linear' | 'equal_power';

export interface AudioAsset {
  sourceId: string;
  name: string;
  relativePath: string; // e.g. audio/imports/beat.wav or audio/originals/take_01.wav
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

export interface ProjectTrack {
  id: number;
  name: string;
  role: TrackRole;
  color: string;
  volumeDb: number;
  pan: number; // -1 to +1
  mute: boolean;
  solo: boolean;
  armed: boolean;
  monitorInput: boolean;
  inputGainDb: number;
  clips: AudioClip[];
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

export function createDefaultProject(name = 'Untitled Vocal Project'): ProjectData {
  const now = new Date().toISOString();
  return {
    schemaVersion: 1,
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
        clips: []
      }
    ]
  };
}
