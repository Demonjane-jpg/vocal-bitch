#pragma once

#include "vb/io/AudioBuffer.h"
#include "vb/pitch/PitchDetector.h"

#include <cstdint>
#include <vector>

namespace vb {

namespace scale_masks {
constexpr uint16_t kChromatic = 0x0FFF;
constexpr uint16_t kMajor = 0x0AB5;          // 0,2,4,5,7,9,11
constexpr uint16_t kNaturalMinor = 0x05AD;   // 0,2,3,5,7,8,10
constexpr uint16_t kHarmonicMinor = 0x09AD;  // 0,2,3,5,7,8,11
constexpr uint16_t kPentatonicMajor = 0x0295;// 0,2,4,7,9
constexpr uint16_t kPentatonicMinor = 0x04A9;// 0,3,5,7,10
} // namespace scale_masks

struct NoteEditOverride {
    uint32_t noteId = 0;
    float pitchShiftSemitones = 0.0f;
    float fineCents = 0.0f;
    float vibratoDepthScale = 1.0f;
    float formantShiftSemitones = 0.0f;
    bool bypass = false;
};

struct PitchCorrectionConfig {
    int keyRoot = 0;
    uint16_t scaleMask = scale_masks::kChromatic;
    float strength = 0.85f;            // 0..1
    float retuneSpeedMs = 25.0f;       // 0 (robotic) .. 150 (natural)
    float humanize = 0.25f;            // 0..1
    float formantShiftSemitones = 0.0f;
    bool preserveFormants = true;
    float vibratoScale = 1.0f;         // 0..2
    float unvoicedConfidenceThreshold = 0.45f;
    std::vector<NoteEditOverride> noteEdits;
};

/**
 * High-quality Phase-Vocoder pitch shifter & vocal tuner with cepstral spectral-envelope
 * formant preservation, unvoiced consonant bypass, vibrato scaling, and per-note manual edits.
 */
class VocalPitchProcessor {
public:
    static float snapMidiToScale(float midiNote, int keyRoot, uint16_t scaleMask) noexcept;

    static AudioBuffer renderPitchCorrected(
        const AudioBuffer& input,
        const PitchAnalysisResult& analysis,
        const PitchCorrectionConfig& cfg
    );

    /**
     * Core frame-varying pitch-ratio & formant-ratio phase-vocoder processor.
     * pitchRatiosPerHop and formantRatiosPerHop are indexed per hop (hopSize = 256 @ 48k scaled).
     */
    static AudioBuffer renderWithRatioCurves(
        const AudioBuffer& input,
        const std::vector<float>& pitchRatios,
        const std::vector<float>& formantRatios,
        size_t hopSize = 256,
        size_t fftSize = 2048
    );
};

} // namespace vb
