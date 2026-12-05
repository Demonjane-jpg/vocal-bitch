#pragma once

#include "vb/dsp/BiquadFilter.h"
#include <cstddef>
#include <cstdint>
#include <vector>

namespace vb {

struct StereoDelayParams {
    bool enabled = false;
    float delayMsL = 240.0f;
    float delayMsR = 360.0f;
    bool pingPong = true;
    float feedback = 0.25f;
    float lowCutHz = 250.0f;
    float highCutHz = 5500.0f;
    float wetDryMix = 0.16f;
};

class StereoDelay {
public:
    void prepare(uint32_t sampleRate);
    void reset() noexcept;
    void setParams(const StereoDelayParams& params) noexcept;
    void processBlock(float* interleavedStereo, size_t frameCount) noexcept;

private:
    uint32_t sampleRate_ = 48000;
    StereoDelayParams params_{};
    std::vector<float> bufL_;
    std::vector<float> bufR_;
    size_t writeIdx_ = 0;
    float smoothedDelayL_ = 0.0f;
    float smoothedDelayR_ = 0.0f;
    bool delayInit_ = false;
    BiquadFilter fbLowCut_;
    BiquadFilter fbHighCut_;
};

} // namespace vb
