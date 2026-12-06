#pragma once

#include "vb/core/Telemetry.h"
#include "vb/dsp/MasteringChain.h"
#include "vb/dsp/SongAnalyzer.h"
#include "vb/dsp/SpectralNoiseReducer.h"
#include "vb/dsp/VocalEnhancer.h"
#include "vb/hal/AudioDeviceManager.h"
#include "vb/io/CrashSafeRecorder.h"
#include "vb/io/WaveformCache.h"
#include "vb/midi/MidiEngine.h"
#include "vb/pitch/PitchDetector.h"
#include "vb/pitch/PracticeTuner.h"
#include "vb/pitch/VocalHarmonyEngine.h"
#include "vb/pitch/VocalPitchProcessor.h"
#include "vb/pitch/VocalTimeStretcher.h"
#include "vb/timeline/TimelineModel.h"
#include "vb/timeline/TimelineRenderer.h"

#include <atomic>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

namespace vb {

struct LoadedSourceEntry {
    std::string sourceId;
    std::string filePath;
    std::shared_ptr<const AudioBuffer> buffer;
    WaveformCache peaks;
};

struct ExportWavRequest {
    std::string outputPath;
    uint32_t sampleRate = 48000;
    BitDepth bitDepth = BitDepth::Int24;
    uint32_t channels = 2; // 1 = mono folddown, 2 = stereo
    bool applyDither = true;
    int64_t startSample = 0;
    int64_t endSample = -1; // -1 = full project end
    float targetLufs = 0.0f; // <= -5.0 enables ITU-R BS.1770-4 loudness normalization pass
    float ceilingDb = -1.0f;
    bool honorReferenceAudition = false; // Default false prevents accidental export of copyrighted reference track
};

struct ExportWavResult {
    bool ok = false;
    std::string outputPath;
    uint64_t framesExported = 0;
    double durationSeconds = 0.0;
    std::string errorMessage;
};

/**
 * Authoritative audio engine coordinating HAL devices, lock-free playback/monitoring,
 * crash-safe recording, source caching, and offline WAV rendering.
 */
class AudioEngine {
public:
    AudioEngine();
    ~AudioEngine();

    AudioEngine(const AudioEngine&) = delete;
    AudioEngine& operator=(const AudioEngine&) = delete;

    // Device management
    DeviceEnumerationResult listDevices(AudioApi api);
    bool configureDevice(const AudioDeviceConfig& config, std::string& errorOut);
    DeviceTestResult testDevice(const AudioDeviceConfig& config);
    AudioDeviceConfig activeDeviceConfig() const;

    // Source management (off audio thread)
    bool loadSource(const std::string& sourceId, const std::string& filePath, std::string& errorOut, size_t& framesOut, uint32_t& origRateOut);
    bool getPeaks(const std::string& sourceId, int64_t startSample, int64_t endSample, uint32_t numBins, std::vector<PeakPair>& peaksOut);
    bool analyzeClipMetrics(const std::string& sourceId, int64_t startSample, int64_t endSample, ClipAnalysisMetrics& metricsOut);
    DenoiseResult denoiseWavFile(
        const std::string& inputPath,
        const std::string& outputPath,
        int64_t noiseStartSample,
        int64_t noiseEndSample,
        float strength,
        float floorDb,
        std::string& errorOut,
        bool autoProfile = false
    );
    VocalEnhanceResult enhanceVocalWavFile(
        const std::string& inputPath,
        const std::string& outputPath,
        const VocalEnhanceConfig& cfg,
        std::string& errorOut
    );

    // Stage 3 Vocal Pitch, Timing & Harmony Operations (non-destructive)
    bool analyzeSourcePitch(const std::string& sourceId, PitchAnalysisResult& out, std::string& errorOut);
    bool renderPitchCorrectedWav(
        const std::string& sourceId,
        const std::string& outputPath,
        const PitchCorrectionConfig& cfg,
        size_t& framesOut,
        std::string& errorOut
    );
    bool timeStretchWav(
        const std::string& sourceId,
        const std::string& outputPath,
        double stretchRatio,
        bool preservePitch,
        size_t& framesOut,
        std::string& errorOut
    );
    bool alignSourceToReferenceWav(
        const std::string& targetSourceId,
        const std::string& referenceSourceId,
        const std::string& outputPath,
        double& shiftMsOut,
        size_t& framesOut,
        std::string& errorOut
    );
    bool generateHarmonyWav(
        const std::string& sourceId,
        const std::string& outputPath,
        const std::string& mode,
        const std::vector<HarmonyVoiceConfig>& voices,
        float spread,
        float humanize,
        int choirCount,
        size_t& framesOut,
        std::string& errorOut
    );

    // Stage 4 Mastering & Song Diagnostics
    bool analyzeSongSource(const std::string& sourceId, SongAnalysisResult& out, std::string& errorOut);
    bool measureMixLoudness(SongAnalysisResult& out, std::string& errorOut);

    // Stage 5 Vocal Practice Warm-Up Synthesizer
    bool generateWarmupWav(
        const WarmupConfig& cfg,
        const std::string& outputPath,
        size_t& framesOut,
        std::string& errorOut
    );

    // Stage 6 MIDI / Audio-to-MIDI & Batch Stem Export
    bool extractMidiFromSource(
        const std::string& sourceId,
        const std::string& outputMidiPath,
        double tempoBpm,
        std::vector<MidiNoteEvent>& notesOut,
        std::string& errorOut
    );
    bool renderMidiToWav(
        const std::vector<MidiNoteEvent>& notes,
        const std::string& instrument,
        uint32_t sampleRate,
        const std::string& outputPath,
        size_t& framesOut,
        std::string& errorOut
    );
    bool batchExportStems(
        const std::string& outputDir,
        uint32_t sampleRate,
        BitDepth bitDepth,
        float targetLufs,
        std::vector<std::string>& exportedFilesOut,
        std::string& errorOut
    );

    // Graph synchronization (called on control thread; swaps atomically into RT thread)
    void updateProjectGraph(
        uint32_t sampleRate,
        double tempoBpm,
        bool metronomeEnabled,
        float metronomeVolumeDb,
        bool loopEnabled,
        int64_t loopStartSamples,
        int64_t loopEndSamples,
        float masterVolumeDb,
        std::vector<TrackState> tracks,
        MasteringParams mastering = {},
        bool referenceAuditionActive = false
    );

    // Transport
    void play();
    void pause();
    void stop();
    int64_t seek(int64_t samplePos);
    void setLoop(bool enabled, int64_t startSamples, int64_t endSamples);
    void setMetronome(bool enabled, float volumeDb, double tempoBpm);

    // Recording
    bool startRecording(const std::string& outputWavPath, uint64_t targetTrackId, std::string& errorOut);
    RecordingStopResult stopRecording(bool loadIntoSourceCache = true, const std::string& newSourceId = "");
    int64_t recordStartSample() const noexcept { return recordStartSample_.load(std::memory_order_acquire); }
    uint32_t sampleRate() const noexcept { return atomicSampleRate_.load(std::memory_order_acquire); }

    // Offline Export
    ExportWavResult exportWav(const ExportWavRequest& req, std::atomic<bool>* cancelFlag = nullptr);

    // Telemetry (lock-free snapshot copy)
    EngineTelemetry getTelemetry() const noexcept;

private:
    std::unique_ptr<EngineSnapshot> buildSnapshotLocked();
    void publishSnapshot(std::unique_ptr<EngineSnapshot> nextSnapshot);
    void reclaimRetiredSnapshots();
    void audioCallback(
        const float* inputInterleaved,
        uint32_t inputChannels,
        float* outputInterleaved,
        uint32_t outputChannels,
        uint32_t frameCount,
        double callbackLoadEstimate
    ) noexcept;

    CrashSafeRecorder recorder_;
    TimelineRenderer rtRenderer_;
    MetronomeState rtMetroState_{};

    // Control-thread state protected by controlMutex_
    mutable std::mutex controlMutex_;
    uint32_t projectSampleRate_ = 48000;
    double tempoBpm_ = 120.0;
    bool metronomeEnabled_ = false;
    float metronomeVolumeDb_ = -6.0f;
    bool loopEnabled_ = false;
    int64_t loopStartSamples_ = 0;
    int64_t loopEndSamples_ = 0;
    float masterVolumeDb_ = 0.0f;
    bool referenceAuditionActive_ = false;
    MasteringParams mastering_{};
    std::vector<TrackState> tracks_;
    std::unordered_map<std::string, LoadedSourceEntry> sources_;

    // Lock-free RCU snapshot handoff (epoch is odd while RT callback executes, even when idle)
    std::atomic<const EngineSnapshot*> activeSnapshot_{nullptr};
    std::atomic<uint64_t> rtEpoch_{0};
    struct RetiredSnapshot {
        std::unique_ptr<EngineSnapshot> ptr;
        uint64_t retiredAfterEpoch = 0;
    };
    std::vector<RetiredSnapshot> retiredSnapshots_;
    std::unique_ptr<EngineSnapshot> currentOwnedSnapshot_;
    uint64_t nextSnapshotVersion_ = 1;

    // Transport & status atomics
    std::atomic<bool> isPlaying_{false};
    std::atomic<bool> isRecording_{false};
    std::atomic<bool> metroResetPending_{false};
    std::atomic<int64_t> playheadSamples_{0};
    std::atomic<int64_t> recordStartSample_{0};
    std::atomic<uint64_t> recordTargetTrackId_{0};
    std::atomic<uint32_t> activeInputChannelIndex_{0};
    std::atomic<uint32_t> atomicSampleRate_{48000};
    std::atomic<uint64_t> xrunCount_{0};

    // Seqlock-protected telemetry
    mutable std::atomic<uint64_t> telemetrySeq_{0};
    EngineTelemetry telemetryBuffer_{};

    // Scratch buffers & dedicated live monitoring FX chain (pre-allocated off RT thread)
    std::vector<float> rtRecordScratch_;
    std::vector<float> rtMonitorScratch_;
    std::vector<float> rtStereoScratch_;
    TrackEffectsChain rtMonitorChain_;
    uint64_t rtMonitorSnapVersion_ = 0;
    uint64_t rtMonitorTrackId_ = 0;

    // Declared LAST so AudioDeviceManager stops its RT callback thread BEFORE any other member is destroyed
    AudioDeviceManager deviceManager_;
};

} // namespace vb
