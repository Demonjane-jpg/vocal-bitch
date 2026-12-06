#include "vb/dsp/TrackEffectsChain.h"

namespace vb {

void TrackEffectsChain::prepare(uint32_t sampleRate) {
    gate_.prepare(sampleRate);
    eq_.prepare(sampleRate);
    deEsser_.prepare(sampleRate);
    compressor_.prepare(sampleRate);
    saturation_.prepare(sampleRate);
    delay_.prepare(sampleRate);
    reverb_.prepare(sampleRate);
}

void TrackEffectsChain::reset() noexcept {
    gate_.reset();
    eq_.reset();
    deEsser_.reset();
    compressor_.reset();
    saturation_.reset();
    delay_.reset();
    reverb_.reset();
}

void TrackEffectsChain::setParams(const TrackEffectsParams& params) noexcept {
    const bool unBypassed = params_.bypassAll && !params.bypassAll;
    params_ = params;
    if (unBypassed) {
        reset();
    }
    gate_.setParams(params_.gate);
    eq_.setParams(params_.eq);
    deEsser_.setParams(params_.deEsser);
    compressor_.setParams(params_.compressor);
    saturation_.setParams(params_.saturation);
    delay_.setParams(params_.delay);
    reverb_.setParams(params_.reverb);
}

void TrackEffectsChain::processBlock(float* interleavedStereo, size_t frameCount, float& gainReductionDbOut) noexcept {
    gainReductionDbOut = 0.0f;
    if (params_.bypassAll || !interleavedStereo || frameCount == 0) return;

    // Run corrective EQ (HPF / de-mud) BEFORE the gate so mic rumble/plosives stop false-triggering dynamics.
    eq_.processBlock(interleavedStereo, frameCount);
    gate_.processBlock(interleavedStereo, frameCount);
    deEsser_.processBlock(interleavedStereo, frameCount);
    compressor_.processBlock(interleavedStereo, frameCount);
    gainReductionDbOut = compressor_.lastGainReductionDb();
    saturation_.processBlock(interleavedStereo, frameCount);
    delay_.processBlock(interleavedStereo, frameCount);
    reverb_.processBlock(interleavedStereo, frameCount);
}

} // namespace vb
