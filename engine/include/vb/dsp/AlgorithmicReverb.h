#pragma once

#include "vb/dsp/BiquadFilter.h"
#include <array>
#include <cstddef>
#include <cstdint>
#include <vector>

namespace vb {

struct AlgorithmicReverbParams {
    bool enabled = false;
    float roomSize = 0.55f;
    float damping = 0.45f;
    float preDelayMs = 22.0f;
    float lowCutHz = 180.0f;
    float width = 0.85f;
    float wetDryMix = 0.20f;
};

/**
 * Pre-allocated modulated stereo studio plate/room reverb with early reflections,
 * subtle per-comb sinusoidal LFO chorus (eliminating metallic Schroeder ringing),
 * and high-frequency tail damping. Zero heap allocations inside processBlock().
 */
class AlgorithmicReverb {
public:
    static constexpr size_t kNumCombs = 8;
    static constexpr size_t kNumAllpass = 4;
    static constexpr size_t kNumEarlyTaps = 6;

    void prepare(uint32_t sampleRate);
    void reset() noexcept;
    void setParams(const AlgorithmicReverbParams& params) noexcept;
    void processBlock(float* interleavedStereo, size_t frameCount) noexcept;

private:
    struct Comb {
        std::vector<float> buf;
        size_t idx = 0;
        size_t baseDelay = 0;
        float filterStore = 0.0f;
        float lfoPhase = 0.0f;
        float lfoInc = 0.0f;
        float modDepthSamples = 0.0f;
    };
    struct Allpass {
        std::vector<float> buf;
        size_t idx = 0;
    };

    uint32_t sampleRate_ = 48000;
    AlgorithmicReverbParams params_{};
    std::vector<float> preDelayL_;
    std::vector<float> preDelayR_;
    size_t preDelayIdx_ = 0;

    std::vector<float> erBufL_;
    std::vector<float> erBufR_;
    size_t erIdx_ = 0;
    std::array<size_t, kNumEarlyTaps> erTapsL_{};
    std::array<size_t, kNumEarlyTaps> erTapsR_{};

    std::array<Comb, kNumCombs> combsL_;
    std::array<Comb, kNumCombs> combsR_;
    std::array<Allpass, kNumAllpass> allpassL_;
    std::array<Allpass, kNumAllpass> allpassR_;
    BiquadFilter inputLowCut_;
    BiquadFilter tailHighCut_;
};

} // namespace vb
