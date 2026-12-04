#pragma once

#include "vb/io/AudioBuffer.h"
#include <cstdint>

namespace vb {

struct TimingAlignResult {
    bool ok = false;
    AudioBuffer alignedBuffer;
    double estimatedGlobalShiftMs = 0.0;
};

/**
 * Pitch-preserving phase-locked Phase-Vocoder time stretcher & cross-correlation
 * vocal-to-reference timing aligner.
 */
class VocalTimeStretcher {
public:
    static AudioBuffer timeStretch(
        const AudioBuffer& input,
        double stretchRatio,
        bool preservePitch = true
    );

    static TimingAlignResult alignVocalToReference(
        const AudioBuffer& target,
        const AudioBuffer& reference
    );
};

} // namespace vb
