#pragma once

#include <array>
#include <cstddef>
#include <cstdint>

namespace vb {

constexpr size_t kMaxTelemetryTracks = 64;
constexpr size_t kLiveWaveBins = 128;

struct TrackMeter {
    uint64_t trackId = 0;
    float peakL = 0.0f;
    float peakR = 0.0f;
    float rmsL = 0.0f;
    float rmsR = 0.0f;
    float gainReductionDb = 0.0f;
};

struct LiveWaveSample {
    float minVal = 0.0f;
    float maxVal = 0.0f;
};

/**
 * Plain telemetry snapshot updated by the real-time audio thread and read lock-free.
 */
struct EngineTelemetry {
    int64_t playheadSamples = 0;
    uint32_t sampleRate = 48000;
    uint32_t bufferSizeFrames = 256;

    bool isPlaying = false;
    bool isRecording = false;
    bool isLooping = false;
    bool masterClipping = false;
    bool inputClipping = false;
    bool deviceConnected = false;

    int64_t loopStartSamples = 0;
    int64_t loopEndSamples = 0;
    uint64_t recordedFrames = 0;

    float masterPeakL = 0.0f;
    float masterPeakR = 0.0f;
    float masterRmsL = 0.0f;
    float masterRmsR = 0.0f;
    float masterMomentaryLufs = -70.0f;
    float masterShortTermLufs = -70.0f;
    float masterTruePeakDb = -90.0f;
    float masterLimiterGrDb = 0.0f;

    float inputPeakL = 0.0f;
    float inputPeakR = 0.0f;

    float audioCpuLoadPercent = 0.0f;
    float estimatedLatencyMs = 0.0f;
    uint64_t xrunCount = 0;

    uint32_t activeTrackCount = 0;
    std::array<TrackMeter, kMaxTelemetryTracks> trackMeters{};

    uint32_t liveWaveWritePos = 0;
    std::array<LiveWaveSample, kLiveWaveBins> liveWave{};
};

} // namespace vb
