#include "vb/dsp/Compressor.h"
#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>

namespace vb {

void Compressor::prepare(uint32_t sampleRate) noexcept {
    sampleRate_ = sampleRate > 0 ? sampleRate : 48000;
    reset();
}

void Compressor::reset() noexcept {
    envSq_ = 0.0f;
    smoothGrDb_ = 0.0f;
    lastGainReductionDb_ = 0.0f;
}

void Compressor::setParams(const CompressorParams& params) noexcept {
    params_ = params;
}

void Compressor::processBlock(float* interleavedStereo, size_t frameCount) noexcept {
    if (!params_.enabled || !interleavedStereo || frameCount == 0) {
        lastGainReductionDb_ = 0.0f;
        return;
    }

    const float sr = static_cast<float>(sampleRate_);
    const float rmsAvg = std::exp(-1.0f / std::max(1.0f, 0.015f * sr));
    const float atk = std::exp(-1.0f / std::max(1.0f, (params_.attackMs * 0.001f) * sr));
    const float rel = std::exp(-1.0f / std::max(1.0f, (params_.releaseMs * 0.001f) * sr));
    const float thresh = params_.thresholdDb;
    const float ratio = std::max(1.0f, params_.ratio);
    const float knee = std::max(0.0f, params_.kneeDb);
    const float halfKnee = knee * 0.5f;
    const float makeupLin = dbToLinear(params_.makeupGainDb);
    const float mix = std::clamp(params_.wetDryMix, 0.0f, 1.0f);

    float maxGrBlock = 0.0f;

    for (size_t i = 0; i < frameCount; ++i) {
        const float dryL = interleavedStereo[i * 2 + 0];
        const float dryR = interleavedStereo[i * 2 + 1];

        // True symmetric 15ms RMS power detector, followed by attack/release GR ballistics
        const float instSq = 0.5f * (dryL * dryL + dryR * dryR);
        envSq_ = rmsAvg * envSq_ + (1.0f - rmsAvg) * instSq;

        const float envRms = std::sqrt(std::max(0.0f, envSq_));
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

        const float grMag = -grDb; // positive dB of reduction
        const float smCoeff = (grMag > smoothGrDb_) ? atk : rel;
        smoothGrDb_ = smCoeff * smoothGrDb_ + (1.0f - smCoeff) * grMag;
        if (smoothGrDb_ > maxGrBlock) maxGrBlock = smoothGrDb_;

        const float gain = dbToLinear(-smoothGrDb_) * makeupLin;
        const float wetL = dryL * gain;
        const float wetR = dryR * gain;

        interleavedStereo[i * 2 + 0] = sanitizeSample(dryL * (1.0f - mix) + wetL * mix);
        interleavedStereo[i * 2 + 1] = sanitizeSample(dryR * (1.0f - mix) + wetR * mix);
    }

    lastGainReductionDb_ = maxGrBlock;
}

} // namespace vb
