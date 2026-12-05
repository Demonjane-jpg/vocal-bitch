#include "vb/dsp/ParametricEQ.h"
#include "vb/core/Types.h"

namespace vb {

void ParametricEQ::prepare(uint32_t sampleRate) noexcept {
    sampleRate_ = clampSampleRate(sampleRate);
    hpf_.prepare(sampleRate_);
    lowShelf_.prepare(sampleRate_);
    mid1_.prepare(sampleRate_);
    mid2_.prepare(sampleRate_);
    highShelf_.prepare(sampleRate_);
    setParams(params_);
}

void ParametricEQ::reset() noexcept {
    hpf_.reset();
    lowShelf_.reset();
    mid1_.reset();
    mid2_.reset();
    highShelf_.reset();
}

void ParametricEQ::setParams(const ParametricEqParams& params) noexcept {
    const bool wasEnabled = params_.enabled;
    const auto prev = params_;
    params_ = params;
    if (!wasEnabled && params_.enabled) {
        reset();
    } else if (params_.enabled) {
        if (!prev.hpf.enabled && params_.hpf.enabled) hpf_.reset();
        if (!prev.lowShelf.enabled && params_.lowShelf.enabled) lowShelf_.reset();
        if (!prev.mid1.enabled && params_.mid1.enabled) mid1_.reset();
        if (!prev.mid2.enabled && params_.mid2.enabled) mid2_.reset();
        if (!prev.highShelf.enabled && params_.highShelf.enabled) highShelf_.reset();
    }
    hpf_.configure(BiquadType::HighPass, params_.hpf.freqHz, 0.0, params_.hpf.q);
    lowShelf_.configure(BiquadType::LowShelf, params_.lowShelf.freqHz, params_.lowShelf.gainDb, params_.lowShelf.q);
    mid1_.configure(BiquadType::Peak, params_.mid1.freqHz, params_.mid1.gainDb, params_.mid1.q);
    mid2_.configure(BiquadType::Peak, params_.mid2.freqHz, params_.mid2.gainDb, params_.mid2.q);
    highShelf_.configure(BiquadType::HighShelf, params_.highShelf.freqHz, params_.highShelf.gainDb, params_.highShelf.q);
}

void ParametricEQ::processBlock(float* interleavedStereo, size_t frameCount) noexcept {
    if (!params_.enabled || !interleavedStereo || frameCount == 0) return;

    for (size_t i = 0; i < frameCount; ++i) {
        float l = sanitizeSample(interleavedStereo[i * 2 + 0]);
        float r = sanitizeSample(interleavedStereo[i * 2 + 1]);
        if (params_.hpf.enabled) hpf_.processStereo(l, r);
        if (params_.lowShelf.enabled) lowShelf_.processStereo(l, r);
        if (params_.mid1.enabled) mid1_.processStereo(l, r);
        if (params_.mid2.enabled) mid2_.processStereo(l, r);
        if (params_.highShelf.enabled) highShelf_.processStereo(l, r);
        interleavedStereo[i * 2 + 0] = sanitizeSample(l);
        interleavedStereo[i * 2 + 1] = sanitizeSample(r);
    }
}

} // namespace vb
