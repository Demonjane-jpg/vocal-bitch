#pragma once

#include "vb/dsp/BiquadFilter.h"
#include <cstddef>
#include <cstdint>

namespace vb {

struct DeEsserParams {
    bool enabled = false;
    float freqHz = 6500.0f;
    float q = 2.2f;
    float thresholdDb = -22.0f;
    float maxReductionDb = 8.0f;
};

/**
 * Split-band sidechain sibilance reducer. Detects sibilance energy via bandpass filter
 * and attenuates high-frequency harshness smoothly without dulling vocal fundamentals.
 */
class DeEsser {
public:
    void prepare(uint32_t sampleRate) noexcept;
    void reset() noexcept;
    void setParams(const DeEsserParams& params) noexcept;
    void processBlock(float* interleavedStereo, size_t frameCount) noexcept;

private:
    uint32_t sampleRate_ = 48000;
    DeEsserParams params_{};
    BiquadFilter sidechainBp_;
    BiquadFilter splitHp_;
    BiquadFilter splitLp_;
    float env_ = 0.0f;
    float gain_ = 1.0f;
};

} // namespace vb
