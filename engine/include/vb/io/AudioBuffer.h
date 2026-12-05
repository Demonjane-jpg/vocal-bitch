#pragma once

#include <cstddef>
#include <cstdint>
#include <limits>
#include <vector>

namespace vb {

/**
 * Interleaved 32-bit float audio buffer stored in memory for non-destructive playback and editing.
 */
struct AudioBuffer {
    uint32_t sampleRate = 48000;
    uint32_t channels = 2;
    size_t frameCount = 0;
    std::vector<float> samples; // interleaved: frameCount * channels

    bool isValid() const noexcept {
        if (channels == 0 || frameCount == 0) return false;
        if (frameCount > (std::numeric_limits<size_t>::max() / static_cast<size_t>(channels))) return false;
        return samples.size() >= frameCount * static_cast<size_t>(channels);
    }

    bool empty() const noexcept { return !isValid(); }

    size_t validFrameCount() const noexcept {
        if (channels == 0) return 0;
        const size_t bySamples = samples.size() / static_cast<size_t>(channels);
        return frameCount < bySamples ? frameCount : bySamples;
    }

    double durationSeconds() const noexcept {
        if (sampleRate == 0) return 0.0;
        return static_cast<double>(frameCount) / static_cast<double>(sampleRate);
    }
};

} // namespace vb
