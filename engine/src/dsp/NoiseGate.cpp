#include "vb/dsp/NoiseGate.h"
#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>

namespace vb {

void NoiseGate::prepare(uint32_t sampleRate) noexcept {
    sampleRate_ = clampSampleRate(sampleRate);
    sidechainHpf_.prepare(sampleRate_);
    sidechainHpf_.configure(BiquadType::HighPass, 85.0, 0.0, kInvSqrt2D);
    reset();
}

void NoiseGate::reset() noexcept {
    env_ = 0.0f;
    currentGain_ = dbToLinear(clampFinite(params_.rangeDb, -96.0f, 0.0f, -24.0f));
    holdSamplesRemaining_ = 0;
    sidechainHpf_.reset();
}

void NoiseGate::setParams(const NoiseGateParams& params) noexcept {
    const bool reEnabled = !params_.enabled && params.enabled;
    params_ = params;
    if (reEnabled) {
        reset();
    }
}

void NoiseGate::processBlock(float* interleavedStereo, size_t frameCount) noexcept {
    if (!params_.enabled || !interleavedStereo || frameCount == 0) return;

    const float sr = static_cast<float>(sampleRate_);
    const float atkMs = clampFinite(params_.attackMs, 0.1f, 500.0f, 2.0f);
    const float relMs = clampFinite(params_.releaseMs, 5.0f, 3000.0f, 80.0f);
    const float holdMs = clampFinite(params_.holdMs, 0.0f, 5000.0f, 40.0f);
    const float detAtk = std::exp(-1.0f / std::max(1.0f, 0.0005f * sr));
    const float detRel = std::exp(-1.0f / std::max(1.0f, 0.008f * sr));
    const float atkCoeff = std::exp(-1.0f / std::max(1.0f, (atkMs * 0.001f) * sr));
    const float relCoeff = std::exp(-1.0f / std::max(1.0f, (relMs * 0.001f) * sr));
    const uint32_t holdSamples = static_cast<uint32_t>(holdMs * 0.001f * sr);

    const float threshDb = clampFinite(params_.thresholdDb, -96.0f, 12.0f, -45.0f);
    const float openThresh = dbToLinear(threshDb);
    const float closeThresh = dbToLinear(threshDb - 3.0f); // 3 dB hysteresis avoids gate chatter
    const float floorGain = dbToLinear(clampFinite(params_.rangeDb, -96.0f, 0.0f, -40.0f));

    for (size_t i = 0; i < frameCount; ++i) {
        const float l = sanitizeSample(interleavedStereo[i * 2 + 0]);
        const float r = sanitizeSample(interleavedStereo[i * 2 + 1]);
        // High-pass the detector sidechain at 85 Hz so desk bumps / HVAC rumble never trigger false gate openings.
        float scL = l;
        float scR = r;
        sidechainHpf_.processStereo(scL, scR);
        const float level = std::max(std::abs(scL), std::abs(scR));

        const float dCoeff = (level > env_) ? detAtk : detRel;
        env_ = sanitizeSample(dCoeff * env_ + (1.0f - dCoeff) * level);

        float targetGain = floorGain;
        if (env_ >= openThresh || (holdSamplesRemaining_ > 0 && env_ >= closeThresh)) {
            targetGain = 1.0f;
            holdSamplesRemaining_ = holdSamples;
        } else if (holdSamplesRemaining_ > 0) {
            targetGain = 1.0f;
            holdSamplesRemaining_--;
        }

        const float gCoeff = (targetGain > currentGain_) ? atkCoeff : relCoeff;
        currentGain_ = sanitizeSample(gCoeff * currentGain_ + (1.0f - gCoeff) * targetGain);

        interleavedStereo[i * 2 + 0] = sanitizeSample(l * currentGain_);
        interleavedStereo[i * 2 + 1] = sanitizeSample(r * currentGain_);
    }
}

} // namespace vb
