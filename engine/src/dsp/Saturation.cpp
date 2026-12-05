#include "vb/dsp/Saturation.h"
#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>

namespace vb {

void Saturation::prepare(uint32_t sampleRate) noexcept {
    sampleRate_ = clampSampleRate(sampleRate);
    toneLpf_.prepare(sampleRate_);
    dcBlocker_.prepare(sampleRate_);
    setParams(params_);
}

void Saturation::reset() noexcept {
    toneLpf_.reset();
    dcBlocker_.reset();
}

void Saturation::setParams(const SaturationParams& params) noexcept {
    const bool reEnabled = !params_.enabled && params.enabled;
    params_ = params;
    if (reEnabled) {
        reset();
    }
    const double toneHz = clampFiniteD(static_cast<double>(params_.toneHz), 1200.0, 20000.0, 12000.0);
    toneLpf_.configure(BiquadType::LowPass, toneHz, 0.0, kInvSqrt2D);
    dcBlocker_.configure(BiquadType::HighPass, 20.0, 0.0, kInvSqrt2D);
}

void Saturation::processBlock(float* interleavedStereo, size_t frameCount) noexcept {
    if (!params_.enabled || !interleavedStereo || frameCount == 0) return;

    const float driveDb = clampFinite(params_.driveDb, 0.0f, 24.0f, 0.0f);
    const float drive = dbToLinear(driveDb);
    const float warmth = clampFinite(params_.warmth, 0.0f, 1.0f, 0.0f);
    const float mix = clampFinite(params_.wetDryMix, 0.0f, 1.0f, 1.0f);

    // Monotonic asymmetric waveshaper: f(x) = tanh(drive * x + bias) - tanh(bias).
    // Strictly increasing for ALL finite x (never folds back / polarity-inverts hot signals > +6 dBFS).
    const float bias = warmth * 0.35f;
    const float tanhBias = std::tanh(bias);
    // Normalize small-signal slope smoothly toward unity at driveDb=0 while limiting hot output cleanly.
    const float sech2Bias = std::max(0.25f, 1.0f - tanhBias * tanhBias);
    const float norm = 1.0f / std::max(0.5f, drive * sech2Bias * (1.0f / (1.0f + 0.35f * (drive - 1.0f))));

    for (size_t i = 0; i < frameCount; ++i) {
        const float dryL = sanitizeSample(interleavedStereo[i * 2 + 0]);
        const float dryR = sanitizeSample(interleavedStereo[i * 2 + 1]);

        float satL = (std::tanh(dryL * drive + bias) - tanhBias) * norm;
        float satR = (std::tanh(dryR * drive + bias) - tanhBias) * norm;

        dcBlocker_.processStereo(satL, satR);

        float outL = dryL * (1.0f - mix) + satL * mix;
        float outR = dryR * (1.0f - mix) + satR * mix;
        // Apply tone filter post-mix when wet mix is active to avoid parallel 2nd-order phase cancellation.
        if (mix > 1e-4f && params_.toneHz < 19500.0f) {
            toneLpf_.processStereo(outL, outR);
        }

        interleavedStereo[i * 2 + 0] = sanitizeSample(outL);
        interleavedStereo[i * 2 + 1] = sanitizeSample(outR);
    }
}

} // namespace vb
