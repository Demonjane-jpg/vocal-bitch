#include "vb/timeline/AudioEngine.h"

#include "vb/core/Utf8Path.h"
#include "vb/io/WavIO.h"
#include "vb/timeline/OfflineRenderer.h"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstring>
#include <filesystem>
#include <thread>
#include <unordered_set>

namespace vb {

namespace {

std::string toLowerAscii(std::string s) {
    for (char& ch : s) {
        ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
    }
    return s;
}

void sortTrackAutomation(std::vector<TrackState>& tracks) {
    for (auto& tr : tracks) {
        for (auto& lane : tr.automation) {
            std::stable_sort(
                lane.points.begin(),
                lane.points.end(),
                [](const AutomationPoint& a, const AutomationPoint& b) noexcept {
                    return a.samplePos < b.samplePos;
                }
            );
        }
    }
}

} // namespace

AudioEngine::AudioEngine() {
    rtRecordScratch_.resize(TimelineRenderer::kMaxBlockFrames * 2, 0.0f);
    rtMonitorScratch_.resize(TimelineRenderer::kMaxBlockFrames * 2, 0.0f);
    rtStereoScratch_.resize(TimelineRenderer::kMaxBlockFrames * 2, 0.0f);
    rtMonitorChain_.prepare(projectSampleRate_);
    {
        std::lock_guard<std::mutex> lock(controlMutex_);
        publishSnapshot(buildSnapshotLocked());
    }

    // Attempt default WASAPI Shared open (soft-fails if headless environment has no audio endpoint)
    AudioDeviceConfig defCfg;
    defCfg.api = AudioApi::WasapiShared;
    defCfg.sampleRate = 48000;
    defCfg.bufferSizeFrames = 256;
    defCfg.inputChannels = 1;
    defCfg.outputChannels = 2;
    defCfg.enableInput = true;
    std::string err;
    if (deviceManager_.openAndStart(
            defCfg,
            [this](const float* in, uint32_t inCh, float* out, uint32_t outCh, uint32_t frames, double cpu) noexcept {
                audioCallback(in, inCh, out, outCh, frames, cpu);
            },
            err)) {
        const AudioDeviceConfig actual = deviceManager_.activeConfig();
        const uint32_t actualSr = clampSampleRate(actual.sampleRate);
        activeInputChannelIndex_.store(actual.inputChannelIndex, std::memory_order_release);
        if (actualSr != projectSampleRate_) {
            // Re-prepare renderer off RT thread to match hardware native rate
            deviceManager_.stopAndClose();
            rtRenderer_.prepare(actualSr);
            rtMonitorChain_.prepare(actualSr);
            rtMonitorSnapVersion_ = 0;
            {
                std::lock_guard<std::mutex> lock(controlMutex_);
                projectSampleRate_ = actualSr;
                atomicSampleRate_.store(actualSr, std::memory_order_release);
                publishSnapshot(buildSnapshotLocked());
            }
            AudioDeviceConfig retryCfg = actual;
            retryCfg.sampleRate = actualSr;
            deviceManager_.openAndStart(
                retryCfg,
                [this](const float* in, uint32_t inCh, float* out, uint32_t outCh, uint32_t frames, double cpu) noexcept {
                    audioCallback(in, inCh, out, outCh, frames, cpu);
                },
                err
            );
        }
    }
}

AudioEngine::~AudioEngine() {
    if (isRecording_.load(std::memory_order_acquire)) {
        stopRecording(false, "");
    }
    deviceManager_.stopAndClose();
    std::lock_guard<std::mutex> lock(controlMutex_);
    activeSnapshot_.store(nullptr, std::memory_order_seq_cst);
    retiredSnapshots_.clear();
    currentOwnedSnapshot_.reset();
}

std::unique_ptr<EngineSnapshot> AudioEngine::buildSnapshotLocked() {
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
    snap->sources.reserve(sources_.size());
    for (const auto& [k, v] : sources_) {
        snap->sources.emplace(k, v.buffer);
    }
    return snap;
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

    // Stop active stream first so we can safely prepare rtRenderer_ off the RT thread
    const uint32_t desiredSr = clampSampleRate(config.sampleRate);
    deviceManager_.stopAndClose();
    if (desiredSr != rtRenderer_.preparedSampleRate()) {
        rtRenderer_.prepare(desiredSr);
        rtMonitorChain_.prepare(desiredSr);
        rtMonitorSnapVersion_ = 0;
    }

    const bool ok = deviceManager_.openAndStart(
        config,
        [this](const float* in, uint32_t inCh, float* out, uint32_t outCh, uint32_t frames, double cpu) noexcept {
            audioCallback(in, inCh, out, outCh, frames, cpu);
        },
        errorOut
    );
    if (!ok) {
        return false;
    }

    const AudioDeviceConfig actual = deviceManager_.activeConfig();
    const uint32_t actualSr = clampSampleRate(actual.sampleRate);
    activeInputChannelIndex_.store(actual.inputChannelIndex, std::memory_order_release);

    if (actualSr != rtRenderer_.preparedSampleRate()) {
        deviceManager_.stopAndClose();
        rtRenderer_.prepare(actualSr);
        rtMonitorChain_.prepare(actualSr);
        rtMonitorSnapVersion_ = 0;
        AudioDeviceConfig reopenCfg = config;
        reopenCfg.sampleRate = actualSr;
        if (!deviceManager_.openAndStart(
                reopenCfg,
                [this](const float* in, uint32_t inCh, float* out, uint32_t outCh, uint32_t frames, double cpu) noexcept {
                    audioCallback(in, inCh, out, outCh, frames, cpu);
                },
                errorOut)) {
            return false;
        }
    }

    if (actualSr != projectSampleRate_) {
        projectSampleRate_ = actualSr;
        atomicSampleRate_.store(actualSr, std::memory_order_release);

        // Resample already-cached audio sources to match the new device sample rate
        for (auto& [id, entry] : sources_) {
            if (entry.filePath.empty()) continue;
            WavLoadResult reloaded = readWavFile(entry.filePath, actualSr);
            if (reloaded.ok) {
                auto bufPtr = std::make_shared<const AudioBuffer>(std::move(reloaded.buffer));
                entry.peaks = WaveformCache::buildFromBuffer(*bufPtr);
                entry.buffer = std::move(bufPtr);
            }
        }

        publishSnapshot(buildSnapshotLocked());
    }
    return true;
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
    if (sourceId.empty()) {
        errorOut = "sourceId must not be empty.";
        return false;
    }

    // Retry once if projectSampleRate_ changes concurrently during disk decode/resample
    for (int attempt = 0; attempt < 2; ++attempt) {
        uint32_t targetRate = 48000;
        {
            std::lock_guard<std::mutex> lock(controlMutex_);
            targetRate = projectSampleRate_;
        }

        WavLoadResult wav = readWavFile(filePath, targetRate);
        if (!wav.ok) {
            errorOut = wav.errorMessage;
            return false;
        }

        auto bufPtr = std::make_shared<const AudioBuffer>(std::move(wav.buffer));
        WaveformCache peaks = WaveformCache::buildFromBuffer(*bufPtr);

        std::lock_guard<std::mutex> lock(controlMutex_);
        if (projectSampleRate_ != targetRate && attempt == 0) {
            continue;
        }

        framesOut = bufPtr->frameCount;
        origRateOut = wav.originalSampleRate;

        LoadedSourceEntry entry;
        entry.sourceId = sourceId;
        entry.filePath = filePath;
        entry.buffer = std::move(bufPtr);
        entry.peaks = std::move(peaks);
        sources_[sourceId] = std::move(entry);

        publishSnapshot(buildSnapshotLocked());
        return true;
    }
    return false;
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
    if (it == sources_.end() || !it->second.buffer) return false;
    const int64_t total = static_cast<int64_t>(it->second.buffer->frameCount);
    const int64_t effectiveEnd = (endSample < 0) ? total : std::min(endSample, total);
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
    std::string& errorOut,
    bool autoProfile
) {
    DenoiseResult empty;
    const WavLoadResult loaded = readWavFile(inputPath, 0);
    if (!loaded.ok) {
        errorOut = loaded.errorMessage;
        return empty;
    }
    const int64_t nStart = std::max<int64_t>(0, noiseStartSample);
    const int64_t nEnd = noiseEndSample;
    // Automatically find quietest room-tone frames when no explicit noise window is supplied
    // (avoids capturing the singer's voice at sample 0 as noise!).
    const NoiseProfile prof = (autoProfile || nEnd <= nStart)
        ? SpectralNoiseReducer::autoCaptureNoiseProfile(loaded.buffer, 2048)
        : SpectralNoiseReducer::captureNoiseProfile(loaded.buffer, nStart, nEnd, 2048);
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

VocalEnhanceResult AudioEngine::enhanceVocalWavFile(
    const std::string& inputPath,
    const std::string& outputPath,
    const VocalEnhanceConfig& cfg,
    std::string& errorOut
) {
    VocalEnhanceResult empty;
    const WavLoadResult loaded = readWavFile(inputPath, 0);
    if (!loaded.ok) {
        errorOut = loaded.errorMessage;
        return empty;
    }
    VocalEnhanceResult res = VocalEnhancer::enhance(loaded.buffer, cfg);
    if (!res.ok) {
        errorOut = "Vocal enhancement failed.";
        return res;
    }
    const WavWriteResult wr = writeWavFile(outputPath, res.enhancedBuffer, BitDepth::Int24, false);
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
    localCopy->referenceAuditionActive = false;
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
    if (buf.empty()) {
        errorOut = "No valid MIDI notes to synthesize.";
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

bool AudioEngine::batchExportStems(
    const std::string& outputDir,
    uint32_t sampleRate,
    BitDepth bitDepth,
    float targetLufs,
    std::vector<std::string>& exportedFilesOut,
    std::string& errorOut
) {
    if (outputDir.empty()) {
        errorOut = "Output directory must not be empty.";
        return false;
    }

    std::unique_ptr<EngineSnapshot> baseSnap;
    {
        std::lock_guard<std::mutex> lock(controlMutex_);
        if (!currentOwnedSnapshot_) {
            errorOut = "No project graph loaded.";
            return false;
        }
        baseSnap = std::make_unique<EngineSnapshot>(*currentOwnedSnapshot_);
    }
    baseSnap->referenceAuditionActive = false;

    const std::filesystem::path dirPath = pathFromUtf8(outputDir);
    try {
        std::filesystem::create_directories(dirPath);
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

    std::unordered_set<std::string> usedLowerNames;
    usedLowerNames.insert("master"); // Reserve MASTER.wav strictly for the full mixdown
    std::string stemErrors;

    // 1. Export each non-muted, non-reference track with audible clips isolated cleanly
    for (const auto& tr : baseSnap->tracks) {
        if (tr.isReference || tr.mute || tr.clips.empty()) continue;
        bool hasPlayableClip = false;
        for (const auto& c : tr.clips) {
            if (!c.muted && c.durationSamples > 0) {
                hasPlayableClip = true;
                break;
            }
        }
        if (!hasPlayableClip) continue;

        EngineSnapshot stemSnap = *baseSnap;
        stemSnap.referenceAuditionActive = false;
        stemSnap.mastering = MasteringParams{}; // Dry-master bus stems keep track FX & sends cleanly
        for (auto& st : stemSnap.tracks) {
            if (!st.isReference) {
                st.solo = (st.id == tr.id);
                st.mute = (st.id != tr.id);
            }
        }

        std::string baseName = sanitizeName(tr.name);
        if (toLowerAscii(baseName) == "master") {
            baseName += "_track";
        }
        std::string candidate = baseName;
        int suffix = 2;
        while (!usedLowerNames.insert(toLowerAscii(candidate)).second) {
            candidate = baseName + "_" + std::to_string(suffix++);
        }

        const std::string stemPath = pathToUtf8(dirPath / pathFromUtf8(candidate + ".wav"));
        ExportWavRequest req;
        req.outputPath = stemPath;
        req.sampleRate = sampleRate;
        req.bitDepth = bitDepth;
        req.channels = 2;
        req.applyDither = (bitDepth == BitDepth::Int16);
        const ExportWavResult res = OfflineRenderer::renderToWav(stemSnap, req, nullptr, nullptr);
        if (res.ok) {
            exportedFilesOut.push_back(stemPath);
        } else {
            if (!stemErrors.empty()) stemErrors += "; ";
            stemErrors += candidate + ": " + res.errorMessage;
        }
    }

    // 2. Export full Master mix
    const std::string masterPath = pathToUtf8(dirPath / pathFromUtf8("MASTER.wav"));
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
        errorOut = "MASTER.wav failed: " + masterRes.errorMessage;
        if (!stemErrors.empty()) {
            errorOut += " (stem errors: " + stemErrors + ")";
        }
        return false;
    }
    exportedFilesOut.push_back(masterPath);

    if (!stemErrors.empty()) {
        errorOut = "One or more stems failed: " + stemErrors;
        return false;
    }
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
    sortTrackAutomation(tracks);

    std::lock_guard<std::mutex> lock(controlMutex_);
    if (sampleRate > 0) {
        const uint32_t clampedSr = clampSampleRate(sampleRate);
        if (clampedSr != projectSampleRate_ && !deviceManager_.isStreamRunning()) {
            projectSampleRate_ = clampedSr;
            atomicSampleRate_.store(clampedSr, std::memory_order_release);
            rtRenderer_.prepare(clampedSr);
        }
    }
    tempoBpm_ = clampFiniteD(tempoBpm, 20.0, 999.0, tempoBpm_);
    metronomeEnabled_ = metronomeEnabled;
    metronomeVolumeDb_ = clampFinite(metronomeVolumeDb, kMinGainDb, 12.0f, -6.0f);
    loopEnabled_ = loopEnabled;
    loopStartSamples_ = std::max<int64_t>(0, loopStartSamples);
    loopEndSamples_ = std::max<int64_t>(loopStartSamples_, loopEndSamples);
    masterVolumeDb_ = clampFinite(masterVolumeDb, kMinGainDb, 24.0f, 0.0f);
    mastering_ = mastering;
    referenceAuditionActive_ = referenceAuditionActive;
    tracks_ = std::move(tracks);

    publishSnapshot(buildSnapshotLocked());
}

void AudioEngine::publishSnapshot(std::unique_ptr<EngineSnapshot> nextSnapshot) {
    // Store new snapshot pointer FIRST with seq_cst, THEN observe rtEpoch_ with seq_cst.
    // Paired with RT callback's seq_cst fetch_add(1) BEFORE seq_cst load(activeSnapshot_),
    // this establishes a total order guaranteeing zero use-after-free.
    activeSnapshot_.store(nextSnapshot.get(), std::memory_order_seq_cst);
    const uint64_t epochAfterSwap = rtEpoch_.load(std::memory_order_seq_cst);
    if (currentOwnedSnapshot_) {
        retiredSnapshots_.push_back(RetiredSnapshot{
            std::move(currentOwnedSnapshot_),
            epochAfterSwap
        });
    }
    currentOwnedSnapshot_ = std::move(nextSnapshot);
    reclaimRetiredSnapshots();
}

void AudioEngine::reclaimRetiredSnapshots() {
    const uint64_t currentEpoch = rtEpoch_.load(std::memory_order_acquire);
    const bool running = deviceManager_.isStreamRunning();
    retiredSnapshots_.erase(
        std::remove_if(
            retiredSnapshots_.begin(),
            retiredSnapshots_.end(),
            [&](const RetiredSnapshot& r) {
                if (!running) return true;
                // Even epochAfterSwap => no RT callback was inside its critical section at swap time.
                if ((r.retiredAfterEpoch & 1u) == 0u) return true;
                // Odd epochAfterSwap => wait until that single RT callback exits (advances epoch).
                return currentEpoch != r.retiredAfterEpoch;
            }
        ),
        retiredSnapshots_.end()
    );
}

void AudioEngine::play() {
    metroResetPending_.store(true, std::memory_order_release);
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
    metroResetPending_.store(true, std::memory_order_release);
}

int64_t AudioEngine::seek(int64_t samplePos) {
    const int64_t clamped = std::max<int64_t>(0, samplePos);
    playheadSamples_.store(clamped, std::memory_order_release);
    metroResetPending_.store(true, std::memory_order_release);
    return clamped;
}

void AudioEngine::setLoop(bool enabled, int64_t startSamples, int64_t endSamples) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    loopEnabled_ = enabled;
    loopStartSamples_ = std::max<int64_t>(0, startSamples);
    loopEndSamples_ = std::max<int64_t>(loopStartSamples_, endSamples);
    publishSnapshot(buildSnapshotLocked());
}

void AudioEngine::setMetronome(bool enabled, float volumeDb, double tempoBpm) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    metronomeEnabled_ = enabled;
    metronomeVolumeDb_ = clampFinite(volumeDb, kMinGainDb, 12.0f, -6.0f);
    if (std::isfinite(tempoBpm) && tempoBpm > 1.0) {
        tempoBpm_ = clampFiniteD(tempoBpm, 20.0, 999.0, tempoBpm_);
    }
    publishSnapshot(buildSnapshotLocked());
}

bool AudioEngine::startRecording(const std::string& outputWavPath, uint64_t targetTrackId, std::string& errorOut) {
    std::lock_guard<std::mutex> lock(controlMutex_);
    if (isRecording_.load(std::memory_order_acquire)) {
        errorOut = "Recording is already in progress.";
        return false;
    }
    if (!deviceManager_.isStreamRunning() || deviceManager_.wasDeviceDisconnected()) {
        errorOut = "Audio stream is not active or device was disconnected. Configure an audio device first.";
        return false;
    }
    if (!deviceManager_.hasCaptureStream()) {
        errorOut = "Active audio device is playback-only (no capture microphone stream open). Enable input in Audio Devices.";
        return false;
    }

    if (!recorder_.start(outputWavPath, projectSampleRate_, 2, BitDepth::Int24)) {
        const std::string recErr = recorder_.lastError();
        errorOut = recErr.empty()
            ? ("Unable to create WAV file for recording: " + outputWavPath)
            : recErr;
        return false;
    }

    recordStartSample_.store(playheadSamples_.load(std::memory_order_acquire), std::memory_order_release);
    recordTargetTrackId_.store(targetTrackId, std::memory_order_release);
    metroResetPending_.store(true, std::memory_order_release);
    isRecording_.store(true, std::memory_order_release);
    isPlaying_.store(true, std::memory_order_release);
    return true;
}

RecordingStopResult AudioEngine::stopRecording(bool loadIntoSourceCache, const std::string& newSourceId) {
    RecordingStopResult res;
    {
        std::lock_guard<std::mutex> lock(controlMutex_);
        isRecording_.store(false, std::memory_order_release);
        isPlaying_.store(false, std::memory_order_release);
        res = recorder_.stop();
    }

    if (res.ok && loadIntoSourceCache && !newSourceId.empty() && res.framesWritten > 0) {
        std::string err;
        size_t frames = 0;
        uint32_t rate = 0;
        if (!loadSource(newSourceId, res.filePath, err, frames, rate)) {
            res.ok = false;
            res.errorMessage = "Recording saved to disk, but failed to load into engine cache: " + err;
        }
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
    if (!req.honorReferenceAudition) {
        localCopy->referenceAuditionActive = false;
    }
    return OfflineRenderer::renderToWav(*localCopy, req, nullptr, cancelFlag);
}

EngineTelemetry AudioEngine::getTelemetry() const noexcept {
    EngineTelemetry copy{};
    for (int tries = 0; tries < 64; ++tries) {
        const uint64_t s1 = telemetrySeq_.load(std::memory_order_relaxed);
        std::atomic_thread_fence(std::memory_order_acquire);
        if (s1 & 1u) {
            std::this_thread::yield();
            continue;
        }
        copy = telemetryBuffer_;
        std::atomic_thread_fence(std::memory_order_acquire);
        const uint64_t s2 = telemetrySeq_.load(std::memory_order_relaxed);
        if (s1 == s2) break;
    }

    // Overlay authoritative live atomics so seek/stop/idle states are never stale
    copy.playheadSamples = playheadSamples_.load(std::memory_order_acquire);
    copy.isPlaying = isPlaying_.load(std::memory_order_acquire);
    copy.isRecording = isRecording_.load(std::memory_order_acquire);
    copy.recordedFrames = recorder_.framesWritten();
    copy.sampleRate = atomicSampleRate_.load(std::memory_order_acquire);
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

    // RCU critical section enter: odd epoch BEFORE loading activeSnapshot_ (both seq_cst)
    rtEpoch_.fetch_add(1, std::memory_order_seq_cst);
    const EngineSnapshot* snap = activeSnapshot_.load(std::memory_order_seq_cst);

    if (frameCount == 0) {
        rtEpoch_.fetch_add(1, std::memory_order_release);
        return;
    }

    // Zero FULL output buffer regardless of frameCount or channel count
    if (outputInterleaved && outputChannels > 0) {
        std::memset(outputInterleaved, 0, static_cast<size_t>(frameCount) * outputChannels * sizeof(float));
    }

    if (metroResetPending_.exchange(false, std::memory_order_acq_rel)) {
        rtMetroState_.lastBeatIndex = -1;
        rtMetroState_.samplesRemaining = 0;
        rtMetroState_.env = 0.0f;
    }

    const bool recording = isRecording_.load(std::memory_order_acquire);
    const uint64_t targetTrackId = recordTargetTrackId_.load(std::memory_order_acquire);

    float armedMonitorGain = 0.0f;
    float armedInputGain = 1.0f;
    bool foundTargetGain = false;
    bool foundAnyArmedGain = false;
    bool anyMonitor = false;
    bool monitorProcessed = false;
    const TrackState* monFxTrack = nullptr;
    if (snap) {
        for (const auto& t : snap->tracks) {
            if (t.isReference) continue;
            if (recording && targetTrackId != 0 && t.id == targetTrackId) {
                armedInputGain = dbToLinear(t.inputGainDb);
                foundTargetGain = true;
            }
            if (t.armed) {
                if (!foundTargetGain && !foundAnyArmedGain) {
                    armedInputGain = dbToLinear(t.inputGainDb);
                    foundAnyArmedGain = true;
                }
                if (t.monitorInput) {
                    anyMonitor = true;
                    armedMonitorGain = std::max(armedMonitorGain, dbToLinear(t.volumeDb));
                    if (t.monitorProcessed && !monFxTrack) {
                        monitorProcessed = true;
                        monFxTrack = &t;
                    }
                }
            }
        }
        if (monitorProcessed && monFxTrack) {
            if (rtMonitorSnapVersion_ != snap->version || rtMonitorTrackId_ != monFxTrack->id) {
                if (rtMonitorTrackId_ != monFxTrack->id) {
                    rtMonitorChain_.reset();
                }
                rtMonitorChain_.setParams(monFxTrack->effects);
                rtMonitorSnapVersion_ = snap->version;
                rtMonitorTrackId_ = monFxTrack->id;
            }
        }
    }

    const uint32_t chOffset = (inputChannels > 0)
        ? std::min(activeInputChannelIndex_.load(std::memory_order_acquire), inputChannels - 1)
        : 0u;

    float inPeakL = 0.0f;
    float inPeakR = 0.0f;
    bool inClip = false;
    float liveMin = 0.0f;
    float liveMax = 0.0f;

    RenderBlockStats stats{};
    double masterSqSumL = 0.0;
    double masterSqSumR = 0.0;
    std::array<double, kMaxTelemetryTracks> trackSqSumL{};
    std::array<double, kMaxTelemetryTracks> trackSqSumR{};

    const int64_t startPos = playheadSamples_.load(std::memory_order_acquire);
    int64_t pos = startPos;
    const bool playing = isPlaying_.load(std::memory_order_acquire);
    const float masterLin = snap ? dbToLinear(snap->masterVolumeDb) : 1.0f;
    const float monGain = armedMonitorGain * masterLin;

    size_t done = 0;
    while (done < frameCount) {
        const size_t nFrames = std::min<size_t>(frameCount - done, TimelineRenderer::kMaxBlockFrames);

        // 1. Capture real hardware input
        if (inputInterleaved && inputChannels > 0) {
            const float* inPtr = inputInterleaved + done * inputChannels;
            for (size_t i = 0; i < nFrames; ++i) {
                const size_t base = i * inputChannels;
                const float sL = sanitizeSample(inPtr[base + chOffset]) * armedInputGain;
                const float sR = (chOffset + 1 < inputChannels)
                    ? sanitizeSample(inPtr[base + chOffset + 1]) * armedInputGain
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

            if (recording) {
                recorder_.pushSamplesFromRtThread(rtRecordScratch_.data(), nFrames);
            }
        }

        // 2. Render timeline stereo mix into pre-allocated rtStereoScratch_
        std::fill_n(rtStereoScratch_.data(), nFrames * 2, 0.0f);
        if (snap && playing) {
            if (snap->loopEnabled && snap->loopEndSamples > snap->loopStartSamples && !recording) {
                size_t rendered = 0;
                while (rendered < nFrames) {
                    if (pos >= snap->loopEndSamples) {
                        pos = snap->loopStartSamples;
                        rtMetroState_.lastBeatIndex = -1;
                    }
                    const int64_t untilLoop = snap->loopEndSamples - pos;
                    const size_t chunk = std::min<size_t>(
                        nFrames - rendered,
                        static_cast<size_t>(std::max<int64_t>(1, untilLoop))
                    );
                    RenderBlockStats cs{};
                    rtRenderer_.renderBlock(
                        *snap,
                        pos,
                        rtStereoScratch_.data() + rendered * 2,
                        chunk,
                        cs,
                        rtMetroState_,
                        true
                    );
                    const double cD = static_cast<double>(chunk);
                    stats.masterPeakL = std::max(stats.masterPeakL, cs.masterPeakL);
                    stats.masterPeakR = std::max(stats.masterPeakR, cs.masterPeakR);
                    masterSqSumL += static_cast<double>(cs.masterRmsL) * static_cast<double>(cs.masterRmsL) * cD;
                    masterSqSumR += static_cast<double>(cs.masterRmsR) * static_cast<double>(cs.masterRmsR) * cD;
                    stats.masterMomentaryLufs = cs.masterMomentaryLufs;
                    stats.masterShortTermLufs = cs.masterShortTermLufs;
                    stats.masterTruePeakDb = std::max(stats.masterTruePeakDb, cs.masterTruePeakDb);
                    stats.masterLimiterGrDb = std::max(stats.masterLimiterGrDb, cs.masterLimiterGrDb);
                    stats.masterClipping = stats.masterClipping || cs.masterClipping;
                    stats.trackCount = cs.trackCount;
                    for (uint32_t ti = 0; ti < cs.trackCount && ti < kMaxTelemetryTracks; ++ti) {
                        auto& dst = stats.trackMeters[ti];
                        const auto& src = cs.trackMeters[ti];
                        dst.trackId = src.trackId;
                        dst.peakL = std::max(dst.peakL, src.peakL);
                        dst.peakR = std::max(dst.peakR, src.peakR);
                        dst.gainReductionDb = std::max(dst.gainReductionDb, src.gainReductionDb);
                        trackSqSumL[ti] += static_cast<double>(src.rmsL) * static_cast<double>(src.rmsL) * cD;
                        trackSqSumR[ti] += static_cast<double>(src.rmsR) * static_cast<double>(src.rmsR) * cD;
                    }
                    pos += static_cast<int64_t>(chunk);
                    rendered += chunk;
                }
            } else {
                RenderBlockStats cs{};
                rtRenderer_.renderBlock(*snap, pos, rtStereoScratch_.data(), nFrames, cs, rtMetroState_, true);
                const double cD = static_cast<double>(nFrames);
                stats.masterPeakL = std::max(stats.masterPeakL, cs.masterPeakL);
                stats.masterPeakR = std::max(stats.masterPeakR, cs.masterPeakR);
                masterSqSumL += static_cast<double>(cs.masterRmsL) * static_cast<double>(cs.masterRmsL) * cD;
                masterSqSumR += static_cast<double>(cs.masterRmsR) * static_cast<double>(cs.masterRmsR) * cD;
                stats.masterMomentaryLufs = cs.masterMomentaryLufs;
                stats.masterShortTermLufs = cs.masterShortTermLufs;
                stats.masterTruePeakDb = std::max(stats.masterTruePeakDb, cs.masterTruePeakDb);
                stats.masterLimiterGrDb = std::max(stats.masterLimiterGrDb, cs.masterLimiterGrDb);
                stats.masterClipping = stats.masterClipping || cs.masterClipping;
                stats.trackCount = cs.trackCount;
                for (uint32_t ti = 0; ti < cs.trackCount && ti < kMaxTelemetryTracks; ++ti) {
                    auto& dst = stats.trackMeters[ti];
                    const auto& src = cs.trackMeters[ti];
                    dst.trackId = src.trackId;
                    dst.peakL = std::max(dst.peakL, src.peakL);
                    dst.peakR = std::max(dst.peakR, src.peakR);
                    dst.gainReductionDb = std::max(dst.gainReductionDb, src.gainReductionDb);
                    trackSqSumL[ti] += static_cast<double>(src.rmsL) * static_cast<double>(src.rmsL) * cD;
                    trackSqSumR[ti] += static_cast<double>(src.rmsR) * static_cast<double>(src.rmsR) * cD;
                }
                pos += static_cast<int64_t>(nFrames);
            }
        }

        // 3. Mix dry or processed software monitoring (saved WAV in audio/originals/ stays 100% pure dry!)
        if (outputInterleaved && outputChannels > 0) {
            const bool mixMon = anyMonitor && inputInterleaved && inputChannels > 0;
            const float* monSrc = rtRecordScratch_.data();
            if (mixMon && monitorProcessed) {
                std::memcpy(rtMonitorScratch_.data(), rtRecordScratch_.data(), nFrames * 2 * sizeof(float));
                float monGr = 0.0f;
                rtMonitorChain_.processBlock(rtMonitorScratch_.data(), nFrames, monGr);
                monSrc = rtMonitorScratch_.data();
            }
            float* outPtr = outputInterleaved + done * outputChannels;
            for (size_t i = 0; i < nFrames; ++i) {
                float outL = rtStereoScratch_[i * 2 + 0];
                float outR = rtStereoScratch_[i * 2 + 1];
                if (mixMon) {
                    float mL = monSrc[i * 2 + 0] * monGain;
                    float mR = monSrc[i * 2 + 1] * monGain;
                    // Gentle ear-protection soft clip on headphone monitor above -1 dBFS (0.891)
                    if (std::abs(mL) > 0.89f) mL = std::copysign(0.89f + 0.09f * std::tanh((std::abs(mL) - 0.89f) / 0.09f), mL);
                    if (std::abs(mR) > 0.89f) mR = std::copysign(0.89f + 0.09f * std::tanh((std::abs(mR) - 0.89f) / 0.09f), mR);
                    outL = sanitizeSample(outL + mL);
                    outR = sanitizeSample(outR + mR);
                    stats.masterPeakL = std::max(stats.masterPeakL, std::abs(outL));
                    stats.masterPeakR = std::max(stats.masterPeakR, std::abs(outR));
                    if (std::abs(outL) > 1.0f || std::abs(outR) > 1.0f) stats.masterClipping = true;
                }
                if (outputChannels == 1) {
                    outPtr[i] = 0.5f * (outL + outR);
                } else {
                    outPtr[i * outputChannels + 0] = outL;
                    outPtr[i * outputChannels + 1] = outR;
                }
            }
        }

        done += nFrames;
    }

    if (snap && playing) {
        const double totalD = static_cast<double>(frameCount);
        stats.masterRmsL = static_cast<float>(std::sqrt(masterSqSumL / totalD));
        stats.masterRmsR = static_cast<float>(std::sqrt(masterSqSumR / totalD));
        for (uint32_t ti = 0; ti < stats.trackCount && ti < kMaxTelemetryTracks; ++ti) {
            stats.trackMeters[ti].rmsL = static_cast<float>(std::sqrt(trackSqSumL[ti] / totalD));
            stats.trackMeters[ti].rmsR = static_cast<float>(std::sqrt(trackSqSumR[ti] / totalD));
        }

        // Only commit advanced playhead if seek()/stop() did not concurrently reposition it
        int64_t expected = startPos;
        playheadSamples_.compare_exchange_strong(expected, pos, std::memory_order_acq_rel, std::memory_order_relaxed);
    }

    const auto cbEnd = std::chrono::steady_clock::now();
    const double elapsedUs = std::chrono::duration<double, std::micro>(cbEnd - cbStart).count();
    const uint32_t sr = clampSampleRate(snap ? snap->sampleRate : atomicSampleRate_.load(std::memory_order_relaxed));
    const double budgetUs = (static_cast<double>(frameCount) / static_cast<double>(sr)) * 1'000'000.0;
    const float cpuPct = budgetUs > 0.0 ? static_cast<float>((elapsedUs / budgetUs) * 100.0) : 0.0f;
    if (cpuPct > 98.0f) {
        xrunCount_.fetch_add(1, std::memory_order_relaxed);
    }

    // 4. Publish lock-free telemetry snapshot via properly fenced seqlock
    telemetrySeq_.fetch_add(1, std::memory_order_relaxed); // odd = write in progress
    std::atomic_thread_fence(std::memory_order_release);

    telemetryBuffer_.playheadSamples = pos;
    telemetryBuffer_.sampleRate = sr;
    telemetryBuffer_.bufferSizeFrames = frameCount;
    telemetryBuffer_.isPlaying = playing;
    telemetryBuffer_.isRecording = recording;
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

    std::atomic_thread_fence(std::memory_order_release);
    telemetrySeq_.fetch_add(1, std::memory_order_relaxed); // even = stable

    // RCU critical section exit
    rtEpoch_.fetch_add(1, std::memory_order_release);
}

} // namespace vb
