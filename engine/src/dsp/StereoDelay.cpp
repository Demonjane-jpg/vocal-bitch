#include "vb/dsp/StereoDelay.h"
#include "vb/core/Types.h"

#include <algorithm>

namespace vb {

void StereoDelay::prepare(uint32_t sampleRate) noexcept {
    sampleRate_ = sampleRate > 0 ? sampleRate : 48000;
    const size_t maxSamples = static_cast<size_t>(sampleRate_) * 2 + 64;
    bufL_.assign(maxSamples, 0.0f);
    bufR_.assign(maxSamples, 0.0f);
    writeIdx_ = 0;
    fbLowCut_.prepare(sampleRate_);
    fbHighCut_.prepare(sampleRate_);
    setParams(params_);
}

void StereoDelay::reset() noexcept {
    std::fill(bufL_.begin(), bufL_.end(), 0.0f);
    std::fill(bufR_.begin(), bufR_.end(), 0.0f);
    writeIdx_ = 0;
    fbLowCut_.reset();
    fbHighCut_.reset();
}

void StereoDelay::setParams(const StereoDelayParams& params) noexcept {
    params_ = params;
    fbLowCut_.configure(BiquadType::HighPass, std::clamp(static_cast<double>(params_.lowCutHz), 20.0, 2000.0), 0.0, 0.707);
    fbHighCut_.configure(BiquadType::LowPass, std::clamp(static_cast<double>(params_.highCutHz), 1000.0, 20000.0), 0.0, 0.707);
}

void StereoDelay::processBlock(float* interleavedStereo, size_t frameCount) noexcept {
    if (!params_.enabled || !interleavedStereo || frameCount == 0 || bufL_.empty()) return;

    const size_t bufSize = bufL_.size();
    const size_t delaySamplesL = std::clamp<size_t>(
        static_cast<size_t>((params_.delayMsL * 0.001f) * static_cast<float>(sampleRate_)),
        1,
        bufSize - 2
    );
    const size_t delaySamplesR = std::clamp<size_t>(
        static_cast<size_t>((params_.delayMsR * 0.001f) * static_cast<float>(sampleRate_)),
        1,
        bufSize - 2
    );
    const float fb = std::clamp(params_.feedback, 0.0f, 0.92f);
    const float mix = std::clamp(params_.wetDryMix, 0.0f, 1.0f);

    for (size_t i = 0; i < frameCount; ++i) {
        const float dryL = interleavedStereo[i * 2 + 0];
        const float dryR = interleavedStereo[i * 2 + 1];

        const size_t readL = (writeIdx_ + bufSize - delaySamplesL) % bufSize;
        const size_t readR = (writeIdx_ + bufSize - delaySamplesR) % bufSize;

        const float tapL = bufL_[readL];
        const float tapR = bufR_[readR];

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

        interleavedStereo[i * 2 + 0] = sanitizeSample(dryL + tapL * mix);
        interleavedStereo[i * 2 + 1] = sanitizeSample(dryR + tapR * mix);
    }
}

} // namespace vb
