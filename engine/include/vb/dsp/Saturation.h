#pragma once

#include "vb/dsp/BiquadFilter.h"
#include <cstddef>
#include <cstdint>

namespace vb {

struct SaturationParams {
    bool enabled = false;
    float driveDb = 3.0f;
    float warmth = 0.3f;
    float toneHz = 14000.0f;
    float wetDryMix = 0.45f;
};

class Saturation {
public:
    void prepare(uint32_t sampleRate) noexcept;
    void reset() noexcept;
    void setParams(const SaturationParams& params) noexcept;
    void processBlock(float* interleavedStereo, size_t frameCount) noexcept;

private:
    uint32_t sampleRate_ = 48000;
    SaturationParams params_{};
    BiquadFilter toneLpf_;
    BiquadFilter dcBlocker_;
};

} // namespace vb
