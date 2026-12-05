#include "vb/dsp/DeEsser.h"
#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>

namespace vb {

void DeEsser::prepare(uint32_t sampleRate) noexcept {
    sampleRate_ = clampSampleRate(sampleRate);
    sidechainBp_.prepare(sampleRate_);
    splitLp_.prepare(sampleRate_);
    splitHp_.prepare(sampleRate_);
    reset();
    setParams(params_);
}

void DeEsser::reset() noexcept {
    sidechainBp_.reset();
    splitLp_.reset();
    splitHp_.reset();
    env_ = 0.0f;
    gain_ = 1.0f;
}

void DeEsser::setParams(const DeEsserParams& params) noexcept {
    const bool reEnabled = !params_.enabled && params.enabled;
    params_ = params;
    if (reEnabled) {
        reset();
    }
    const double maxFc = static_cast<double>(sampleRate_) * 0.45;
    const double fc = clampFiniteD(static_cast<double>(params_.freqHz), 2000.0, std::min(12000.0, maxFc), 6500.0);
    const double splitFc = fc * 0.65;
    const double scQ = clampFiniteD(static_cast<double>(params_.q), 0.7, 6.0, 2.2);

    // LR2 crossover (Q = 0.5): low - high yields flat allpass sum (no +2.04 dB peak or 6 dB/oct bleed).
    splitLp_.configure(BiquadType::LowPass, splitFc, 0.0, 0.5);
    splitHp_.configure(BiquadType::HighPass, splitFc, 0.0, 0.5);
    // Constant 0 dB peak RBJ bandpass detector centered at sibilance frequency fc (no resonant HPF boost).
    sidechainBp_.configure(BiquadType::BandPass, fc, 0.0, scQ);
}

void DeEsser::processBlock(float* interleavedStereo, size_t frameCount) noexcept {
    if (!params_.enabled || !interleavedStereo || frameCount == 0) return;

    const float sr = static_cast<float>(sampleRate_);
    const float atk = std::exp(-1.0f / std::max(1.0f, 0.0015f * sr));
    const float rel = std::exp(-1.0f / std::max(1.0f, 0.045f * sr));
    const float gSmooth = std::exp(-1.0f / std::max(1.0f, 0.0005f * sr));
    const float threshDb = clampFinite(params_.thresholdDb, -80.0f, 12.0f, -22.0f);
    const float maxRedDb = clampFinite(params_.maxReductionDb, 0.0f, 24.0f, 8.0f);

    for (size_t i = 0; i < frameCount; ++i) {
        const float inL = sanitizeSample(interleavedStereo[i * 2 + 0]);
        const float inR = sanitizeSample(interleavedStereo[i * 2 + 1]);

        float scL = inL, scR = inR;
        sidechainBp_.processStereo(scL, scR);
        const float scLevel = std::max(std::abs(scL), std::abs(scR));
        const float coeff = (scLevel > env_) ? atk : rel;
        env_ = sanitizeSample(coeff * env_ + (1.0f - coeff) * scLevel);

        const float envDb = linearToDb(env_);
        float targetGain = 1.0f;
        if (envDb > threshDb) {
            const float overDb = envDb - threshDb;
            const float redDb = std::min(maxRedDb, overDb * 0.85f);
            targetGain = dbToLinear(-redDb);
        }

        gain_ = sanitizeSample(gSmooth * gain_ + (1.0f - gSmooth) * targetGain);
        if (gain_ > 1.0f) gain_ = 1.0f;

        float lowL = inL, lowR = inR;
        float highL = inL, highR = inR;
        splitLp_.processStereo(lowL, lowR);
        splitHp_.processStereo(highL, highR);

        // LR2 inverted high-band recombine: at unity gain_ == 1.0, |H_lp - H_hp| == 1.0 everywhere.
        interleavedStereo[i * 2 + 0] = sanitizeSample(lowL - highL * gain_);
        interleavedStereo[i * 2 + 1] = sanitizeSample(lowR - highR * gain_);
    }
}

} // namespace vb
