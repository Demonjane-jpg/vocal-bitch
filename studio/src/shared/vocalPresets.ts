import { createDefaultTrackEffects, type TrackEffectsParams } from './projectTypes';

export interface VocalPreset {
  id: string;
  name: string;
  category: 'Genre' | 'Character';
  description: string;
  effects: TrackEffectsParams;
}

function makePreset(
  id: string,
  name: string,
  category: 'Genre' | 'Character',
  description: string,
  patch: (base: TrackEffectsParams) => void
): VocalPreset {
  const fx = createDefaultTrackEffects();
  patch(fx);
  return { id, name, category, description, effects: fx };
}

export const VOCAL_PRESETS: VocalPreset[] = [
  makePreset('clean_studio', 'Clean Studio Vocal', 'Character', 'Balanced HPF, gentle de-ess, transparent 3:1 compression.', (fx) => {
    fx.gate = { enabled: true, thresholdDb: -58, attackMs: 3, holdMs: 85, releaseMs: 160, rangeDb: -18 };
    fx.eq = {
      enabled: true,
      hpf: { enabled: true, freqHz: 85, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 180, gainDb: -1.5, q: 0.707 },
      mid1: { enabled: true, freqHz: 380, gainDb: -2.0, q: 1.4 },
      mid2: { enabled: true, freqHz: 3200, gainDb: 2.0, q: 1.1 },
      highShelf: { enabled: true, freqHz: 10000, gainDb: 2.5, q: 0.707 }
    };
    fx.deEsser = { enabled: true, freqHz: 6500, q: 2.2, thresholdDb: -22, maxReductionDb: 6 };
    fx.compressor = { enabled: true, thresholdDb: -18, ratio: 3.0, attackMs: 8, releaseMs: 90, kneeDb: 4, makeupGainDb: 3.0, wetDryMix: 1.0 };
    fx.reverb = { enabled: true, roomSize: 0.42, damping: 0.55, preDelayMs: 24, lowCutHz: 220, width: 0.85, wetDryMix: 0.14 };
  }),
  makePreset('pop_radio', 'Pop (Radio-Ready)', 'Genre', 'Forward presence, crisp air shelf, controlled sibilance, tight plate.', (fx) => {
    fx.gate = { enabled: true, thresholdDb: -56, attackMs: 2.5, holdMs: 75, releaseMs: 145, rangeDb: -20 };
    fx.eq = {
      enabled: true,
      hpf: { enabled: true, freqHz: 100, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 190, gainDb: -2.0, q: 0.707 },
      mid1: { enabled: true, freqHz: 420, gainDb: -2.5, q: 1.5 },
      mid2: { enabled: true, freqHz: 3600, gainDb: 3.5, q: 1.0 },
      highShelf: { enabled: true, freqHz: 11000, gainDb: 4.0, q: 0.707 }
    };
    fx.deEsser = { enabled: true, freqHz: 6800, q: 2.4, thresholdDb: -23, maxReductionDb: 9 };
    fx.compressor = { enabled: true, thresholdDb: -20, ratio: 4.2, attackMs: 5, releaseMs: 75, kneeDb: 3, makeupGainDb: 4.5, wetDryMix: 1.0 };
    fx.saturation = { enabled: true, driveDb: 2.5, warmth: 0.25, toneHz: 15000, wetDryMix: 0.35 };
    fx.delay = { enabled: true, delayMsL: 210, delayMsR: 315, pingPong: true, feedback: 0.2, lowCutHz: 350, highCutHz: 4800, wetDryMix: 0.12 };
    fx.reverb = { enabled: true, roomSize: 0.52, damping: 0.45, preDelayMs: 28, lowCutHz: 240, width: 0.9, wetDryMix: 0.18 };
  }),
  makePreset('dark_pop', 'Dark Pop', 'Genre', 'Moody low-mid weight, controlled top end, lush dark chamber.', (fx) => {
    fx.eq = {
      enabled: true,
      hpf: { enabled: true, freqHz: 75, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 160, gainDb: 2.0, q: 0.707 },
      mid1: { enabled: true, freqHz: 550, gainDb: -1.5, q: 1.3 },
      mid2: { enabled: true, freqHz: 2800, gainDb: 2.2, q: 1.1 },
      highShelf: { enabled: true, freqHz: 8500, gainDb: 1.0, q: 0.707 }
    };
    fx.deEsser = { enabled: true, freqHz: 6200, q: 2.0, thresholdDb: -21, maxReductionDb: 7 };
    fx.compressor = { enabled: true, thresholdDb: -19, ratio: 3.8, attackMs: 7, releaseMs: 110, kneeDb: 4, makeupGainDb: 3.5, wetDryMix: 1.0 };
    fx.saturation = { enabled: true, driveDb: 4.0, warmth: 0.55, toneHz: 10500, wetDryMix: 0.4 };
    fx.delay = { enabled: true, delayMsL: 340, delayMsR: 510, pingPong: true, feedback: 0.32, lowCutHz: 260, highCutHz: 3600, wetDryMix: 0.2 };
    fx.reverb = { enabled: true, roomSize: 0.74, damping: 0.62, preDelayMs: 32, lowCutHz: 200, width: 0.95, wetDryMix: 0.28 };
  }),
  makePreset('alternative', 'Alternative', 'Genre', 'Raw mid-forward grit with tight room reflection.', (fx) => {
    fx.eq = {
      enabled: true,
      hpf: { enabled: true, freqHz: 95, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 200, gainDb: -1.0, q: 0.707 },
      mid1: { enabled: true, freqHz: 1100, gainDb: 2.0, q: 1.1 },
      mid2: { enabled: true, freqHz: 3400, gainDb: 2.5, q: 1.2 },
      highShelf: { enabled: true, freqHz: 9500, gainDb: 1.5, q: 0.707 }
    };
    fx.compressor = { enabled: true, thresholdDb: -17, ratio: 4.0, attackMs: 6, releaseMs: 85, kneeDb: 3, makeupGainDb: 3.5, wetDryMix: 1.0 };
    fx.saturation = { enabled: true, driveDb: 5.0, warmth: 0.45, toneHz: 12000, wetDryMix: 0.42 };
    fx.reverb = { enabled: true, roomSize: 0.48, damping: 0.5, preDelayMs: 16, lowCutHz: 220, width: 0.8, wetDryMix: 0.16 };
  }),
  makePreset('indie', 'Indie', 'Genre', 'Warm tape character with intimate slapback delay.', (fx) => {
    fx.eq = {
      enabled: true,
      hpf: { enabled: true, freqHz: 85, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 210, gainDb: 1.0, q: 0.707 },
      mid1: { enabled: true, freqHz: 600, gainDb: -1.5, q: 1.3 },
      mid2: { enabled: true, freqHz: 2600, gainDb: 2.0, q: 1.0 },
      highShelf: { enabled: true, freqHz: 9000, gainDb: 1.8, q: 0.707 }
    };
    fx.compressor = { enabled: true, thresholdDb: -16, ratio: 2.8, attackMs: 12, releaseMs: 110, kneeDb: 5, makeupGainDb: 2.5, wetDryMix: 0.9 };
    fx.saturation = { enabled: true, driveDb: 4.5, warmth: 0.65, toneHz: 11000, wetDryMix: 0.5 };
    fx.delay = { enabled: true, delayMsL: 115, delayMsR: 135, pingPong: false, feedback: 0.15, lowCutHz: 300, highCutHz: 4200, wetDryMix: 0.18 };
    fx.reverb = { enabled: true, roomSize: 0.56, damping: 0.55, preDelayMs: 20, lowCutHz: 200, width: 0.82, wetDryMix: 0.19 };
  }),
  makePreset('gothic', 'Gothic', 'Genre', 'Haunting cathedral tail, deep resonance, shadowed highs.', (fx) => {
    fx.eq = {
      enabled: true,
      hpf: { enabled: true, freqHz: 70, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 150, gainDb: 2.5, q: 0.707 },
      mid1: { enabled: true, freqHz: 480, gainDb: -2.0, q: 1.4 },
      mid2: { enabled: true, freqHz: 2900, gainDb: 2.4, q: 1.1 },
      highShelf: { enabled: true, freqHz: 8000, gainDb: 1.2, q: 0.707 }
    };
    fx.deEsser = { enabled: true, freqHz: 6000, q: 2.1, thresholdDb: -21, maxReductionDb: 7 };
    fx.compressor = { enabled: true, thresholdDb: -18, ratio: 3.4, attackMs: 10, releaseMs: 125, kneeDb: 4, makeupGainDb: 3.0, wetDryMix: 1.0 };
    fx.delay = { enabled: true, delayMsL: 380, delayMsR: 540, pingPong: true, feedback: 0.36, lowCutHz: 250, highCutHz: 3400, wetDryMix: 0.22 };
    fx.reverb = { enabled: true, roomSize: 0.86, damping: 0.58, preDelayMs: 36, lowCutHz: 180, width: 1.0, wetDryMix: 0.34 };
  }),
  makePreset('rock', 'Rock', 'Genre', 'Aggressive mid punch, parallel grit, energetic slapback.', (fx) => {
    fx.gate = { enabled: true, thresholdDb: -54, attackMs: 2.5, holdMs: 70, releaseMs: 130, rangeDb: -22 };
    fx.eq = {
      enabled: true,
      hpf: { enabled: true, freqHz: 105, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 190, gainDb: -1.5, q: 0.707 },
      mid1: { enabled: true, freqHz: 1400, gainDb: 2.5, q: 1.2 },
      mid2: { enabled: true, freqHz: 3500, gainDb: 3.2, q: 1.1 },
      highShelf: { enabled: true, freqHz: 10000, gainDb: 2.2, q: 0.707 }
    };
    fx.deEsser = { enabled: true, freqHz: 6600, q: 2.2, thresholdDb: -20, maxReductionDb: 7 };
    fx.compressor = { enabled: true, thresholdDb: -20, ratio: 5.0, attackMs: 4, releaseMs: 70, kneeDb: 2.5, makeupGainDb: 5.0, wetDryMix: 1.0 };
    fx.saturation = { enabled: true, driveDb: 6.5, warmth: 0.4, toneHz: 13000, wetDryMix: 0.48 };
    fx.delay = { enabled: true, delayMsL: 95, delayMsR: 115, pingPong: false, feedback: 0.14, lowCutHz: 300, highCutHz: 4500, wetDryMix: 0.18 };
  }),
  makePreset('metal', 'Metal (Clean & Harsh)', 'Genre', 'Fast gate, high-ratio control for screams & belts, focused upper-mids.', (fx) => {
    fx.gate = { enabled: true, thresholdDb: -52, attackMs: 2.0, holdMs: 65, releaseMs: 120, rangeDb: -24 };
    fx.eq = {
      enabled: true,
      hpf: { enabled: true, freqHz: 115, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 180, gainDb: -2.0, q: 0.707 },
      mid1: { enabled: true, freqHz: 400, gainDb: -3.0, q: 1.5 },
      mid2: { enabled: true, freqHz: 3200, gainDb: 3.8, q: 1.1 },
      highShelf: { enabled: true, freqHz: 9500, gainDb: 2.0, q: 0.707 }
    };
    fx.deEsser = { enabled: true, freqHz: 7000, q: 2.3, thresholdDb: -20, maxReductionDb: 9 };
    fx.compressor = { enabled: true, thresholdDb: -22, ratio: 6.0, attackMs: 2.5, releaseMs: 65, kneeDb: 2.0, makeupGainDb: 5.5, wetDryMix: 1.0 };
    fx.saturation = { enabled: true, driveDb: 7.0, warmth: 0.3, toneHz: 12500, wetDryMix: 0.42 };
    fx.reverb = { enabled: true, roomSize: 0.45, damping: 0.55, preDelayMs: 25, lowCutHz: 260, width: 0.85, wetDryMix: 0.14 };
  }),
  makePreset('rnb', 'R&B', 'Genre', 'Silky top-end, smooth dynamic control, warm stereo ambience.', (fx) => {
    fx.eq = {
      enabled: true,
      hpf: { enabled: true, freqHz: 85, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 170, gainDb: 1.2, q: 0.707 },
      mid1: { enabled: true, freqHz: 450, gainDb: -2.0, q: 1.3 },
      mid2: { enabled: true, freqHz: 3000, gainDb: 2.4, q: 1.0 },
      highShelf: { enabled: true, freqHz: 11500, gainDb: 3.5, q: 0.707 }
    };
    fx.deEsser = { enabled: true, freqHz: 6700, q: 2.2, thresholdDb: -22, maxReductionDb: 8 };
    fx.compressor = { enabled: true, thresholdDb: -18, ratio: 3.5, attackMs: 6, releaseMs: 95, kneeDb: 5, makeupGainDb: 3.5, wetDryMix: 1.0 };
    fx.saturation = { enabled: true, driveDb: 3.0, warmth: 0.55, toneHz: 14500, wetDryMix: 0.32 };
    fx.reverb = { enabled: true, roomSize: 0.6, damping: 0.42, preDelayMs: 26, lowCutHz: 220, width: 0.92, wetDryMix: 0.22 };
  }),
  makePreset('hip_hop_rap', 'Hip-Hop / Rap', 'Genre', 'Ultra-punchy upfront transient clarity, dry studio tightness.', (fx) => {
    fx.gate = { enabled: true, thresholdDb: -56, attackMs: 2.0, holdMs: 60, releaseMs: 120, rangeDb: -22 };
    fx.eq = {
      enabled: true,
      hpf: { enabled: true, freqHz: 100, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 170, gainDb: -1.0, q: 0.707 },
      mid1: { enabled: true, freqHz: 380, gainDb: -2.5, q: 1.5 },
      mid2: { enabled: true, freqHz: 4200, gainDb: 3.2, q: 1.1 },
      highShelf: { enabled: true, freqHz: 10500, gainDb: 3.0, q: 0.707 }
    };
    fx.deEsser = { enabled: true, freqHz: 6800, q: 2.4, thresholdDb: -22, maxReductionDb: 8 };
    fx.compressor = { enabled: true, thresholdDb: -21, ratio: 5.2, attackMs: 3.5, releaseMs: 60, kneeDb: 2.0, makeupGainDb: 5.0, wetDryMix: 1.0 };
    fx.saturation = { enabled: true, driveDb: 3.5, warmth: 0.35, toneHz: 15000, wetDryMix: 0.35 };
    fx.reverb = { enabled: true, roomSize: 0.32, damping: 0.6, preDelayMs: 14, lowCutHz: 280, width: 0.75, wetDryMix: 0.08 };
  }),
  makePreset('electronic_edm', 'Electronic / EDM', 'Genre', 'Bright sheen, locked dynamics, wide ping-pong echo.', (fx) => {
    fx.eq = {
      enabled: true,
      hpf: { enabled: true, freqHz: 110, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 200, gainDb: -2.5, q: 0.707 },
      mid1: { enabled: true, freqHz: 500, gainDb: -2.0, q: 1.4 },
      mid2: { enabled: true, freqHz: 3800, gainDb: 3.5, q: 1.0 },
      highShelf: { enabled: true, freqHz: 12000, gainDb: 4.5, q: 0.707 }
    };
    fx.deEsser = { enabled: true, freqHz: 7000, q: 2.5, thresholdDb: -23, maxReductionDb: 9 };
    fx.compressor = { enabled: true, thresholdDb: -21, ratio: 4.5, attackMs: 4, releaseMs: 70, kneeDb: 2.5, makeupGainDb: 4.5, wetDryMix: 1.0 };
    fx.delay = { enabled: true, delayMsL: 250, delayMsR: 375, pingPong: true, feedback: 0.3, lowCutHz: 350, highCutHz: 6000, wetDryMix: 0.22 };
    fx.reverb = { enabled: true, roomSize: 0.68, damping: 0.38, preDelayMs: 30, lowCutHz: 250, width: 1.0, wetDryMix: 0.24 };
  }),
  makePreset('acoustic', 'Natural Acoustic Vocal', 'Genre', 'Gentle corrective EQ, soft 2.2:1 compression, subtle natural room.', (fx) => {
    fx.eq = {
      enabled: true,
      hpf: { enabled: true, freqHz: 75, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 160, gainDb: 0.5, q: 0.707 },
      mid1: { enabled: true, freqHz: 350, gainDb: -1.5, q: 1.2 },
      mid2: { enabled: true, freqHz: 2800, gainDb: 1.5, q: 1.0 },
      highShelf: { enabled: true, freqHz: 10000, gainDb: 1.8, q: 0.707 }
    };
    fx.compressor = { enabled: true, thresholdDb: -15, ratio: 2.2, attackMs: 14, releaseMs: 130, kneeDb: 6, makeupGainDb: 2.0, wetDryMix: 0.85 };
    fx.reverb = { enabled: true, roomSize: 0.46, damping: 0.5, preDelayMs: 18, lowCutHz: 180, width: 0.8, wetDryMix: 0.15 };
  }),
  makePreset('jazz', 'Jazz Vocal', 'Genre', 'Rich body, ribbon-mic smoothness, classic studio chamber.', (fx) => {
    fx.eq = {
      enabled: true,
      hpf: { enabled: true, freqHz: 70, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 180, gainDb: 1.5, q: 0.707 },
      mid1: { enabled: true, freqHz: 750, gainDb: 0.8, q: 1.0 },
      mid2: { enabled: true, freqHz: 3000, gainDb: 1.2, q: 1.0 },
      highShelf: { enabled: true, freqHz: 9500, gainDb: -0.5, q: 0.707 }
    };
    fx.compressor = { enabled: true, thresholdDb: -14, ratio: 2.4, attackMs: 15, releaseMs: 140, kneeDb: 6, makeupGainDb: 2.0, wetDryMix: 0.9 };
    fx.saturation = { enabled: true, driveDb: 2.5, warmth: 0.7, toneHz: 11000, wetDryMix: 0.35 };
    fx.reverb = { enabled: true, roomSize: 0.58, damping: 0.52, preDelayMs: 24, lowCutHz: 160, width: 0.85, wetDryMix: 0.22 };
  }),
  makePreset('ambient', 'Ambient / Ethereal', 'Genre', 'Spacious modulated tail, floating stereo delay, airy highs.', (fx) => {
    fx.eq = {
      enabled: true,
      hpf: { enabled: true, freqHz: 90, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 190, gainDb: -1.5, q: 0.707 },
      mid1: { enabled: true, freqHz: 500, gainDb: -1.5, q: 1.2 },
      mid2: { enabled: true, freqHz: 3200, gainDb: 2.0, q: 1.0 },
      highShelf: { enabled: true, freqHz: 10500, gainDb: 3.5, q: 0.707 }
    };
    fx.compressor = { enabled: true, thresholdDb: -18, ratio: 3.0, attackMs: 10, releaseMs: 120, kneeDb: 5, makeupGainDb: 3.0, wetDryMix: 1.0 };
    fx.delay = { enabled: true, delayMsL: 420, delayMsR: 630, pingPong: true, feedback: 0.45, lowCutHz: 280, highCutHz: 4800, wetDryMix: 0.32 };
    fx.reverb = { enabled: true, roomSize: 0.9, damping: 0.35, preDelayMs: 40, lowCutHz: 200, width: 1.0, wetDryMix: 0.42 };
  }),
  makePreset('cinematic', 'Deep Cinematic Vocal', 'Genre', 'Commanding low-mids, wide hall depth, controlled peaks.', (fx) => {
    fx.eq = {
      enabled: true,
      hpf: { enabled: true, freqHz: 65, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 150, gainDb: 2.5, q: 0.707 },
      mid1: { enabled: true, freqHz: 420, gainDb: -1.5, q: 1.3 },
      mid2: { enabled: true, freqHz: 2800, gainDb: 2.2, q: 1.0 },
      highShelf: { enabled: true, freqHz: 9000, gainDb: 2.0, q: 0.707 }
    };
    fx.compressor = { enabled: true, thresholdDb: -18, ratio: 3.5, attackMs: 9, releaseMs: 120, kneeDb: 4, makeupGainDb: 3.5, wetDryMix: 1.0 };
    fx.reverb = { enabled: true, roomSize: 0.85, damping: 0.45, preDelayMs: 38, lowCutHz: 170, width: 1.0, wetDryMix: 0.36 };
  }),
  makePreset('intimate', 'Intimate Vocal', 'Character', 'Close-mic warmth, whisper-friendly gate, silky presence.', (fx) => {
    fx.gate = { enabled: true, thresholdDb: -62, attackMs: 4, holdMs: 100, releaseMs: 200, rangeDb: -16 };
    fx.eq = {
      enabled: true,
      hpf: { enabled: true, freqHz: 75, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 170, gainDb: 1.5, q: 0.707 },
      mid1: { enabled: true, freqHz: 450, gainDb: -1.5, q: 1.3 },
      mid2: { enabled: true, freqHz: 3400, gainDb: 2.2, q: 1.0 },
      highShelf: { enabled: true, freqHz: 11000, gainDb: 2.8, q: 0.707 }
    };
    fx.deEsser = { enabled: true, freqHz: 6400, q: 2.2, thresholdDb: -24, maxReductionDb: 8 };
    fx.compressor = { enabled: true, thresholdDb: -20, ratio: 3.2, attackMs: 6, releaseMs: 100, kneeDb: 5, makeupGainDb: 3.5, wetDryMix: 1.0 };
    fx.reverb = { enabled: true, roomSize: 0.38, damping: 0.6, preDelayMs: 16, lowCutHz: 220, width: 0.75, wetDryMix: 0.12 };
  }),
  makePreset('warm_vintage', 'Warm Vintage Vocal', 'Character', 'Harmonic tube drive, smoothed top-end, classic slapback.', (fx) => {
    fx.eq = {
      enabled: true,
      hpf: { enabled: true, freqHz: 85, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 200, gainDb: 2.0, q: 0.707 },
      mid1: { enabled: true, freqHz: 900, gainDb: 1.2, q: 1.0 },
      mid2: { enabled: true, freqHz: 2600, gainDb: 1.5, q: 1.1 },
      highShelf: { enabled: true, freqHz: 8500, gainDb: -1.0, q: 0.707 }
    };
    fx.compressor = { enabled: true, thresholdDb: -17, ratio: 3.5, attackMs: 10, releaseMs: 115, kneeDb: 5, makeupGainDb: 3.0, wetDryMix: 1.0 };
    fx.saturation = { enabled: true, driveDb: 6.0, warmth: 0.85, toneHz: 9500, wetDryMix: 0.55 };
    fx.delay = { enabled: true, delayMsL: 105, delayMsR: 120, pingPong: false, feedback: 0.12, lowCutHz: 260, highCutHz: 3500, wetDryMix: 0.16 };
  }),
  makePreset('airy_dreamy', 'Airy & Dreamy Vocal', 'Character', 'Lifted 11 kHz air, wide ping-pong echo, cloud-like reverb.', (fx) => {
    fx.eq = {
      enabled: true,
      hpf: { enabled: true, freqHz: 95, gainDb: 0, q: 0.707 },
      lowShelf: { enabled: true, freqHz: 180, gainDb: -1.5, q: 0.707 },
      mid1: { enabled: true, freqHz: 460, gainDb: -2.0, q: 1.4 },
      mid2: { enabled: true, freqHz: 3200, gainDb: 2.2, q: 1.0 },
      highShelf: { enabled: true, freqHz: 11000, gainDb: 4.5, q: 0.707 }
    };
    fx.deEsser = { enabled: true, freqHz: 6800, q: 2.3, thresholdDb: -22, maxReductionDb: 8 };
    fx.compressor = { enabled: true, thresholdDb: -18, ratio: 3.2, attackMs: 8, releaseMs: 100, kneeDb: 4, makeupGainDb: 3.2, wetDryMix: 1.0 };
    fx.delay = { enabled: true, delayMsL: 310, delayMsR: 465, pingPong: true, feedback: 0.35, lowCutHz: 320, highCutHz: 5200, wetDryMix: 0.25 };
    fx.reverb = { enabled: true, roomSize: 0.78, damping: 0.4, preDelayMs: 32, lowCutHz: 220, width: 1.0, wetDryMix: 0.32 };
  })
];

/**
 * Calibrates gate, compressor, and de-esser thresholds to a clip's measured loudness
 * so presets NEVER chop quiet headset recordings or miss compression completely.
 */
export function calibrateEffectsForMetrics(
  base: TrackEffectsParams,
  metrics: { activeRmsDb?: number; rmsDb?: number; noiseFloorDb?: number; clipGainDb?: number }
): TrackEffectsParams {
  const fx = JSON.parse(JSON.stringify(base)) as TrackEffectsParams;
  const gainShift = Number.isFinite(metrics.clipGainDb) ? metrics.clipGainDb! : 0;
  const rawActive =
    typeof metrics.activeRmsDb === 'number' && Number.isFinite(metrics.activeRmsDb)
      ? metrics.activeRmsDb
      : typeof metrics.rmsDb === 'number' && Number.isFinite(metrics.rmsDb)
      ? metrics.rmsDb
      : -18;
  const effActive = rawActive + gainShift;
  // Standard preset reference is ~ -18 dBFS active RMS. Shift thresholds smoothly if vocal deviates.
  if (effActive > -75 && effActive < -2) {
    const delta = Math.max(-24, Math.min(10, effActive - -18));
    fx.compressor.thresholdDb = Math.round(Math.max(-40, Math.min(-4, fx.compressor.thresholdDb + delta)));
    fx.deEsser.thresholdDb = Math.round(Math.max(-40, Math.min(-6, fx.deEsser.thresholdDb + delta)));
    if (typeof metrics.noiseFloorDb === 'number' && Number.isFinite(metrics.noiseFloorDb)) {
      const effNoise = metrics.noiseFloorDb + gainShift;
      // Keep gate safely at least 8 dB BELOW active voice so words never chop!
      const safeGate = Math.min(effActive - 8, effNoise + 5);
      fx.gate.thresholdDb = Math.round(Math.max(-72, Math.min(-24, safeGate)));
    } else {
      fx.gate.thresholdDb = Math.round(Math.max(-72, Math.min(-24, fx.gate.thresholdDb + delta)));
    }
  }
  return fx;
}
