#include "vb/dsp/DeEsser.h"
#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>

namespace vb {

void DeEsser::prepare(uint32_t sampleRate) noexcept {
    sampleRate_ = sampleRate > 0 ? sampleRate : 48000;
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
    params_ = params;
    const double fc = std::clamp(static_cast<double>(params_.freqHz), 2500.0, 12000.0);
    // Bandpass approximation using HighPass -> LowPass or Peak filter? Wait: BiquadFilter has Notch/Peak/HP/LP.
    // Let's isolate the sibilance band cleanly via splitHp_ (HPF at fc * 0.65) and splitLp_ (LPF at fc * 0.65)!
    splitLp_.configure(BiquadType::LowPass, fc * 0.65, 0.0, 0.707);
    splitHp_.configure(BiquadType::HighPass, fc * 0.65, 0.0, 0.707);
    sidechainBp_.configure(BiquadType::HighPass, fc * 0.75, 0.0, std::clamp(static_cast<double>(params_.q), 0.7, 6.0));
}

void DeEsser::processBlock(float* interleavedStereo, size_t frameCount) noexcept {
    if (!params_.enabled || !interleavedStereo || frameCount == 0) return;

    const float sr = static_cast<float>(sampleRate_);
    const float atk = std::exp(-1.0f / std::max(1.0f, 0.0015f * sr));
    const float rel = std::exp(-1.0f / std::max(1.0f, 0.045f * sr));
    const float threshDb = params_.thresholdDb;
    const float maxRedDb = std::clamp(params_.maxReductionDb, 0.0f, 24.0f);

    for (size_t i = 0; i < frameCount; ++i) {
        const float inL = interleavedStereo[i * 2 + 0];
        const float inR = interleavedStereo[i * 2 + 1];

        // Sidechain detection on sibilant highs
        float scL = inL, scR = inR;
        sidechainBp_.processStereo(scL, scR);
        const float scLevel = std::max(std::abs(scL), std::abs(scR));
        const float coeff = (scLevel > env_) ? atk : rel;
        env_ = coeff * env_ + (1.0f - coeff) * scLevel;

        const float envDb = linearToDb(env_);
        float targetGain = 1.0f;
        if (envDb > threshDb) {
            const float overDb = envDb - threshDb;
            const float redDb = std::min(maxRedDb, overDb * 0.85f);
            targetGain = dbToLinear(-redDb);
        }

        gain_ = 0.85f * gain_ + 0.15f * targetGain;

        float lowL = inL, lowR = inR;
        splitLp_.processStereo(lowL, lowR);
        const float highL = inL - lowL;
        const float highR = inR - lowR;

        interleavedStereo[i * 2 + 0] = sanitizeSample(lowL + highL * gain_);
        interleavedStereo[i * 2 + 1] = sanitizeSample(lowR + highR * gain_);
    }
}

} // namespace vb
