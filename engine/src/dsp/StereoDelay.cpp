#include "vb/dsp/StereoDelay.h"
#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>

namespace vb {

void StereoDelay::prepare(uint32_t sampleRate) {
    sampleRate_ = clampSampleRate(sampleRate);
    const size_t maxSamples = static_cast<size_t>(sampleRate_) * 2 + 64;
    bufL_.assign(maxSamples, 0.0f);
    bufR_.assign(maxSamples, 0.0f);
    writeIdx_ = 0;
    delayInit_ = false;
    fbLowCut_.prepare(sampleRate_);
    fbHighCut_.prepare(sampleRate_);
    setParams(params_);
}

void StereoDelay::reset() noexcept {
    std::fill(bufL_.begin(), bufL_.end(), 0.0f);
    std::fill(bufR_.begin(), bufR_.end(), 0.0f);
    writeIdx_ = 0;
    delayInit_ = false;
    fbLowCut_.reset();
    fbHighCut_.reset();
}

void StereoDelay::setParams(const StereoDelayParams& params) noexcept {
    const bool reEnabled = !params_.enabled && params.enabled;
    params_ = params;
    if (reEnabled) {
        reset();
    }
    const double lowCut = clampFiniteD(static_cast<double>(params_.lowCutHz), 20.0, 2000.0, 250.0);
    const double highCut = clampFiniteD(static_cast<double>(params_.highCutHz), 1000.0, 20000.0, 5500.0);
    fbLowCut_.configure(BiquadType::HighPass, lowCut, 0.0, kInvSqrt2D);
    fbHighCut_.configure(BiquadType::LowPass, highCut, 0.0, kInvSqrt2D);
}

void StereoDelay::processBlock(float* interleavedStereo, size_t frameCount) noexcept {
    if (!params_.enabled || !interleavedStereo || frameCount == 0 || bufL_.size() < 4) return;

    const size_t bufSize = bufL_.size();
    const float sr = static_cast<float>(sampleRate_);
    const float maxDelaySamp = static_cast<float>(bufSize - 3);
    // Clamp in float BEFORE any unsigned conversion to prevent negative/NaN/Inf UB.
    const float targetDelayL = std::clamp(
        clampFinite(params_.delayMsL, 0.1f, 2000.0f, 240.0f) * 0.001f * sr,
        1.0f,
        maxDelaySamp
    );
    const float targetDelayR = std::clamp(
        clampFinite(params_.delayMsR, 0.1f, 2000.0f, 360.0f) * 0.001f * sr,
        1.0f,
        maxDelaySamp
    );
    if (!delayInit_) {
        smoothedDelayL_ = targetDelayL;
        smoothedDelayR_ = targetDelayR;
        delayInit_ = true;
    }

    const float delaySmooth = std::exp(-1.0f / std::max(1.0f, 0.015f * sr));
    const float fb = clampFinite(params_.feedback, 0.0f, 0.92f, 0.25f);
    const float mix = clampFinite(params_.wetDryMix, 0.0f, 1.0f, 0.16f);
    const float dryGain = 1.0f - mix; // True 100% wet at wetDryMix == 1.0 (safe for aux sends).

    auto readLinear = [bufSize](const std::vector<float>& buf, size_t writeIdx, float delaySamp) noexcept -> float {
        const size_t d0 = static_cast<size_t>(delaySamp);
        const float frac = delaySamp - static_cast<float>(d0);
        const size_t i0 = (writeIdx + bufSize - d0) % bufSize;
        const size_t i1 = (writeIdx + bufSize - (d0 + 1)) % bufSize;
        return buf[i0] * (1.0f - frac) + buf[i1] * frac;
    };

    for (size_t i = 0; i < frameCount; ++i) {
        const float dryL = sanitizeSample(interleavedStereo[i * 2 + 0]);
        const float dryR = sanitizeSample(interleavedStereo[i * 2 + 1]);

        smoothedDelayL_ = delaySmooth * smoothedDelayL_ + (1.0f - delaySmooth) * targetDelayL;
        smoothedDelayR_ = delaySmooth * smoothedDelayR_ + (1.0f - delaySmooth) * targetDelayR;

        const float tapL = readLinear(bufL_, writeIdx_, std::clamp(smoothedDelayL_, 1.0f, maxDelaySamp));
        const float tapR = readLinear(bufR_, writeIdx_, std::clamp(smoothedDelayR_, 1.0f, maxDelaySamp));

        float fbL = tapL;
        float fbR = tapR;
        fbLowCut_.processStereo(fbL, fbR);
        fbHighCut_.processStereo(fbL, fbR);

        if (params_.pingPong) {
            const float monoIn = 0.5f * (dryL + dryR);
            bufL_[writeIdx_] = sanitizeSample(monoIn + fbR * fb);
            bufR_[writeIdx_] = sanitizeSample(fbL * fb);
        } else {
            bufL_[writeIdx_] = sanitizeSample(dryL + fbL * fb);
            bufR_[writeIdx_] = sanitizeSample(dryR + fbR * fb);
        }

        writeIdx_ = (writeIdx_ + 1) % bufSize;

        interleavedStereo[i * 2 + 0] = sanitizeSample(dryL * dryGain + tapL * mix);
        interleavedStereo[i * 2 + 1] = sanitizeSample(dryR * dryGain + tapR * mix);
    }
}

} // namespace vb
