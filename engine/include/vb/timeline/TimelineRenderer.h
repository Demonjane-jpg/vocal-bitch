#pragma once

#include "vb/core/Telemetry.h"
#include "vb/dsp/AlgorithmicReverb.h"
#include "vb/dsp/MasteringChain.h"
#include "vb/dsp/StereoDelay.h"
#include "vb/dsp/TrackEffectsChain.h"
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
    float masterMomentaryLufs = -70.0f;
    float masterShortTermLufs = -70.0f;
    float masterTruePeakDb = -90.0f;
    float masterLimiterGrDb = 0.0f;
    bool masterClipping = false;
    uint32_t trackCount = 0;
    std::array<TrackMeter, kMaxTelemetryTracks> trackMeters{};
};

/**
 * Pure block-based DSP renderer shared identically by the real-time audio callback
 * and the offline WAV bounce engine.
 * All scratch buffers and per-track DSP chains are pre-allocated off the real-time
 * thread via constructor / prepare(); renderBlock() performs ZERO heap allocations.
 */
class TimelineRenderer {
public:
    explicit TimelineRenderer(uint32_t sampleRate = 48000);

    static constexpr size_t kMaxBlockFrames = 8192;

    // Control-thread / offline setup only (may allocate). Never call from RT thread.
    void prepare(uint32_t sampleRate);
    uint32_t preparedSampleRate() const noexcept { return preparedSampleRate_; }
    size_t masteringLatencySamples() const noexcept { return masteringChain_.latencySamples(); }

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
    struct TrackChainSlot {
        uint64_t trackId = 0;
        bool inUse = false;
        bool wasAudible = false;
        TrackEffectsChain chain;
    };

    void renderSingleChunk(
        const EngineSnapshot& snapshot,
        int64_t playheadSamples,
        float* outInterleavedStereo,
        size_t nFrames,
        RenderBlockStats& statsOut,
        MetronomeState& metroState,
        bool includeMetronome
    ) noexcept;

    void releaseOrphanedTrackChains(const EngineSnapshot& snapshot) noexcept;
    TrackChainSlot* acquireTrackSlot(uint64_t trackId) noexcept;
    TrackChainSlot* findTrackSlot(uint64_t trackId) noexcept;

    uint32_t preparedSampleRate_ = 48000;
    uint64_t lastSnapshotVersion_ = 0;
    bool auxReverbActive_ = false;
    bool auxDelayActive_ = false;
    size_t auxReverbQuietFrames_ = 0;
    size_t auxDelayQuietFrames_ = 0;

    std::vector<double> accumL_;
    std::vector<double> accumR_;
    std::vector<float> trackBuf_;
    std::vector<float> auxReverbBuf_;
    std::vector<float> auxDelayBuf_;
    std::vector<float> masterBlock_;
    std::array<TrackChainSlot, kMaxTelemetryTracks> chainSlots_{};
    AlgorithmicReverb auxReverb_;
    StereoDelay auxDelay_;
    MasteringChain masteringChain_;
};

} // namespace vb
