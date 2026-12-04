#pragma once

#include "vb/core/Telemetry.h"
#include "vb/timeline/TimelineModel.h"

#include <array>
#include <cstddef>
#include <cstdint>
#include <vector>

namespace vb {

struct MetronomeState {
    int64_t lastBeatIndex = -1;
    int32_t samplesRemaining = 0;
    float phase = 0.0f;
    float phaseInc = 0.0f;
    float env = 0.0f;
};

struct RenderBlockStats {
    float masterPeakL = 0.0f;
    float masterPeakR = 0.0f;
    float masterRmsL = 0.0f;
    float masterRmsR = 0.0f;
    bool masterClipping = false;
    uint32_t trackCount = 0;
    std::array<TrackMeter, kMaxTelemetryTracks> trackMeters{};
};

/**
 * Pure block-based DSP renderer shared identically by the real-time audio callback
 * and the offline WAV bounce engine.
 * Allocates zero heap memory inside renderBlock() when scratchBuffers are pre-sized.
 */
class TimelineRenderer {
public:
    TimelineRenderer() {
        accumL_.resize(kMaxBlockFrames, 0.0);
        accumR_.resize(kMaxBlockFrames, 0.0);
    }

    static constexpr size_t kMaxBlockFrames = 8192;

    void renderBlock(
        const EngineSnapshot& snapshot,
        int64_t playheadSamples,
        float* outInterleavedStereo,
        size_t frameCount,
        RenderBlockStats& statsOut,
        MetronomeState& metroState,
        bool includeMetronome = true
    ) noexcept;

    static int64_t computeProjectEndSample(const EngineSnapshot& snapshot) noexcept;

private:
    std::vector<double> accumL_;
    std::vector<double> accumR_;
};

} // namespace vb
