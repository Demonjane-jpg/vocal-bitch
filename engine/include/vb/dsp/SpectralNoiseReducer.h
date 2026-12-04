#pragma once

#include "vb/io/AudioBuffer.h"
#include <cstdint>
#include <vector>

namespace vb {

struct NoiseProfile {
    uint32_t sampleRate = 48000;
    size_t fftSize = 1024;
    std::vector<float> magnitudeBins; // fftSize / 2 + 1
};

struct DenoiseResult {
    bool ok = false;
    AudioBuffer cleanedBuffer;
    float estimatedInputNoiseFloorDb = -120.0f;
    float estimatedOutputNoiseFloorDb = -120.0f;
    float estimatedSnrImprovementDb = 0.0f;
};

struct ClipAnalysisMetrics {
    float peakDb = -120.0f;
    float rmsDb = -120.0f;
    uint64_t clippingSamples = 0;
    float estimatedNoiseFloorDb = -120.0f;
    float silenceRatio = 0.0f;
};

/**
 * Offline Hann-windowed STFT Wiener/spectral-subtraction noise reducer + DC/rumble cleanup
 * and objective technical clip quality analyzer.
 */
class SpectralNoiseReducer {
public:
    static NoiseProfile captureNoiseProfile(
        const AudioBuffer& buffer,
        int64_t startSample,
        int64_t endSample,
        size_t fftSize = 1024
    );

    static DenoiseResult reduceNoise(
        const AudioBuffer& input,
        const NoiseProfile& profile,
        float strength = 0.7f,
        float floorDb = -28.0f,
        bool removeDcAndRumble = true
    );

    static ClipAnalysisMetrics analyzeMetrics(
        const AudioBuffer& buffer,
        int64_t startSample = 0,
        int64_t endSample = -1
    );
};

} // namespace vb
