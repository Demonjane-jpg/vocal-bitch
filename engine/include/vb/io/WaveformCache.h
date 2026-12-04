#pragma once

#include "vb/io/AudioBuffer.h"

#include <cstdint>
#include <string>
#include <vector>

namespace vb {

struct PeakPair {
    float min = 0.0f;
    float max = 0.0f;
};

struct WaveformCache {
    uint32_t sampleRate = 48000;
    uint32_t channels = 2;
    size_t frameCount = 0;

    // Multi-resolution mono-folded peaks at 64, 256, 1024, 4096 frames per bin
    std::vector<PeakPair> level64;
    std::vector<PeakPair> level256;
    std::vector<PeakPair> level1024;
    std::vector<PeakPair> level4096;

    static WaveformCache buildFromBuffer(const AudioBuffer& buffer);
    bool saveToFile(const std::string& cachePath) const;
    bool loadFromFile(const std::string& cachePath);

    std::vector<PeakPair> queryPeaks(
        int64_t startSample,
        int64_t endSample,
        uint32_t numBins
    ) const;
};

} // namespace vb
