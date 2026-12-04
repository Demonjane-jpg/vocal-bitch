#pragma once

#include "vb/core/Types.h"
#include "vb/io/AudioBuffer.h"

#include <string>

namespace vb {

struct WavLoadResult {
    bool ok = false;
    AudioBuffer buffer;
    uint32_t originalSampleRate = 0;
    uint32_t originalChannels = 0;
    std::string errorMessage;
};

struct WavWriteResult {
    bool ok = false;
    std::string errorMessage;
};

/**
 * Reads a WAV file (16/24/32-bit PCM or 32-bit float), converts to stereo 32-bit float,
 * and resamples to targetSampleRate when targetSampleRate > 0 and differs from file rate.
 */
WavLoadResult readWavFile(const std::string& path, uint32_t targetSampleRate = 0);

/**
 * Writes an AudioBuffer to WAV (16-bit PCM with optional TPDF dither, 24-bit PCM, or 32-bit float).
 */
WavWriteResult writeWavFile(
    const std::string& path,
    const AudioBuffer& buffer,
    BitDepth bitDepth = BitDepth::Int24,
    bool applyTpdfDither = true
);

} // namespace vb
