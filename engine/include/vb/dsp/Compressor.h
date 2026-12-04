#pragma once

#include <cstddef>
#include <cstdint>

namespace vb {

struct CompressorParams {
    bool enabled = false;
    float thresholdDb = -18.0f;
    float ratio = 3.2f;
    float attackMs = 8.0f;
    float releaseMs = 95.0f;
    float kneeDb = 4.0f;
    float makeupGainDb = 2.5f;
    float wetDryMix = 1.0f;
};

class Compressor {
public:
    void prepare(uint32_t sampleRate) noexcept;
    void reset() noexcept;
    void setParams(const CompressorParams& params) noexcept;
    void processBlock(float* interleavedStereo, size_t frameCount) noexcept;

    float lastGainReductionDb() const noexcept { return lastGainReductionDb_; }

private:
    uint32_t sampleRate_ = 48000;
    CompressorParams params_{};
    float envSq_ = 0.0f;
    float smoothGrDb_ = 0.0f;
    float lastGainReductionDb_ = 0.0f;
};

} // namespace vb
