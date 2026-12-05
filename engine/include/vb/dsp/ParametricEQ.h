#pragma once

#include "vb/dsp/BiquadFilter.h"
#include <cstddef>
#include <cstdint>

namespace vb {

struct EqBandParams {
    bool enabled = true;
    double freqHz = 1000.0;
    double gainDb = 0.0;
    double q = 1.0;
};

struct ParametricEqParams {
    bool enabled = false;
    EqBandParams hpf{true, 85.0, 0.0, 0.707};
    EqBandParams lowShelf{true, 180.0, 0.0, 0.707};
    EqBandParams mid1{true, 800.0, 0.0, 1.2};
    EqBandParams mid2{true, 3200.0, 0.0, 1.1};
    EqBandParams highShelf{true, 9500.0, 0.0, 0.707};
};

class ParametricEQ {
public:
    void prepare(uint32_t sampleRate) noexcept;
    void reset() noexcept;
    void setParams(const ParametricEqParams& params) noexcept;
    void processBlock(float* interleavedStereo, size_t frameCount) noexcept;

private:
    uint32_t sampleRate_ = 48000;
    ParametricEqParams params_{};
    BiquadFilter hpf_;
    BiquadFilter lowShelf_;
    BiquadFilter mid1_;
    BiquadFilter mid2_;
    BiquadFilter highShelf_;
};

} // namespace vb
