#include "vb/dsp/AlgorithmicReverb.h"
#include "vb/core/Types.h"

#include <algorithm>

namespace vb {

namespace {
constexpr std::array<size_t, AlgorithmicReverb::kNumCombs> kCombTunings44k = {
    1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617
};
constexpr std::array<size_t, AlgorithmicReverb::kNumAllpass> kAllpassTunings44k = {
    556, 441, 341, 225
};
constexpr size_t kStereoSpread = 23;
} // namespace

void AlgorithmicReverb::prepare(uint32_t sampleRate) noexcept {
    sampleRate_ = sampleRate > 0 ? sampleRate : 48000;
    const double scale = static_cast<double>(sampleRate_) / 44100.0;

    const size_t maxPreDelay = static_cast<size_t>(sampleRate_ * 0.12) + 8;
    preDelayL_.assign(maxPreDelay, 0.0f);
    preDelayR_.assign(maxPreDelay, 0.0f);
    preDelayIdx_ = 0;

    for (size_t c = 0; c < kNumCombs; ++c) {
        const size_t lenL = std::max<size_t>(32, static_cast<size_t>(kCombTunings44k[c] * scale));
        const size_t lenR = std::max<size_t>(32, static_cast<size_t>((kCombTunings44k[c] + kStereoSpread) * scale));
        combsL_[c].buf.assign(lenL, 0.0f);
        combsL_[c].idx = 0;
        combsL_[c].filterStore = 0.0f;
        combsR_[c].buf.assign(lenR, 0.0f);
        combsR_[c].idx = 0;
        combsR_[c].filterStore = 0.0f;
    }

    for (size_t a = 0; a < kNumAllpass; ++a) {
        const size_t lenL = std::max<size_t>(16, static_cast<size_t>(kAllpassTunings44k[a] * scale));
        const size_t lenR = std::max<size_t>(16, static_cast<size_t>((kAllpassTunings44k[a] + kStereoSpread) * scale));
        allpassL_[a].buf.assign(lenL, 0.0f);
        allpassL_[a].idx = 0;
        allpassR_[a].buf.assign(lenR, 0.0f);
        allpassR_[a].idx = 0;
    }

    inputLowCut_.prepare(sampleRate_);
    setParams(params_);
}

void AlgorithmicReverb::reset() noexcept {
    std::fill(preDelayL_.begin(), preDelayL_.end(), 0.0f);
    std::fill(preDelayR_.begin(), preDelayR_.end(), 0.0f);
    preDelayIdx_ = 0;
    for (auto& c : combsL_) {
        std::fill(c.buf.begin(), c.buf.end(), 0.0f);
        c.idx = 0;
        c.filterStore = 0.0f;
    }
    for (auto& c : combsR_) {
        std::fill(c.buf.begin(), c.buf.end(), 0.0f);
        c.idx = 0;
        c.filterStore = 0.0f;
    }
    for (auto& a : allpassL_) {
        std::fill(a.buf.begin(), a.buf.end(), 0.0f);
        a.idx = 0;
    }
    for (auto& a : allpassR_) {
        std::fill(a.buf.begin(), a.buf.end(), 0.0f);
        a.idx = 0;
    }
    inputLowCut_.reset();
}

void AlgorithmicReverb::setParams(const AlgorithmicReverbParams& params) noexcept {
    params_ = params;
    inputLowCut_.configure(BiquadType::HighPass, std::clamp(static_cast<double>(params_.lowCutHz), 20.0, 2000.0), 0.0, 0.707);
}

void AlgorithmicReverb::processBlock(float* interleavedStereo, size_t frameCount) noexcept {
    if (!params_.enabled || !interleavedStereo || frameCount == 0 || preDelayL_.empty()) return;

    const float feedback = 0.70f + std::clamp(params_.roomSize, 0.0f, 1.0f) * 0.275f;
    const float damp1 = std::clamp(params_.damping, 0.0f, 1.0f) * 0.45f;
    const float damp2 = 1.0f - damp1;
    const float width = std::clamp(params_.width, 0.0f, 1.0f);
    const float wet = std::clamp(params_.wetDryMix, 0.0f, 1.0f);
    const float dryGain = 1.0f - wet * 0.35f;
    const float wet1 = wet * (0.5f + width * 0.5f) * 0.03f;
    const float wet2 = wet * (0.5f - width * 0.5f) * 0.03f;

    const size_t preBufLen = preDelayL_.size();
    const size_t preSamples = std::clamp<size_t>(
        static_cast<size_t>((params_.preDelayMs * 0.001f) * static_cast<float>(sampleRate_)),
        0,
        preBufLen - 2
    );

    for (size_t i = 0; i < frameCount; ++i) {
        const float dryL = interleavedStereo[i * 2 + 0];
        const float dryR = interleavedStereo[i * 2 + 1];

        float inL = dryL;
        float inR = dryR;
        inputLowCut_.processStereo(inL, inR);
        const float mono = (inL + inR) * 0.5f;

        preDelayL_[preDelayIdx_] = mono;
        preDelayR_[preDelayIdx_] = mono;
        const size_t preRead = (preDelayIdx_ + preBufLen - preSamples) % preBufLen;
        const float delayedInL = preDelayL_[preRead];
        const float delayedInR = preDelayR_[preRead];
        preDelayIdx_ = (preDelayIdx_ + 1) % preBufLen;

        float outL = 0.0f;
        float outR = 0.0f;

        for (size_t c = 0; c < kNumCombs; ++c) {
            auto& cl = combsL_[c];
            const float yL = cl.buf[cl.idx];
            cl.filterStore = sanitizeSample(yL * damp2 + cl.filterStore * damp1);
            cl.buf[cl.idx] = sanitizeSample(delayedInL + cl.filterStore * feedback);
            cl.idx = (cl.idx + 1) % cl.buf.size();
            outL += yL;

            auto& cr = combsR_[c];
            const float yR = cr.buf[cr.idx];
            cr.filterStore = sanitizeSample(yR * damp2 + cr.filterStore * damp1);
            cr.buf[cr.idx] = sanitizeSample(delayedInR + cr.filterStore * feedback);
            cr.idx = (cr.idx + 1) % cr.buf.size();
            outR += yR;
        }

        for (size_t a = 0; a < kNumAllpass; ++a) {
            auto& al = allpassL_[a];
            const float bufOutL = al.buf[al.idx];
            al.buf[al.idx] = sanitizeSample(outL + bufOutL * 0.5f);
            al.idx = (al.idx + 1) % al.buf.size();
            outL = bufOutL - outL;

            auto& ar = allpassR_[a];
            const float bufOutR = ar.buf[ar.idx];
            ar.buf[ar.idx] = sanitizeSample(outR + bufOutR * 0.5f);
            ar.idx = (ar.idx + 1) % ar.buf.size();
            outR = bufOutR - outR;
        }

        const float finalL = dryL * dryGain + outL * wet1 + outR * wet2;
        const float finalR = dryR * dryGain + outR * wet1 + outL * wet2;

        interleavedStereo[i * 2 + 0] = sanitizeSample(finalL);
        interleavedStereo[i * 2 + 1] = sanitizeSample(finalR);
    }
}

} // namespace vb
