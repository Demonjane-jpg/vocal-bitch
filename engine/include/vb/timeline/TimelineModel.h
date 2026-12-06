#pragma once

#include "vb/core/Types.h"
#include "vb/dsp/MasteringChain.h"
#include "vb/dsp/TrackEffectsChain.h"
#include "vb/io/AudioBuffer.h"

#include <cstdint>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

namespace vb {

struct AutomationPoint {
    int64_t samplePos = 0;
    float value = 0.0f;
};

struct AutomationLane {
    std::string param; // "volumeDb", "pan", "sendReverb", "sendDelay"
    std::vector<AutomationPoint> points;
};

struct AudioClip {
    uint64_t id = 0;
    std::string sourceId;
    int64_t sourceOffsetSamples = 0;
    int64_t timelineStartSamples = 0;
    int64_t durationSamples = 0;
    float gainDb = 0.0f;
    int64_t fadeInSamples = 0;
    int64_t fadeOutSamples = 0;
    ClipFadeCurve fadeCurve = ClipFadeCurve::EqualPower;
    bool muted = false;
};

struct TrackState {
    uint64_t id = 0;
    std::string name;
    float volumeDb = 0.0f;
    float pan = 0.0f; // -1.0 (left) to +1.0 (right)
    bool mute = false;
    bool solo = false;
    bool armed = false;
    bool monitorInput = false;
    bool monitorProcessed = false; // When true, headphone monitor passes through armed track's live FX chain (saved WAV remains pure dry!)
    bool isReference = false;
    float inputGainDb = 0.0f;
    float sendReverb = 0.0f;
    float sendDelay = 0.0f;
    TrackEffectsParams effects;
    std::vector<AutomationLane> automation;
    std::vector<AudioClip> clips;
};

/**
 * Immutable snapshot of the full playback graph.
 * Constructed on the control thread and swapped atomically into the real-time thread.
 */
struct EngineSnapshot {
    uint64_t version = 0;
    uint32_t sampleRate = 48000;
    double tempoBpm = 120.0;
    bool metronomeEnabled = false;
    float metronomeVolumeDb = -6.0f;
    bool loopEnabled = false;
    int64_t loopStartSamples = 0;
    int64_t loopEndSamples = 0;
    float masterVolumeDb = 0.0f;
    bool referenceAuditionActive = false;
    MasteringParams mastering;
    std::vector<TrackState> tracks;
    std::unordered_map<std::string, std::shared_ptr<const AudioBuffer>> sources;
};

} // namespace vb
