#include <catch2/catch_test_macros.hpp>
#include <catch2/matchers/catch_matchers_floating_point.hpp>

#include "vb/core/Types.h"
#include "vb/dsp/MasteringChain.h"
#include "vb/dsp/SongAnalyzer.h"
#include "vb/timeline/TimelineRenderer.h"

#include <cmath>
#include <memory>
#include <vector>

using namespace vb;
using Catch::Matchers::WithinAbs;

TEST_CASE("MasteringChain True-Peak Limiter caps hot signal and Stereo Imager mono-folds", "[mastering]") {
    MasteringChain chain;
    chain.prepare(48000);

    MasteringParams params;
    params.bypassAll = false;
    params.imager.enabled = true;
    params.imager.width = 0.0f; // Fold stereo to exact mono
    params.limiter.enabled = true;
    params.limiter.ceilingDb = -1.0f;
    params.limiter.driveDb = 0.0f;
    params.limiter.releaseMs = 40.0f;
    chain.setParams(params);

    constexpr size_t nFrames = 4096;
    std::vector<float> buf(nFrames * 2, 0.0f);
    for (size_t i = 0; i < nFrames; ++i) {
        // Asymmetric hot stereo signal (2.0 peak L, 1.5 peak R -> +4.86 dBFS mid sum after mono-fold)
        const float phase = 2.0f * kPi * 440.0f * static_cast<float>(i) / 48000.0f;
        buf[i * 2 + 0] = 2.0f * std::sin(phase);
        buf[i * 2 + 1] = 1.5f * std::sin(phase);
    }

    float grDb = 0.0f, tpDb = -90.0f, momLufs = -70.0f, stLufs = -70.0f;
    chain.processBlock(buf.data(), nFrames, grDb, tpDb, momLufs, stLufs);

    const float ceilingLin = dbToLinear(-1.0f);
    float maxSample = 0.0f;
    float maxLrDiff = 0.0f;
    for (size_t i = 0; i < nFrames; ++i) {
        REQUIRE(std::isfinite(buf[i * 2 + 0]));
        REQUIRE(std::isfinite(buf[i * 2 + 1]));
        maxSample = std::max(maxSample, std::max(std::abs(buf[i * 2 + 0]), std::abs(buf[i * 2 + 1])));
        if (i > 128) {
            maxLrDiff = std::max(maxLrDiff, std::abs(buf[i * 2 + 0] - buf[i * 2 + 1]));
        }
    }

    REQUIRE(maxSample <= ceilingLin + 1e-4f);
    REQUIRE(grDb > 4.0f);
    REQUIRE(maxLrDiff < 1e-5f);
}

TEST_CASE("KWeightedLoudnessMeter and analyzeBufferLoudness match -14 LUFS calibration", "[mastering][lufs]") {
    AudioBuffer buf;
    buf.sampleRate = 48000;
    buf.channels = 2;
    buf.frameCount = 48000 * 2; // 2 seconds
    buf.samples.resize(buf.frameCount * 2, 0.0f);

    const float amp = dbToLinear(-14.0f);
    for (size_t i = 0; i < buf.frameCount; ++i) {
        const float s = amp * std::sin(2.0f * kPi * 1000.0f * static_cast<float>(i) / 48000.0f);
        buf.samples[i * 2 + 0] = s;
        buf.samples[i * 2 + 1] = s;
    }

    float intLufs = -70.0f, maxStLufs = -70.0f, tpDb = -90.0f, crestDb = 0.0f;
    MasteringChain::analyzeBufferLoudness(buf, intLufs, maxStLufs, tpDb, crestDb);
    REQUIRE_THAT(intLufs, WithinAbs(-14.0f, 1.0f));

    KWeightedLoudnessMeter rtMeter;
    rtMeter.prepare(48000);
    float mom = -70.0f, st = -70.0f;
    constexpr size_t kChunk = 2048;
    for (size_t off = 0; off < buf.frameCount; off += kChunk) {
        const size_t n = std::min(kChunk, buf.frameCount - off);
        rtMeter.processBlock(buf.samples.data() + off * 2, n, mom, st);
    }
    REQUIRE_THAT(mom, WithinAbs(-14.0f, 1.0f));
}

TEST_CASE("TimelineRenderer evaluates automation, aux reverb sends, and Reference A/B isolation", "[routing][automation]") {
    auto mainSrc = std::make_shared<AudioBuffer>();
    mainSrc->sampleRate = 48000;
    mainSrc->channels = 2;
    mainSrc->frameCount = 48000;
    mainSrc->samples.assign(mainSrc->frameCount * 2, 0.0f);
    for (size_t i = 0; i < 12000; ++i) { // First 0.25s impulse/tone
        const float s = 0.4f * std::sin(2.0f * kPi * 440.0f * static_cast<float>(i) / 48000.0f);
        mainSrc->samples[i * 2 + 0] = s;
        mainSrc->samples[i * 2 + 1] = s;
    }

    auto refSrc = std::make_shared<AudioBuffer>();
    refSrc->sampleRate = 48000;
    refSrc->channels = 2;
    refSrc->frameCount = 48000;
    refSrc->samples.assign(refSrc->frameCount * 2, 0.0f);
    for (size_t i = 0; i < 48000; ++i) {
        const float s = 0.35f * std::sin(2.0f * kPi * 880.0f * static_cast<float>(i) / 48000.0f);
        refSrc->samples[i * 2 + 0] = s;
        refSrc->samples[i * 2 + 1] = s;
    }

    EngineSnapshot snap;
    snap.sampleRate = 48000;
    snap.sources["main"] = mainSrc;
    snap.sources["ref"] = refSrc;
    snap.mastering.limiter.enabled = true;
    snap.mastering.limiter.ceilingDb = -6.0f;

    TrackState tMain;
    tMain.id = 1;
    tMain.name = "Lead";
    tMain.volumeDb = 0.0f;
    tMain.sendReverb = 0.8f;
    AutomationLane volLane;
    volLane.param = "volumeDb";
    volLane.points = { {0, -12.0f}, {24000, 0.0f} };
    tMain.automation.push_back(volLane);
    tMain.clips.push_back(AudioClip{ 1, "main", 0, 0, 48000, 0.0f, 0, 0, ClipFadeCurve::EqualPower, false });

    TrackState tRef;
    tRef.id = 2;
    tRef.name = "Reference";
    tRef.isReference = true;
    tRef.clips.push_back(AudioClip{ 2, "ref", 0, 0, 48000, 0.0f, 0, 0, ClipFadeCurve::EqualPower, false });

    snap.tracks = { tMain, tRef };

    TimelineRenderer renderer;
    MetronomeState metro{};
    RenderBlockStats stats{};
    std::vector<float> outEarly(2048 * 2, 0.0f);
    std::vector<float> outTail(2048 * 2, 0.0f);

    // 1. Normal mode: tMain renders attenuated near start & reverb sends produce tail after 0.25s silence
    renderer.renderBlock(snap, 0, outEarly.data(), 2048, stats, metro, false);
    const float peakEarly = stats.masterPeakL;
    REQUIRE(peakEarly > 0.05f);

    // Warm through main source + verify reverb tail beyond 12000 samples (after dry clip silence)
    for (int64_t p = 2048; p < 16384; p += 2048) {
        renderer.renderBlock(snap, p, outTail.data(), 2048, stats, metro, false);
    }
    REQUIRE(stats.masterPeakL > 0.002f); // Aux reverb tail present when mainSrc is 0 after frame 12000

    // 2. Reference A/B mode: isolates Reference Track (1.0 peak * 0.707 pan law = 0.707 > -6 dBTP = 0.501)
    for (float& s : refSrc->samples) s *= (1.0f / 0.35f);
    snap.referenceAuditionActive = true;
    renderer.renderBlock(snap, 0, outEarly.data(), 2048, stats, metro, false);
    REQUIRE(stats.masterPeakL > 0.65f); // Master -6 dBTP limiter (0.501) was bypassed
}

TEST_CASE("SongAnalyzer detects 60Hz hum, clipping, inverted phase, and 120 BPM tempo", "[analysis]") {
    // Part A: Diagnostics test (60Hz hum + clipping + negative stereo phase)
    AudioBuffer diagBuf;
    diagBuf.sampleRate = 48000;
    diagBuf.channels = 2;
    diagBuf.frameCount = 48000 * 2;
    diagBuf.samples.resize(diagBuf.frameCount * 2, 0.0f);

    for (size_t i = 0; i < diagBuf.frameCount; ++i) {
        const float t = static_cast<float>(i) / 48000.0f;
        const float hum = 0.65f * std::sin(2.0f * kPi * 60.0f * t);
        const float high = 0.45f * std::sin(2.0f * kPi * 7000.0f * t);
        const float l = std::clamp(hum + high, -1.0f, 1.0f);
        const float r = -l; // Exact phase inversion
        diagBuf.samples[i * 2 + 0] = (i >= 100 && i < 120) ? 1.0f : l;
        diagBuf.samples[i * 2 + 1] = r;
    }

    const SongAnalysisResult diag = SongAnalyzer::analyze(diagBuf);
    REQUIRE(diag.clippingSamples >= 20);
    REQUIRE(diag.hum5060RatioDb > 6.0f);
    REQUIRE(diag.stereoCorrelation < -0.8f);
    REQUIRE(diag.warnings.size() >= 3);

    // Part B: 120 BPM pulse train (2 beats/sec = every 24000 samples @ 48 kHz)
    AudioBuffer beatBuf;
    beatBuf.sampleRate = 48000;
    beatBuf.channels = 2;
    beatBuf.frameCount = 48000 * 4;
    beatBuf.samples.assign(beatBuf.frameCount * 2, 0.0f);
    for (int b = 0; b < 8; ++b) {
        const size_t start = static_cast<size_t>(b) * 24000;
        for (size_t k = 0; k < 2400 && start + k < beatBuf.frameCount; ++k) {
            const float env = std::exp(-static_cast<float>(k) / 400.0f);
            const float s = 0.7f * env * std::sin(2.0f * kPi * 120.0f * static_cast<float>(k) / 48000.0f);
            beatBuf.samples[(start + k) * 2 + 0] = s;
            beatBuf.samples[(start + k) * 2 + 1] = s;
        }
    }
    const SongAnalysisResult beatRes = SongAnalyzer::analyze(beatBuf);
    REQUIRE_THAT(beatRes.estimatedBpm, WithinAbs(120.0, 3.0));
}
