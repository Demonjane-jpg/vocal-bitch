#pragma once

#include <cstddef>
#include <cstdint>

namespace vb {

struct NoiseGateParams {
    bool enabled = false;
    float thresholdDb = -48.0f;
    float attackMs = 2.0f;
    float holdMs = 60.0f;
    float releaseMs = 140.0f;
    float rangeDb = -36.0f;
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
};

} // namespace vb
