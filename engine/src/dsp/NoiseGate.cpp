#include "vb/dsp/NoiseGate.h"
#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>

namespace vb {

void NoiseGate::prepare(uint32_t sampleRate) noexcept {
    sampleRate_ = sampleRate > 0 ? sampleRate : 48000;
    reset();
}

void NoiseGate::reset() noexcept {
    env_ = 0.0f;
    currentGain_ = 1.0f;
    holdSamplesRemaining_ = 0;
}

void NoiseGate::setParams(const NoiseGateParams& params) noexcept {
    params_ = params;
}

void NoiseGate::processBlock(float* interleavedStereo, size_t frameCount) noexcept {
    if (!params_.enabled || !interleavedStereo || frameCount == 0) return;

    const float sr = static_cast<float>(sampleRate_);
    const float atkCoeff = std::exp(-1.0f / std::max(1.0f, (params_.attackMs * 0.001f) * sr));
    const float relCoeff = std::exp(-1.0f / std::max(1.0f, (params_.releaseMs * 0.001f) * sr));
    const uint32_t holdSamples = static_cast<uint32_t>(std::max(0.0f, (params_.holdMs * 0.001f) * sr));
    const float threshLin = dbToLinear(params_.thresholdDb);
    const float floorGain = dbToLinear(params_.rangeDb);

    for (size_t i = 0; i < frameCount; ++i) {
        const float l = interleavedStereo[i * 2 + 0];
        const float r = interleavedStereo[i * 2 + 1];
        const float level = std::max(std::abs(l), std::abs(r));

        if (level > env_) {
            env_ = atkCoeff * env_ + (1.0f - atkCoeff) * level;
        } else {
            env_ = relCoeff * env_ + (1.0f - relCoeff) * level;
        }

        float targetGain = floorGain;
        if (env_ >= threshLin) {
            targetGain = 1.0f;
            holdSamplesRemaining_ = holdSamples;
        } else if (holdSamplesRemaining_ > 0) {
            targetGain = 1.0f;
            holdSamplesRemaining_--;
        }

        const float gCoeff = (targetGain > currentGain_) ? atkCoeff : relCoeff;
        currentGain_ = gCoeff * currentGain_ + (1.0f - gCoeff) * targetGain;

        interleavedStereo[i * 2 + 0] = sanitizeSample(l * currentGain_);
        interleavedStereo[i * 2 + 1] = sanitizeSample(r * currentGain_);
    }
}

} // namespace vb
