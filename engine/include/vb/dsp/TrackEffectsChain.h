#pragma once

#include "vb/dsp/AlgorithmicReverb.h"
#include "vb/dsp/Compressor.h"
#include "vb/dsp/DeEsser.h"
#include "vb/dsp/NoiseGate.h"
#include "vb/dsp/ParametricEQ.h"
#include "vb/dsp/Saturation.h"
#include "vb/dsp/StereoDelay.h"

#include <cstddef>
#include <cstdint>

namespace vb {

struct TrackEffectsParams {
    bool bypassAll = false;
    NoiseGateParams gate;
    ParametricEqParams eq;
    DeEsserParams deEsser;
    CompressorParams compressor;
    SaturationParams saturation;
    StereoDelayParams delay;
    AlgorithmicReverbParams reverb;
};

class TrackEffectsChain {
public:
    void prepare(uint32_t sampleRate) noexcept;
    void reset() noexcept;
    void setParams(const TrackEffectsParams& params) noexcept;
    void processBlock(float* interleavedStereo, size_t frameCount, float& gainReductionDbOut) noexcept;

private:
    TrackEffectsParams params_{};
    NoiseGate gate_;
    ParametricEQ eq_;
    DeEsser deEsser_;
    Compressor compressor_;
    Saturation saturation_;
    StereoDelay delay_;
    AlgorithmicReverb reverb_;
};

} // namespace vb
