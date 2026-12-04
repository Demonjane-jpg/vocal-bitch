import { describe, expect, it } from 'vitest';
import { formatMidiNote } from '../src/renderer/widgets/MidiStudioWidget';
import { WIDGET_REGISTRY } from '../src/renderer/workspace/widgetRegistry';

describe('Stage 6 Studio Features', () => {
  it('formats MIDI note numbers cleanly across octaves', () => {
    expect(formatMidiNote(60)).toBe('C4');
    expect(formatMidiNote(64)).toBe('E4');
    expect(formatMidiNote(67)).toBe('G4');
    expect(formatMidiNote(72)).toBe('C5');
    expect(formatMidiNote(0)).toBe('C-1');
    expect(formatMidiNote(127)).toBe('G9');
  });

  it('registers all 32 Stage 1-6 studio widgets', () => {
    const keys = Object.keys(WIDGET_REGISTRY);
    expect(keys.length).toBeGreaterThanOrEqual(32);
    expect(keys).toEqual(
      expect.arrayContaining([
        'midi_studio',
        'sound_speech_studio',
        'lyric_visuals',
        'live_performance'
      ])
    );
  });
});
