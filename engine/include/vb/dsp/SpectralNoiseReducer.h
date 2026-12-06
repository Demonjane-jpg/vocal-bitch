#pragma once

#include "vb/io/AudioBuffer.h"
#include <cstdint>
#include <vector>

namespace vb {

struct NoiseProfile {
    uint32_t sampleRate = 48000;
    size_t fftSize = 2048;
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
    float activeRmsDb = -120.0f;
    uint64_t clippingSamples = 0;
    float estimatedNoiseFloorDb = -120.0f;
    float silenceRatio = 0.0f;
    float detectedBandwidthHz = 0.0f;
    float mudEnergyRatio = 0.0f;      // 80-300 Hz share of total voice-band energy
    float presenceEnergyRatio = 0.0f; // 2.5-7 kHz share
    float airEnergyRatio = 0.0f;      // 8-20 kHz share
};

/**
 * Offline Hann-windowed STFT decision-directed Ephraim-Malah MMSE/Wiener noise reducer
 * with spectral gain smoothing (zero watery musical noise), automatic quietest-frame
 * noise profile discovery, DC/rumble cleanup, and objective spectral quality analysis.
 */
class SpectralNoiseReducer {
public:
    static NoiseProfile captureNoiseProfile(
        const AudioBuffer& buffer,
        int64_t startSample,
        int64_t endSample,
        size_t fftSize = 2048
    );

    /**
     * Automatically finds the quietest 12% of STFT frames across the entire recording
     * so singing at sample 0 is NEVER falsely captured as room noise.
     */
    static NoiseProfile autoCaptureNoiseProfile(
        const AudioBuffer& buffer,
        size_t fftSize = 2048
    );

    static DenoiseResult reduceNoise(
        const AudioBuffer& input,
        const NoiseProfile& profile,
        float strength = 0.65f,
        float floorDb = -24.0f,
        bool removeDcAndRumble = true
    );

    static ClipAnalysisMetrics analyzeMetrics(
        const AudioBuffer& buffer,
        int64_t startSample = 0,
        int64_t endSample = -1
    );
};

} // namespace vb
