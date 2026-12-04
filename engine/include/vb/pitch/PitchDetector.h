#pragma once

#include "vb/io/AudioBuffer.h"
#include <cstdint>
#include <vector>

namespace vb {

struct PitchFrame {
    int64_t samplePos = 0;
    float freqHz = 0.0f;
    float midiNote = 0.0f;
    float confidence = 0.0f;
    bool voiced = false;
};

struct DetectedNote {
    uint32_t id = 0;
    int64_t startSample = 0;
    int64_t endSample = 0;
    float meanMidiNote = 0.0f;
    float pitchDriftCents = 0.0f;
    float vibratoRateHz = 0.0f;
    float vibratoDepthCents = 0.0f;
    float confidence = 0.0f;
};

struct PitchAnalysisResult {
    uint32_t sampleRate = 48000;
    uint32_t hopSamples = 256;
    std::vector<PitchFrame> frames;
    std::vector<DetectedNote> notes;
    int detectedKeyRoot = 0; // 0 = C .. 11 = B
    bool detectedIsMinor = false;
};

/**
 * YIN fundamental frequency detector + sung note segmentation, vibrato analysis,
 * and Krumhansl-Schmuckler musical key estimator.
 */
class PitchDetector {
public:
    static PitchAnalysisResult analyzePitch(
        const AudioBuffer& buffer,
        uint32_t hopSamples = 256,
        uint32_t windowSamples = 2048
    );

    static float freqToMidi(float freqHz) noexcept;
    static float midiToFreq(float midi) noexcept;
};

} // namespace vb
