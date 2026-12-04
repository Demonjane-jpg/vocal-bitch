#pragma once

#include <cstddef>
#include <cstdint>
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

    bool empty() const noexcept { return frameCount == 0 || samples.empty(); }

    double durationSeconds() const noexcept {
        if (sampleRate == 0) return 0.0;
        return static_cast<double>(frameCount) / static_cast<double>(sampleRate);
    }
};

} // namespace vb
