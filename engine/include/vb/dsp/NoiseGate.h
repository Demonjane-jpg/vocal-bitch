#pragma once

#include "vb/dsp/BiquadFilter.h"
#include <cstddef>
#include <cstdint>

namespace vb {

struct NoiseGateParams {
    bool enabled = false;
    float thresholdDb = -54.0f;
    float attackMs = 3.0f;
    float holdMs = 80.0f;
    float releaseMs = 160.0f;
    float rangeDb = -24.0f;
};

class NoiseGate {
public:
    void prepare(uint32_t sampleRate) noexcept;
    void reset() noexcept;
    void setParams(const NoiseGateParams& params) noexcept;
    void processBlock(float* interleavedStereo, size_t frameCount) noexcept;

private:
    uint32_t sampleRate_ = 48000;
    NoiseGateParams params_{};
    float env_ = 0.0f;
    float currentGain_ = 1.0f;
    uint32_t holdSamplesRemaining_ = 0;
    BiquadFilter sidechainHpf_;
};

} // namespace vb
