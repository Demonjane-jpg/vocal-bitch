#pragma once

#include "vb/io/AudioBuffer.h"
#include "vb/pitch/PitchDetector.h"
#include "vb/pitch/VocalPitchProcessor.h"

#include <vector>

namespace vb {

struct HarmonyVoiceConfig {
    int intervalSemitones = 4; // +4 = major 3rd, +7 = 5th, +12 = octave, etc.
    bool scaleAware = true;
    int keyRoot = 0;
    uint16_t scaleMask = scale_masks::kMajor;
    float gainDb = -4.0f;
    float pan = 0.0f; // -1..+1
    float timingOffsetMs = 12.0f;
    float detuneCents = 6.0f;
    float formantShiftSemitones = 0.35f;
};

/**
 * Generates scale-aware vocal harmonies, decorrelated stereo doubles, and multi-voice choir ensembles.
 */
class VocalHarmonyEngine {
public:
    static AudioBuffer generateHarmonyVoice(
        const AudioBuffer& lead,
        const PitchAnalysisResult& analysis,
        const HarmonyVoiceConfig& cfg
    );

    static AudioBuffer generateMultiHarmonyMix(
        const AudioBuffer& lead,
        const PitchAnalysisResult& analysis,
        const std::vector<HarmonyVoiceConfig>& voices
    );

    static AudioBuffer generateStereoDoubler(
        const AudioBuffer& lead,
        const PitchAnalysisResult& analysis,
        float spread = 0.85f,
        float humanize = 0.6f
    );

    static AudioBuffer generateChoirEnsemble(
        const AudioBuffer& lead,
        const PitchAnalysisResult& analysis,
        int voiceCount = 6,
        float spread = 0.9f
    );
};

} // namespace vb
