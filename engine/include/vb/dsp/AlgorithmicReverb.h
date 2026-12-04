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
 * Pre-allocated stereo Schroeder/Freeverb-style studio/plate reverb.
 * Zero heap allocations inside processBlock().
 */
class AlgorithmicReverb {
public:
    static constexpr size_t kNumCombs = 8;
    static constexpr size_t kNumAllpass = 4;

    void prepare(uint32_t sampleRate) noexcept;
    void reset() noexcept;
    void setParams(const AlgorithmicReverbParams& params) noexcept;
    void processBlock(float* interleavedStereo, size_t frameCount) noexcept;

private:
    struct Comb {
        std::vector<float> buf;
        size_t idx = 0;
        float filterStore = 0.0f;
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

    std::array<Comb, kNumCombs> combsL_;
    std::array<Comb, kNumCombs> combsR_;
    std::array<Allpass, kNumAllpass> allpassL_;
    std::array<Allpass, kNumAllpass> allpassR_;
    BiquadFilter inputLowCut_;
};

} // namespace vb
