#include "vb/dsp/Saturation.h"
#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>

namespace vb {

void Saturation::prepare(uint32_t sampleRate) noexcept {
    sampleRate_ = sampleRate > 0 ? sampleRate : 48000;
    toneLpf_.prepare(sampleRate_);
    dcBlocker_.prepare(sampleRate_);
    setParams(params_);
}

void Saturation::reset() noexcept {
    toneLpf_.reset();
    dcBlocker_.reset();
}

void Saturation::setParams(const SaturationParams& params) noexcept {
    params_ = params;
    toneLpf_.configure(BiquadType::LowPass, std::clamp(static_cast<double>(params_.toneHz), 1200.0, 20000.0), 0.0, 0.707);
    dcBlocker_.configure(BiquadType::HighPass, 20.0, 0.0, 0.707);
}

void Saturation::processBlock(float* interleavedStereo, size_t frameCount) noexcept {
    if (!params_.enabled || !interleavedStereo || frameCount == 0) return;

    const float drive = dbToLinear(std::clamp(params_.driveDb, 0.0f, 24.0f));
    const float warmth = std::clamp(params_.warmth, 0.0f, 1.0f) * 0.25f;
    const float mix = std::clamp(params_.wetDryMix, 0.0f, 1.0f);
    const float norm = 1.0f / std::max(0.2f, std::tanh(drive));

    for (size_t i = 0; i < frameCount; ++i) {
        const float dryL = interleavedStereo[i * 2 + 0];
        const float dryR = interleavedStereo[i * 2 + 1];

        float satL = std::tanh(dryL * drive + warmth * dryL * dryL * drive) * norm;
        float satR = std::tanh(dryR * drive + warmth * dryR * dryR * drive) * norm;

        dcBlocker_.processStereo(satL, satR);
        toneLpf_.processStereo(satL, satR);

        interleavedStereo[i * 2 + 0] = sanitizeSample(dryL * (1.0f - mix) + satL * mix);
        interleavedStereo[i * 2 + 1] = sanitizeSample(dryR * (1.0f - mix) + satR * mix);
    }
}

} // namespace vb
