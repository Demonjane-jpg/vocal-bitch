#include "vb/timeline/AudioEngine.h"
#include "vb/io/WavIO.h"
#include "vb/timeline/OfflineRenderer.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <filesystem>

namespace vb {

AudioEngine::AudioEngine() {
    rtRecordScratch_.resize(TimelineRenderer::kMaxBlockFrames * 2, 0.0f);
    auto initial = std::make_unique<EngineSnapshot>();
    publishSnapshot(std::move(initial));

    // Attempt default WASAPI Shared open (soft-fails if headless environment has no audio endpoint)
    AudioDeviceConfig defCfg;
    defCfg.api = AudioApi::WasapiShared;
    defCfg.sampleRate = 48000;
    defCfg.bufferSizeFrames = 256;
    defCfg.inputChannels = 1;
    defCfg.outputChannels = 2;
    defCfg.enableInput = true;
    std::string err;
    deviceManager_.openAndStart(
        defCfg,
        [this](const float* in, uint32_t inCh, float* out, uint32_t outCh, uint32_t frames, double cpu) noexcept {
            audioCallback(in, inCh, out, outCh, frames, cpu);
        },
        err
    );
}

AudioEngine::~AudioEngine() {
    if (isRecording_.load(std::memory_order_acquire)) {
        stopRecording(false, "");
    }
    deviceManager_.stopAndClose();
    activeSnapshot_.store(nullptr, std::memory_order_release);
    retiredSnapshots_.clear();
    currentOwnedSnapshot_.reset();
}

DeviceEnumerationResult AudioEngine::listDevices(AudioApi api) {
    return deviceManager_.enumerateDevices(api);
}

bool AudioEngine::configureDevice(const AudioDeviceConfig& config, std::string& errorOut) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (isRecording_.load(std::memory_order_acquire)) {
        errorOut = "Cannot reconfigure audio hardware while recording is active.";
        return false;
    }

    const bool ok = deviceManager_.openAndStart(
        config,
        [this](const float* in, uint32_t inCh, float* out, uint32_t outCh, uint32_t frames, double cpu) noexcept {
            audioCallback(in, inCh, out, outCh, frames, cpu);
        },
        errorOut
    );

    if (ok && config.sampleRate != projectSampleRate_) {
        projectSampleRate_ = config.sampleRate;
        // Re-publish snapshot with updated sample rate
        auto snap = std::make_unique<EngineSnapshot>();
        snap->version = nextSnapshotVersion_++;
        snap->sampleRate = projectSampleRate_;
        snap->tempoBpm = tempoBpm_;
        snap->metronomeEnabled = metronomeEnabled_;
        snap->metronomeVolumeDb = metronomeVolumeDb_;
        snap->loopEnabled = loopEnabled_;
        snap->loopStartSamples = loopStartSamples_;
        snap->loopEndSamples = loopEndSamples_;
        snap->masterVolumeDb = masterVolumeDb_;
        snap->tracks = tracks_;
        for (const auto& [k, v] : sources_) {
            snap->sources.emplace(k, v.buffer);
        }
        publishSnapshot(std::move(snap));
    }
    return ok;
}

DeviceTestResult AudioEngine::testDevice(const AudioDeviceConfig& config) {
    return deviceManager_.testDeviceConfig(config);
}

AudioDeviceConfig AudioEngine::activeDeviceConfig() const {
    return deviceManager_.activeConfig();
}

bool AudioEngine::loadSource(
    const std::string& sourceId,
    const std::string& filePath,
    std::string& errorOut,
    size_t& framesOut,
    uint32_t& origRateOut
) {
    std::unique_lock<std::mutex> lock(controlMutex_);
    const uint32_t targetRate = projectSampleRate_;
    lock.unlock();

    WavLoadResult wav = readWavFile(filePath, targetRate);
    if (!wav.ok) {
        errorOut = wav.errorMessage;
        return false;
    }

    auto bufPtr = std::make_shared<const AudioBuffer>(std::move(wav.buffer));
    WaveformCache peaks = WaveformCache::buildFromBuffer(*bufPtr);

    framesOut = bufPtr->frameCount;
    origRateOut = wav.originalSampleRate;

    lock.lock();
    LoadedSourceEntry entry;
    entry.sourceId = sourceId;
    entry.filePath = filePath;
    entry.buffer = std::move(bufPtr);
    entry.peaks = std::move(peaks);
    sources_[sourceId] = std::move(entry);

    // Republish snapshot so clips referencing sourceId become immediately playable
    auto snap = std::make_unique<EngineSnapshot>();
    snap->version = nextSnapshotVersion_++;
    snap->sampleRate = projectSampleRate_;
    snap->tempoBpm = tempoBpm_;
    snap->metronomeEnabled = metronomeEnabled_;
    snap->metronomeVolumeDb = metronomeVolumeDb_;
    snap->loopEnabled = loopEnabled_;
    snap->loopStartSamples = loopStartSamples_;
    snap->loopEndSamples = loopEndSamples_;
    snap->masterVolumeDb = masterVolumeDb_;
    snap->referenceAuditionActive = referenceAuditionActive_;
    snap->mastering = mastering_;
    snap->tracks = tracks_;
    for (const auto& [k, v] : sources_) {
        snap->sources.emplace(k, v.buffer);
    }
    publishSnapshot(std::move(snap));
    return true;
}

bool AudioEngine::getPeaks(
    const std::string& sourceId,
    int64_t startSample,
    int64_t endSample,
    uint32_t numBins,
    std::vector<PeakPair>& peaksOut
) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    const auto it = sources_.find(sourceId);
    if (it == sources_.end()) return false;
    const int64_t effectiveEnd = endSample > 0 ? endSample : static_cast<int64_t>(it->second.buffer->frameCount);
    peaksOut = it->second.peaks.queryPeaks(startSample, effectiveEnd, numBins);
    return true;
}

bool AudioEngine::analyzeClipMetrics(
    const std::string& sourceId,
    int64_t startSample,
    int64_t endSample,
    ClipAnalysisMetrics& metricsOut
) {
    std::shared_ptr<const AudioBuffer> buf;
    {
        std::lock_guard<std::mutex> lock(controlMutex_);
        const auto it = sources_.find(sourceId);
        if (it == sources_.end() || !it->second.buffer) return false;
        buf = it->second.buffer;
    }
    metricsOut = SpectralNoiseReducer::analyzeMetrics(*buf, startSample, endSample);
    return true;
}

DenoiseResult AudioEngine::denoiseWavFile(
    const std::string& inputPath,
    const std::string& outputPath,
    int64_t noiseStartSample,
    int64_t noiseEndSample,
    float strength,
    float floorDb,
    std::string& errorOut
) {
    DenoiseResult empty;
    const WavLoadResult loaded = readWavFile(inputPath, 0);
    if (!loaded.ok) {
        errorOut = loaded.errorMessage;
        return empty;
    }
    int64_t nStart = noiseStartSample;
    int64_t nEnd = noiseEndSample;
    if (nEnd <= nStart) {
        // Auto-select quietest first 0.5s or full buffer noise estimate
        nStart = 0;
        nEnd = std::min<int64_t>(static_cast<int64_t>(loaded.buffer.frameCount), loaded.buffer.sampleRate / 2);
    }
    const NoiseProfile prof = SpectralNoiseReducer::captureNoiseProfile(loaded.buffer, nStart, nEnd, 1024);
    DenoiseResult res = SpectralNoiseReducer::reduceNoise(loaded.buffer, prof, strength, floorDb, true);
    if (!res.ok) {
        errorOut = "Spectral noise reduction failed.";
        return res;
    }
    const WavWriteResult wr = writeWavFile(outputPath, res.cleanedBuffer, BitDepth::Int24, false);
    if (!wr.ok) {
        res.ok = false;
        errorOut = wr.errorMessage;
    }
    return res;
}

bool AudioEngine::analyzeSourcePitch(const std::string& sourceId, PitchAnalysisResult& out, std::string& errorOut) {
    std::shared_ptr<const AudioBuffer> buf;
    {
        std::lock_guard<std::mutex> lock(controlMutex_);
        const auto it = sources_.find(sourceId);
        if (it == sources_.end() || !it->second.buffer) {
            errorOut = "Source not loaded: " + sourceId;
            return false;
        }
        buf = it->second.buffer;
    }
    out = PitchDetector::analyzePitch(*buf);
    return true;
}

bool AudioEngine::renderPitchCorrectedWav(
    const std::string& sourceId,
    const std::string& outputPath,
    const PitchCorrectionConfig& cfg,
    size_t& framesOut,
    std::string& errorOut
) {
    std::shared_ptr<const AudioBuffer> buf;
    {
        std::lock_guard<std::mutex> lock(controlMutex_);
        const auto it = sources_.find(sourceId);
        if (it == sources_.end() || !it->second.buffer) {
            errorOut = "Source not loaded: " + sourceId;
            return false;
        }
        buf = it->second.buffer;
    }
    const auto analysis = PitchDetector::analyzePitch(*buf);
    const AudioBuffer rendered = VocalPitchProcessor::renderPitchCorrected(*buf, analysis, cfg);
    const auto wr = writeWavFile(outputPath, rendered, BitDepth::Int24, false);
    if (!wr.ok) {
        errorOut = wr.errorMessage;
        return false;
    }
    framesOut = rendered.frameCount;
    return true;
}

bool AudioEngine::timeStretchWav(
    const std::string& sourceId,
    const std::string& outputPath,
    double stretchRatio,
    bool preservePitch,
    size_t& framesOut,
    std::string& errorOut
) {
    std::shared_ptr<const AudioBuffer> buf;
    {
        std::lock_guard<std::mutex> lock(controlMutex_);
        const auto it = sources_.find(sourceId);
        if (it == sources_.end() || !it->second.buffer) {
            errorOut = "Source not loaded: " + sourceId;
            return false;
        }
        buf = it->second.buffer;
    }
    const AudioBuffer stretched = VocalTimeStretcher::timeStretch(*buf, stretchRatio, preservePitch);
    const auto wr = writeWavFile(outputPath, stretched, BitDepth::Int24, false);
    if (!wr.ok) {
        errorOut = wr.errorMessage;
        return false;
    }
    framesOut = stretched.frameCount;
    return true;
}

bool AudioEngine::alignSourceToReferenceWav(
    const std::string& targetSourceId,
    const std::string& referenceSourceId,
    const std::string& outputPath,
    double& shiftMsOut,
    size_t& framesOut,
    std::string& errorOut
) {
    std::shared_ptr<const AudioBuffer> tgt, ref;
    {
        std::lock_guard<std::mutex> lock(controlMutex_);
        const auto itT = sources_.find(targetSourceId);
        const auto itR = sources_.find(referenceSourceId);
        if (itT == sources_.end() || !itT->second.buffer || itR == sources_.end() || !itR->second.buffer) {
            errorOut = "Target or reference source not loaded.";
            return false;
        }
        tgt = itT->second.buffer;
        ref = itR->second.buffer;
    }
    const auto aligned = VocalTimeStretcher::alignVocalToReference(*tgt, *ref);
    if (!aligned.ok) {
        errorOut = "Vocal timing alignment failed.";
        return false;
    }
    const auto wr = writeWavFile(outputPath, aligned.alignedBuffer, BitDepth::Int24, false);
    if (!wr.ok) {
        errorOut = wr.errorMessage;
        return false;
    }
    shiftMsOut = aligned.estimatedGlobalShiftMs;
    framesOut = aligned.alignedBuffer.frameCount;
    return true;
}

bool AudioEngine::generateHarmonyWav(
    const std::string& sourceId,
    const std::string& outputPath,
    const std::string& mode,
    const std::vector<HarmonyVoiceConfig>& voices,
    float spread,
    float humanize,
    int choirCount,
    size_t& framesOut,
    std::string& errorOut
) {
    std::shared_ptr<const AudioBuffer> buf;
    {
        std::lock_guard<std::mutex> lock(controlMutex_);
        const auto it = sources_.find(sourceId);
        if (it == sources_.end() || !it->second.buffer) {
            errorOut = "Source not loaded: " + sourceId;
            return false;
        }
        buf = it->second.buffer;
    }
    const auto analysis = PitchDetector::analyzePitch(*buf);
    AudioBuffer rendered;
    if (mode == "doubler") {
        rendered = VocalHarmonyEngine::generateStereoDoubler(*buf, analysis, spread, humanize);
    } else if (mode == "choir") {
        rendered = VocalHarmonyEngine::generateChoirEnsemble(*buf, analysis, choirCount, spread);
    } else {
        rendered = VocalHarmonyEngine::generateMultiHarmonyMix(*buf, analysis, voices);
    }
    const auto wr = writeWavFile(outputPath, rendered, BitDepth::Int24, false);
    if (!wr.ok) {
        errorOut = wr.errorMessage;
        return false;
    }
    framesOut = rendered.frameCount;
    return true;
}

bool AudioEngine::analyzeSongSource(const std::string& sourceId, SongAnalysisResult& out, std::string& errorOut) {
    std::shared_ptr<const AudioBuffer> buf;
    {
        std::lock_guard<std::mutex> lock(controlMutex_);
        const auto it = sources_.find(sourceId);
        if (it == sources_.end() || !it->second.buffer) {
            errorOut = "Source not loaded: " + sourceId;
            return false;
        }
        buf = it->second.buffer;
    }
    out = SongAnalyzer::analyze(*buf);
    return true;
}

bool AudioEngine::measureMixLoudness(SongAnalysisResult& out, std::string& errorOut) {
    std::unique_ptr<EngineSnapshot> localCopy;
    {
        std::lock_guard<std::mutex> lock(controlMutex_);
        if (!currentOwnedSnapshot_) {
            errorOut = "No project graph loaded.";
            return false;
        }
        localCopy = std::make_unique<EngineSnapshot>(*currentOwnedSnapshot_);
    }
    AudioBuffer rendered;
    if (!OfflineRenderer::renderToBuffer(*localCopy, 0, -1, rendered, errorOut)) {
        return false;
    }
    out = SongAnalyzer::analyze(rendered);
    return true;
}

bool AudioEngine::generateWarmupWav(
    const WarmupConfig& cfg,
    const std::string& outputPath,
    size_t& framesOut,
    std::string& errorOut
) {
    const AudioBuffer buf = PracticeTuner::generateWarmupScale(cfg);
    if (buf.empty()) {
        errorOut = "Failed to synthesize warm-up scale.";
        return false;
    }
    const WavWriteResult wr = writeWavFile(outputPath, buf, BitDepth::Int24, false);
    if (!wr.ok) {
        errorOut = wr.errorMessage;
        return false;
    }
    framesOut = buf.frameCount;
    return true;
}

bool AudioEngine::extractMidiFromSource(
    const std::string& sourceId,
    const std::string& outputMidiPath,
    double tempoBpm,
    std::vector<MidiNoteEvent>& notesOut,
    std::string& errorOut
) {
    std::shared_ptr<const AudioBuffer> buf;
    {
        std::lock_guard<std::mutex> lock(controlMutex_);
        const auto it = sources_.find(sourceId);
        if (it == sources_.end() || !it->second.buffer) {
            errorOut = "Source not loaded: " + sourceId;
            return false;
        }
        buf = it->second.buffer;
    }
    notesOut = MidiEngine::extractMidiFromAudio(*buf);
    if (!outputMidiPath.empty()) {
        return MidiEngine::writeStandardMidiFile(outputMidiPath, notesOut, tempoBpm, errorOut);
    }
    return true;
}

bool AudioEngine::renderMidiToWav(
    const std::vector<MidiNoteEvent>& notes,
    const std::string& instrument,
    uint32_t sampleRate,
    const std::string& outputPath,
    size_t& framesOut,
    std::string& errorOut
) {
    const AudioBuffer buf = MidiEngine::synthesizeMidiNotes(notes, instrument, sampleRate);
    const WavWriteResult wr = writeWavFile(outputPath, buf, BitDepth::Int24, false);
    if (!wr.ok) {
        errorOut = wr.errorMessage;
        return false;
    }
    framesOut = buf.frameCount;
    return true;
}

bool AudioEngine::batchExportStems(
    const std::string& outputDir,
    uint32_t sampleRate,
    BitDepth bitDepth,
    float targetLufs,
    std::vector<std::string>& exportedFilesOut,
    std::string& errorOut
) {
    std::unique_ptr<EngineSnapshot> baseSnap;
    {
        std::lock_guard<std::mutex> lock(controlMutex_);
        if (!currentOwnedSnapshot_) {
            errorOut = "No project graph loaded.";
            return false;
        }
        baseSnap = std::make_unique<EngineSnapshot>(*currentOwnedSnapshot_);
    }

    try {
        std::filesystem::create_directories(outputDir);
    } catch (const std::exception& e) {
        errorOut = e.what();
        return false;
    }

    exportedFilesOut.clear();
    auto sanitizeName = [](const std::string& s) {
        std::string clean;
        clean.reserve(s.size());
        for (char ch : s) {
            const bool ok = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') ||
                            (ch >= '0' && ch <= '9') || ch == '_' || ch == '-';
            clean.push_back(ok ? ch : '_');
        }
        return clean.empty() ? std::string("track") : clean;
    };

    // 1. Export each non-muted, non-reference track with clips isolated cleanly
    for (const auto& tr : baseSnap->tracks) {
        if (tr.isReference || tr.mute || tr.clips.empty()) continue;
        EngineSnapshot stemSnap = *baseSnap;
        stemSnap.referenceAuditionActive = false;
        stemSnap.mastering = MasteringParams{}; // Dry-master bus stems keep track FX & sends cleanly
        for (auto& st : stemSnap.tracks) {
            if (!st.isReference) {
                st.solo = (st.id == tr.id);
                st.mute = (st.id != tr.id);
            }
        }
        const std::string stemPath =
            (std::filesystem::path(outputDir) / (sanitizeName(tr.name) + ".wav")).string();
        ExportWavRequest req;
        req.outputPath = stemPath;
        req.sampleRate = sampleRate;
        req.bitDepth = bitDepth;
        req.channels = 2;
        req.applyDither = (bitDepth == BitDepth::Int16);
        const ExportWavResult res = OfflineRenderer::renderToWav(stemSnap, req, nullptr, nullptr);
        if (res.ok) {
            exportedFilesOut.push_back(stemPath);
        }
    }

    // 2. Export full Master mix
    const std::string masterPath = (std::filesystem::path(outputDir) / "MASTER.wav").string();
    ExportWavRequest masterReq;
    masterReq.outputPath = masterPath;
    masterReq.sampleRate = sampleRate;
    masterReq.bitDepth = bitDepth;
    masterReq.channels = 2;
    masterReq.applyDither = (bitDepth == BitDepth::Int16);
    masterReq.targetLufs = targetLufs;
    masterReq.ceilingDb = baseSnap->mastering.limiter.ceilingDb;
    const ExportWavResult masterRes = OfflineRenderer::renderToWav(*baseSnap, masterReq, nullptr, nullptr);
    if (!masterRes.ok) {
        errorOut = masterRes.errorMessage;
        return exportedFilesOut.empty() ? false : true;
    }
    exportedFilesOut.push_back(masterPath);
    return true;
}

void AudioEngine::updateProjectGraph(
    uint32_t sampleRate,
    double tempoBpm,
    bool metronomeEnabled,
    float metronomeVolumeDb,
    bool loopEnabled,
    int64_t loopStartSamples,
    int64_t loopEndSamples,
    float masterVolumeDb,
    std::vector<TrackState> tracks,
    MasteringParams mastering,
    bool referenceAuditionActive
) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    projectSampleRate_ = sampleRate > 0 ? sampleRate : projectSampleRate_;
    tempoBpm_ = tempoBpm > 1.0 ? tempoBpm : tempoBpm_;
    metronomeEnabled_ = metronomeEnabled;
    metronomeVolumeDb_ = metronomeVolumeDb;
    loopEnabled_ = loopEnabled;
    loopStartSamples_ = std::max<int64_t>(0, loopStartSamples);
    loopEndSamples_ = std::max<int64_t>(loopStartSamples_, loopEndSamples);
    masterVolumeDb_ = masterVolumeDb;
    mastering_ = mastering;
    referenceAuditionActive_ = referenceAuditionActive;
    tracks_ = std::move(tracks);

    auto snap = std::make_unique<EngineSnapshot>();
    snap->version = nextSnapshotVersion_++;
    snap->sampleRate = projectSampleRate_;
    snap->tempoBpm = tempoBpm_;
    snap->metronomeEnabled = metronomeEnabled_;
    snap->metronomeVolumeDb = metronomeVolumeDb_;
    snap->loopEnabled = loopEnabled_;
    snap->loopStartSamples = loopStartSamples_;
    snap->loopEndSamples = loopEndSamples_;
    snap->masterVolumeDb = masterVolumeDb_;
    snap->referenceAuditionActive = referenceAuditionActive_;
    snap->mastering = mastering_;
    snap->tracks = tracks_;
    for (const auto& [k, v] : sources_) {
        snap->sources.emplace(k, v.buffer);
    }

    publishSnapshot(std::move(snap));
}

void AudioEngine::publishSnapshot(std::unique_ptr<EngineSnapshot> nextSnapshot) {
    const uint64_t epochAtSwap = rtEpoch_.load(std::memory_order_acquire);
    activeSnapshot_.store(nextSnapshot.get(), std::memory_order_release);
    if (currentOwnedSnapshot_) {
        retiredSnapshots_.push_back(RetiredSnapshot{
            std::move(currentOwnedSnapshot_),
            epochAtSwap
        });
    }
    currentOwnedSnapshot_ = std::move(nextSnapshot);
    reclaimRetiredSnapshots();
}

void AudioEngine::reclaimRetiredSnapshots() {
    const uint64_t currentEpoch = rtEpoch_.load(std::memory_order_acquire);
    // If stream is not running, RT epoch isn't advancing so it's safe to reclaim immediately
    const bool running = deviceManager_.isStreamRunning();
    retiredSnapshots_.erase(
        std::remove_if(
            retiredSnapshots_.begin(),
            retiredSnapshots_.end(),
            [&](const RetiredSnapshot& r) {
                return !running || currentEpoch > r.retiredAfterEpoch + 1;
            }
        ),
        retiredSnapshots_.end()
    );
}

void AudioEngine::play() {
    rtMetroState_.lastBeatIndex = -1;
    isPlaying_.store(true, std::memory_order_release);
}

void AudioEngine::pause() {
    isPlaying_.store(false, std::memory_order_release);
}

void AudioEngine::stop() {
    isPlaying_.store(false, std::memory_order_release);
    if (isRecording_.load(std::memory_order_acquire)) {
        stopRecording(false, "");
    }
    playheadSamples_.store(0, std::memory_order_release);
    rtMetroState_.lastBeatIndex = -1;
}

void AudioEngine::seek(int64_t samplePos) {
    playheadSamples_.store(std::max<int64_t>(0, samplePos), std::memory_order_release);
    rtMetroState_.lastBeatIndex = -1;
}

void AudioEngine::setLoop(bool enabled, int64_t startSamples, int64_t endSamples) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    loopEnabled_ = enabled;
    loopStartSamples_ = std::max<int64_t>(0, startSamples);
    loopEndSamples_ = std::max<int64_t>(loopStartSamples_, endSamples);

    auto snap = std::make_unique<EngineSnapshot>(*currentOwnedSnapshot_);
    snap->version = nextSnapshotVersion_++;
    snap->loopEnabled = loopEnabled_;
    snap->loopStartSamples = loopStartSamples_;
    snap->loopEndSamples = loopEndSamples_;
    publishSnapshot(std::move(snap));
}

void AudioEngine::setMetronome(bool enabled, float volumeDb, double tempoBpm) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    metronomeEnabled_ = enabled;
    metronomeVolumeDb_ = volumeDb;
    if (tempoBpm > 1.0) tempoBpm_ = tempoBpm;

    auto snap = std::make_unique<EngineSnapshot>(*currentOwnedSnapshot_);
    snap->version = nextSnapshotVersion_++;
    snap->metronomeEnabled = metronomeEnabled_;
    snap->metronomeVolumeDb = metronomeVolumeDb_;
    snap->tempoBpm = tempoBpm_;
    publishSnapshot(std::move(snap));
}

bool AudioEngine::startRecording(const std::string& outputWavPath, uint64_t targetTrackId, std::string& errorOut) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (isRecording_.load(std::memory_order_acquire)) {
        errorOut = "Recording is already in progress.";
        return false;
    }
    if (!deviceManager_.isStreamRunning()) {
        errorOut = "Audio stream is not active. Configure an audio device first.";
        return false;
    }

    if (!recorder_.start(outputWavPath, projectSampleRate_, 2, BitDepth::Int24)) {
        errorOut = "Unable to create WAV file for recording: " + outputWavPath;
        return false;
    }

    recordStartSample_.store(playheadSamples_.load(std::memory_order_acquire), std::memory_order_release);
    recordTargetTrackId_.store(targetTrackId, std::memory_order_release);
    isRecording_.store(true, std::memory_order_release);
    isPlaying_.store(true, std::memory_order_release);
    return true;
}

RecordingStopResult AudioEngine::stopRecording(bool loadIntoSourceCache, const std::string& newSourceId) {
    isRecording_.store(false, std::memory_order_release);
    isPlaying_.store(false, std::memory_order_release);
    RecordingStopResult res = recorder_.stop();

    if (res.ok && loadIntoSourceCache && !newSourceId.empty() && res.framesWritten > 0) {
        std::string err;
        size_t frames = 0;
        uint32_t rate = 0;
        loadSource(newSourceId, res.filePath, err, frames, rate);
    }
    return res;
}

ExportWavResult AudioEngine::exportWav(const ExportWavRequest& req, std::atomic<bool>* cancelFlag) {
    std::unique_ptr<EngineSnapshot> localCopy;
    {
        std::lock_guard<std::mutex> lock(controlMutex_);
        if (!currentOwnedSnapshot_) {
            return ExportWavResult{ false, req.outputPath, 0, 0.0, "No project graph loaded." };
        }
        localCopy = std::make_unique<EngineSnapshot>(*currentOwnedSnapshot_);
    }
    return OfflineRenderer::renderToWav(*localCopy, req, nullptr, cancelFlag);
}

EngineTelemetry AudioEngine::getTelemetry() const noexcept {
    EngineTelemetry copy;
    for (;;) {
        const uint64_t s1 = telemetrySeq_.load(std::memory_order_acquire);
        if (s1 & 1u) continue;
        copy = telemetryBuffer_;
        const uint64_t s2 = telemetrySeq_.load(std::memory_order_acquire);
        if (s1 == s2) break;
    }
    copy.deviceConnected = deviceManager_.isStreamRunning() && !deviceManager_.wasDeviceDisconnected();
    copy.estimatedLatencyMs = deviceManager_.estimatedLatencyMs();
    return copy;
}

void AudioEngine::audioCallback(
    const float* inputInterleaved,
    uint32_t inputChannels,
    float* outputInterleaved,
    uint32_t outputChannels,
    uint32_t frameCount,
    double
) noexcept {
    const auto cbStart = std::chrono::steady_clock::now();
    rtEpoch_.fetch_add(1, std::memory_order_acq_rel);

    const size_t nFrames = std::min<size_t>(frameCount, TimelineRenderer::kMaxBlockFrames);
    const EngineSnapshot* snap = activeSnapshot_.load(std::memory_order_acquire);

    // Zero output if no output buffer or channels
    if (outputInterleaved && outputChannels > 0) {
        std::memset(outputInterleaved, 0, nFrames * outputChannels * sizeof(float));
    }

    // 1. Measure real hardware input & optionally record / monitor
    float inPeakL = 0.0f;
    float inPeakR = 0.0f;
    bool inClip = false;
    float liveMin = 0.0f;
    float liveMax = 0.0f;

    float armedMonitorGain = 0.0f;
    float armedInputGain = 1.0f;
    bool anyMonitor = false;
    if (snap) {
        for (const auto& t : snap->tracks) {
            if (t.armed) {
                armedInputGain = dbToLinear(t.inputGainDb);
                if (t.monitorInput) {
                    anyMonitor = true;
                    armedMonitorGain = std::max(armedMonitorGain, dbToLinear(t.volumeDb));
                }
            }
        }
    }

    if (inputInterleaved && inputChannels > 0) {
        for (size_t i = 0; i < nFrames; ++i) {
            const float sL = sanitizeSample(inputInterleaved[i * inputChannels + 0]) * armedInputGain;
            const float sR = (inputChannels > 1)
                ? sanitizeSample(inputInterleaved[i * inputChannels + 1]) * armedInputGain
                : sL;
            rtRecordScratch_[i * 2 + 0] = sL;
            rtRecordScratch_[i * 2 + 1] = sR;

            const float aL = std::abs(sL);
            const float aR = std::abs(sR);
            if (aL > inPeakL) inPeakL = aL;
            if (aR > inPeakR) inPeakR = aR;
            if (aL > 1.0f || aR > 1.0f) inClip = true;

            if (sL < liveMin) liveMin = sL;
            if (sL > liveMax) liveMax = sL;
        }

        if (isRecording_.load(std::memory_order_acquire)) {
            recorder_.pushSamplesFromRtThread(rtRecordScratch_.data(), nFrames);
        }
    }

    // 2. Render timeline playback when playing
    RenderBlockStats stats{};
    int64_t pos = playheadSamples_.load(std::memory_order_acquire);
    const bool playing = isPlaying_.load(std::memory_order_acquire);

    if (snap && playing && outputInterleaved && outputChannels >= 2) {
        if (snap->loopEnabled && snap->loopEndSamples > snap->loopStartSamples && !isRecording_.load(std::memory_order_acquire)) {
            size_t rendered = 0;
            while (rendered < nFrames) {
                if (pos >= snap->loopEndSamples) {
                    pos = snap->loopStartSamples;
                }
                const int64_t untilLoop = snap->loopEndSamples - pos;
                const size_t chunk = std::min<size_t>(nFrames - rendered, static_cast<size_t>(std::max<int64_t>(1, untilLoop)));
                RenderBlockStats chunkStats{};
                rtRenderer_.renderBlock(
                    *snap,
                    pos,
                    outputInterleaved + rendered * 2,
                    chunk,
                    chunkStats,
                    rtMetroState_,
                    true
                );
                stats.masterPeakL = std::max(stats.masterPeakL, chunkStats.masterPeakL);
                stats.masterPeakR = std::max(stats.masterPeakR, chunkStats.masterPeakR);
                stats.masterRmsL = std::max(stats.masterRmsL, chunkStats.masterRmsL);
                stats.masterRmsR = std::max(stats.masterRmsR, chunkStats.masterRmsR);
                stats.masterMomentaryLufs = chunkStats.masterMomentaryLufs;
                stats.masterShortTermLufs = chunkStats.masterShortTermLufs;
                stats.masterTruePeakDb = std::max(stats.masterTruePeakDb, chunkStats.masterTruePeakDb);
                stats.masterLimiterGrDb = std::max(stats.masterLimiterGrDb, chunkStats.masterLimiterGrDb);
                stats.masterClipping = stats.masterClipping || chunkStats.masterClipping;
                stats.trackCount = chunkStats.trackCount;
                stats.trackMeters = chunkStats.trackMeters;
                pos += static_cast<int64_t>(chunk);
                rendered += chunk;
            }
        } else {
            rtRenderer_.renderBlock(*snap, pos, outputInterleaved, nFrames, stats, rtMetroState_, true);
            pos += static_cast<int64_t>(nFrames);
        }
        playheadSamples_.store(pos, std::memory_order_release);
    }

    // 3. Add dry software monitoring of armed input (non-destructive)
    if (anyMonitor && inputInterleaved && inputChannels > 0 && outputInterleaved && outputChannels >= 2) {
        const float masterLin = snap ? dbToLinear(snap->masterVolumeDb) : 1.0f;
        const float monGain = armedMonitorGain * masterLin;
        for (size_t i = 0; i < nFrames; ++i) {
            const float outL = sanitizeSample(outputInterleaved[i * outputChannels + 0] + rtRecordScratch_[i * 2 + 0] * monGain);
            const float outR = sanitizeSample(outputInterleaved[i * outputChannels + 1] + rtRecordScratch_[i * 2 + 1] * monGain);
            outputInterleaved[i * outputChannels + 0] = outL;
            outputInterleaved[i * outputChannels + 1] = outR;
            stats.masterPeakL = std::max(stats.masterPeakL, std::abs(outL));
            stats.masterPeakR = std::max(stats.masterPeakR, std::abs(outR));
            if (std::abs(outL) > 1.0f || std::abs(outR) > 1.0f) stats.masterClipping = true;
        }
    }

    const auto cbEnd = std::chrono::steady_clock::now();
    const double elapsedUs = std::chrono::duration<double, std::micro>(cbEnd - cbStart).count();
    const uint32_t sr = snap ? snap->sampleRate : 48000;
    const double budgetUs = (static_cast<double>(nFrames) / static_cast<double>(sr)) * 1'000'000.0;
    const float cpuPct = budgetUs > 0.0 ? static_cast<float>((elapsedUs / budgetUs) * 100.0) : 0.0f;
    if (cpuPct > 98.0f) {
        xrunCount_.fetch_add(1, std::memory_order_relaxed);
    }

    // 4. Publish lock-free telemetry snapshot via seqlock
    telemetrySeq_.fetch_add(1, std::memory_order_release); // odd = write in progress
    telemetryBuffer_.playheadSamples = pos;
    telemetryBuffer_.sampleRate = sr;
    telemetryBuffer_.bufferSizeFrames = static_cast<uint32_t>(nFrames);
    telemetryBuffer_.isPlaying = playing;
    telemetryBuffer_.isRecording = isRecording_.load(std::memory_order_relaxed);
    telemetryBuffer_.isLooping = snap ? snap->loopEnabled : false;
    telemetryBuffer_.loopStartSamples = snap ? snap->loopStartSamples : 0;
    telemetryBuffer_.loopEndSamples = snap ? snap->loopEndSamples : 0;
    telemetryBuffer_.recordedFrames = recorder_.framesWritten();
    telemetryBuffer_.masterPeakL = stats.masterPeakL;
    telemetryBuffer_.masterPeakR = stats.masterPeakR;
    telemetryBuffer_.masterRmsL = stats.masterRmsL;
    telemetryBuffer_.masterRmsR = stats.masterRmsR;
    telemetryBuffer_.masterMomentaryLufs = stats.masterMomentaryLufs;
    telemetryBuffer_.masterShortTermLufs = stats.masterShortTermLufs;
    telemetryBuffer_.masterTruePeakDb = stats.masterTruePeakDb;
    telemetryBuffer_.masterLimiterGrDb = stats.masterLimiterGrDb;
    telemetryBuffer_.masterClipping = stats.masterClipping;
    telemetryBuffer_.inputPeakL = inPeakL;
    telemetryBuffer_.inputPeakR = inPeakR;
    telemetryBuffer_.inputClipping = inClip;
    telemetryBuffer_.audioCpuLoadPercent = cpuPct;
    telemetryBuffer_.xrunCount = xrunCount_.load(std::memory_order_relaxed);
    telemetryBuffer_.activeTrackCount = stats.trackCount;
    telemetryBuffer_.trackMeters = stats.trackMeters;

    const uint32_t wp = telemetryBuffer_.liveWaveWritePos % kLiveWaveBins;
    telemetryBuffer_.liveWave[wp] = LiveWaveSample{ liveMin, liveMax };
    telemetryBuffer_.liveWaveWritePos = (wp + 1) % kLiveWaveBins;
    telemetrySeq_.fetch_add(1, std::memory_order_release); // even = stable

    rtEpoch_.fetch_add(1, std::memory_order_acq_rel);
}

} // namespace vb
