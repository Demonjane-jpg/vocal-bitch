#include "vb/dsp/Compressor.h"
#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>

namespace vb {

void Compressor::prepare(uint32_t sampleRate) noexcept {
    sampleRate_ = clampSampleRate(sampleRate);
    reset();
}

void Compressor::reset() noexcept {
    envSq_ = 0.0f;
    smoothGrDb_ = 0.0f;
    lastGainReductionDb_ = 0.0f;
}

void Compressor::setParams(const CompressorParams& params) noexcept {
    const bool reEnabled = !params_.enabled && params.enabled;
    params_ = params;
    if (reEnabled) {
        reset();
    }
}

void Compressor::processBlock(float* interleavedStereo, size_t frameCount) noexcept {
    if (!params_.enabled || !interleavedStereo || frameCount == 0) {
        lastGainReductionDb_ = 0.0f;
        return;
    }

    const float sr = static_cast<float>(sampleRate_);
    const float atkMs = clampFinite(params_.attackMs, 0.1f, 500.0f, 8.0f);
    const float relMs = clampFinite(params_.releaseMs, 5.0f, 3000.0f, 90.0f);
    // Keep RMS integration window bounded by attack time so fast attacks react accurately.
    const float rmsSec = std::clamp(atkMs * 0.001f, 0.001f, 0.015f);
    const float rmsAvg = std::exp(-1.0f / std::max(1.0f, rmsSec * sr));
    const float atk = std::exp(-1.0f / std::max(1.0f, (atkMs * 0.001f) * sr));
    const float rel = std::exp(-1.0f / std::max(1.0f, (relMs * 0.001f) * sr));
    const float thresh = clampFinite(params_.thresholdDb, -80.0f, 24.0f, -18.0f);
    const float ratio = clampFinite(params_.ratio, 1.0f, 50.0f, 4.0f);
    const float knee = clampFinite(params_.kneeDb, 0.0f, 36.0f, 4.0f);
    const float halfKnee = knee * 0.5f;
    const float makeupLin = dbToLinear(clampFinite(params_.makeupGainDb, -36.0f, 36.0f, 0.0f));
    const float mix = clampFinite(params_.wetDryMix, 0.0f, 1.0f, 1.0f);

    float maxGrBlock = 0.0f;

    for (size_t i = 0; i < frameCount; ++i) {
        const float dryL = sanitizeSample(interleavedStereo[i * 2 + 0]);
        const float dryR = sanitizeSample(interleavedStereo[i * 2 + 1]);

        // Compute power in double to prevent float32 overflow on hot signals (> 1.84e19f).
        const double dL = std::clamp(static_cast<double>(dryL), -1e6, 1e6);
        const double dR = std::clamp(static_cast<double>(dryR), -1e6, 1e6);
        const float instSq = sanitizeSample(static_cast<float>(0.5 * (dL * dL + dR * dR)));
        envSq_ = sanitizeSample(rmsAvg * envSq_ + (1.0f - rmsAvg) * instSq);
        if (envSq_ < 0.0f) envSq_ = 0.0f;

        const float envRms = std::sqrt(envSq_);
        // Align sine RMS (+3.0103 dB) to peak dBFS scale
        const float envDb = linearToDb(envRms) + 3.0103f;

        float grDb = 0.0f;
        const float over = envDb - thresh;
        if (knee > 0.01f && over > -halfKnee && over < halfKnee) {
            const float x = over + halfKnee;
            grDb = ((1.0f / ratio) - 1.0f) * (x * x) / (2.0f * knee);
        } else if (over >= halfKnee) {
            grDb = over * ((1.0f / ratio) - 1.0f);
        }

        const float grMag = clampFinite(-grDb, 0.0f, 96.0f, 0.0f);
        const float smCoeff = (grMag > smoothGrDb_) ? atk : rel;
        smoothGrDb_ = sanitizeSample(smCoeff * smoothGrDb_ + (1.0f - smCoeff) * grMag);
        if (smoothGrDb_ > maxGrBlock) maxGrBlock = smoothGrDb_;

        const float gain = dbToLinear(-smoothGrDb_) * makeupLin;
        const float wetL = dryL * gain;
        const float wetR = dryR * gain;

        interleavedStereo[i * 2 + 0] = sanitizeSample(dryL * (1.0f - mix) + wetL * mix);
        interleavedStereo[i * 2 + 1] = sanitizeSample(dryR * (1.0f - mix) + wetR * mix);
    }

    lastGainReductionDb_ = sanitizeSample(maxGrBlock);
}

} // namespace vb
