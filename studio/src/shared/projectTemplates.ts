import {
  createDefaultMasteringParams,
  createDefaultProject,
  MASTERING_PRESETS,
  TRACK_ROLE_COLORS,
  type MasteringParams,
  type ProjectData,
  type ProjectTrack
} from './projectTypes';
import { VOCAL_PRESETS } from './vocalPresets';

export interface ProjectTemplate {
  id: string;
  name: string;
  genre: string;
  description: string;
  tempoBpm: number;
  musicalKey: string;
  build: () => ProjectData;
}

function getVocalFx(id: string) {
  const found = VOCAL_PRESETS.find((p) => p.id === id);
  return found ? JSON.parse(JSON.stringify(found.effects)) : VOCAL_PRESETS[0].effects;
}

function getMasterPreset(id: string): MasteringParams {
  const found = MASTERING_PRESETS.find((p) => p.id === id);
  return found ? (JSON.parse(JSON.stringify(found.params)) as MasteringParams) : createDefaultMasteringParams();
}

function makeTrack(
  id: number,
  name: string,
  role: ProjectTrack['role'],
  opts: Partial<ProjectTrack> = {}
): ProjectTrack {
  const base = createDefaultProject().tracks[0];
  return {
    ...base,
    id,
    name,
    role,
    color: TRACK_ROLE_COLORS[role],
    armed: role === 'lead_vocal',
    isReference: role === 'reference',
    volumeDb: 0,
    pan: 0,
    mute: false,
    solo: false,
    sendReverb: 0,
    sendDelay: 0,
    automation: [],
    takes: [],
    compSegments: [],
    clips: [],
    ...opts
  };
}

export const PROJECT_TEMPLATES: ProjectTemplate[] = [
  {
    id: 'pop_vocal_single',
    name: 'Pop Vocal Single',
    genre: 'Pop',
    description: 'Lead vocal, L/R doubles, stacked harmonies, instrumental beat & streaming master.',
    tempoBpm: 118,
    musicalKey: 'C Minor',
    build: () => {
      const p = createDefaultProject('Pop Vocal Single');
      p.tempoBpm = 118;
      p.musicalKey = 'C Minor';
      p.mastering = getMasterPreset('streaming_balanced');
      p.tracks = [
        makeTrack(1, 'Lead Vocal', 'lead_vocal', { effects: getVocalFx('pop_radio'), sendReverb: 0.14 }),
        makeTrack(2, 'Vocal Double L', 'backing_vocal', { pan: -0.45, volumeDb: -5, effects: getVocalFx('pop_radio') }),
        makeTrack(3, 'Vocal Double R', 'backing_vocal', { pan: 0.45, volumeDb: -5, effects: getVocalFx('pop_radio') }),
        makeTrack(4, 'Chorus Harmonies', 'harmony', { volumeDb: -4, effects: getVocalFx('airy_dreamy'), sendReverb: 0.25 }),
        makeTrack(5, 'Pop Instrumental', 'instrumental', { volumeDb: -2.0 })
      ];
      p.nextTrackId = 6;
      return p;
    }
  },
  {
    id: 'rock_metal_vocal',
    name: 'Rock & Metal Vocal Studio',
    genre: 'Rock / Metal',
    description: 'Clean + harsh/scream vocal lanes, gang shouts, guitar bus & punchy modern master.',
    tempoBpm: 140,
    musicalKey: 'E Minor',
    build: () => {
      const p = createDefaultProject('Rock & Metal Studio');
      p.tempoBpm = 140;
      p.musicalKey = 'E Minor';
      p.mastering = getMasterPreset('punchy_modern');
      p.tracks = [
        makeTrack(1, 'Clean Lead', 'lead_vocal', { effects: getVocalFx('rock'), sendDelay: 0.15 }),
        makeTrack(2, 'Harsh / Scream', 'lead_vocal', { armed: false, volumeDb: -1.0, effects: getVocalFx('metal') }),
        makeTrack(3, 'Backing Shouts', 'backing_vocal', { volumeDb: -4.5, effects: getVocalFx('metal'), sendReverb: 0.2 }),
        makeTrack(4, 'Full Band / Guitars', 'instrumental', { volumeDb: -2.5 })
      ];
      p.nextTrackId = 5;
      return p;
    }
  },
  {
    id: 'acoustic_singer_songwriter',
    name: 'Acoustic Singer-Songwriter',
    genre: 'Acoustic / Folk',
    description: 'Intimate vocal chain, subtle fingerpicked guitar/piano bed & dynamic mastering.',
    tempoBpm: 92,
    musicalKey: 'G Major',
    build: () => {
      const p = createDefaultProject('Acoustic Session');
      p.tempoBpm = 92;
      p.musicalKey = 'G Major';
      p.mastering = getMasterPreset('acoustic_gentle');
      p.tracks = [
        makeTrack(1, 'Acoustic Vocal', 'lead_vocal', { effects: getVocalFx('acoustic'), sendReverb: 0.18 }),
        makeTrack(2, 'Warm Harmony', 'harmony', { volumeDb: -5.5, effects: getVocalFx('intimate') }),
        makeTrack(3, 'Acoustic Guitar / Piano', 'instrumental', { volumeDb: -2.0 })
      ];
      p.nextTrackId = 4;
      return p;
    }
  },
  {
    id: 'cover_song_starter',
    name: 'Cover Song + Reference A/B',
    genre: 'Cover Production',
    description: 'Lead vocal, ad-libs, karaoke backing track, plus isolated Reference Track for A/B checks.',
    tempoBpm: 120,
    musicalKey: 'A Minor',
    build: () => {
      const p = createDefaultProject('Cover Song Session');
      p.tempoBpm = 120;
      p.musicalKey = 'A Minor';
      p.mastering = getMasterPreset('warm_bright');
      p.tracks = [
        makeTrack(1, 'Lead Vocal', 'lead_vocal', { effects: getVocalFx('clean_studio'), sendReverb: 0.16 }),
        makeTrack(2, 'Ad-Libs', 'ad_lib', { pan: 0.25, volumeDb: -4, effects: getVocalFx('pop_radio'), sendDelay: 0.22 }),
        makeTrack(3, 'Backing Instrumental', 'instrumental', { volumeDb: -1.5 }),
        makeTrack(4, 'Original Reference', 'reference', { isReference: true })
      ];
      p.nextTrackId = 5;
      return p;
    }
  },
  {
    id: 'rap_hiphop_session',
    name: 'Hip-Hop / Rap Verse & Hook',
    genre: 'Hip-Hop / Rap',
    description: 'Ultra-dry upfront rap lead, pitched hook layer, punchy stereo ad-libs & club limiter.',
    tempoBpm: 96,
    musicalKey: 'F# Minor',
    build: () => {
      const p = createDefaultProject('Hip-Hop Session');
      p.tempoBpm = 96;
      p.musicalKey = 'F# Minor';
      p.mastering = getMasterPreset('club_loud');
      p.tracks = [
        makeTrack(1, 'Main Rap Verse', 'lead_vocal', { effects: getVocalFx('hip_hop_rap') }),
        makeTrack(2, 'Sung Hook', 'lead_vocal', { armed: false, effects: getVocalFx('rnb'), sendReverb: 0.18 }),
        makeTrack(3, 'Ad-Libs Wide', 'ad_lib', { pan: -0.35, volumeDb: -5, effects: getVocalFx('hip_hop_rap'), sendDelay: 0.25 }),
        makeTrack(4, '2-Track Beat', 'instrumental', { volumeDb: -2.0 })
      ];
      p.nextTrackId = 5;
      return p;
    }
  },
  {
    id: 'podcast_spoken_word',
    name: 'Spoken Word / Podcast Host',
    genre: 'Spoken / Broadcast',
    description: 'Tight noise gate, clear de-essed host & guest channels, music bed, broadcast limiter.',
    tempoBpm: 100,
    musicalKey: 'C Major',
    build: () => {
      const p = createDefaultProject('Spoken Session');
      p.tempoBpm = 100;
      p.musicalKey = 'C Major';
      p.mastering = getMasterPreset('streaming_balanced');
      p.tracks = [
        makeTrack(1, 'Host Mic', 'lead_vocal', { effects: getVocalFx('intimate') }),
        makeTrack(2, 'Guest Mic', 'backing_vocal', { effects: getVocalFx('clean_studio') }),
        makeTrack(3, 'Intro / Outro Bed', 'instrumental', { volumeDb: -12.0 })
      ];
      p.nextTrackId = 4;
      return p;
    }
  }
];
