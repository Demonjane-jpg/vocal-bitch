#include <catch2/catch_test_macros.hpp>

#include "vb/core/Types.h"
#include "vb/pitch/PitchDetector.h"
#include "vb/pitch/VocalHarmonyEngine.h"
#include "vb/pitch/VocalPitchProcessor.h"
#include "vb/pitch/VocalTimeStretcher.h"

#include <cmath>
#include <random>
#include <vector>

namespace {

vb::AudioBuffer makeSineBuffer(uint32_t sr, size_t frames, float freqHz, float amp = 0.5f) {
    vb::AudioBuffer buf;
    buf.sampleRate = sr;
    buf.channels = 2;
    buf.frameCount = frames;
    buf.samples.resize(frames * 2);
    for (size_t i = 0; i < frames; ++i) {
        const float s = amp * std::sin(2.0f * vb::kPi * freqHz * static_cast<float>(i) / static_cast<float>(sr));
        buf.samples[i * 2 + 0] = s;
        buf.samples[i * 2 + 1] = s;
    }
    return buf;
}

float medianVoicedFreq(const vb::PitchAnalysisResult& res) {
    std::vector<float> freqs;
    for (const auto& f : res.frames) {
        if (f.voiced) freqs.push_back(f.freqHz);
    }
    if (freqs.empty()) return 0.0f;
    std::sort(freqs.begin(), freqs.end());
    return freqs[freqs.size() / 2];
}

} // namespace

TEST_CASE("PitchDetector YIN tracks 220Hz and 440Hz sines and rejects noise", "[pitch]") {
    constexpr uint32_t kRate = 48000;
    const auto a3 = makeSineBuffer(kRate, 24000, 220.0f);
    const auto r3 = vb::PitchDetector::analyzePitch(a3);
    REQUIRE(r3.notes.size() >= 1);
    REQUIRE(std::abs(medianVoicedFreq(r3) - 220.0f) < 1.5f);

    const auto a4 = makeSineBuffer(kRate, 24000, 440.0f);
    const auto r4 = vb::PitchDetector::analyzePitch(a4);
    REQUIRE(std::abs(medianVoicedFreq(r4) - 440.0f) < 1.5f);

    // White noise should mostly be marked unvoiced
    vb::AudioBuffer noiseBuf;
    noiseBuf.sampleRate = kRate;
    noiseBuf.channels = 2;
    noiseBuf.frameCount = 24000;
    noiseBuf.samples.resize(48000);
    std::mt19937 rng(7);
    std::normal_distribution<float> dist(0.0f, 0.25f);
    for (auto& s : noiseBuf.samples) s = dist(rng);

    const auto rn = vb::PitchDetector::analyzePitch(noiseBuf);
    size_t voicedCount = 0;
    for (const auto& f : rn.frames) {
        if (f.voiced) voicedCount++;
    }
    REQUIRE(voicedCount < rn.frames.size() / 4);
}

TEST_CASE("VocalPitchProcessor snaps sharp 452Hz vocal onto 440Hz A4", "[pitch]") {
    constexpr uint32_t kRate = 48000;
    const auto sharp = makeSineBuffer(kRate, 36000, 452.0f, 0.5f); // ~47 cents sharp of A4
    const auto analysis = vb::PitchDetector::analyzePitch(sharp);

    vb::PitchCorrectionConfig cfg;
    cfg.keyRoot = 9; // A
    cfg.scaleMask = vb::scale_masks::kNaturalMinor;
    cfg.strength = 1.0f;
    cfg.retuneSpeedMs = 2.0f;
    cfg.humanize = 0.0f;
    cfg.preserveFormants = true;

    const auto tuned = vb::VocalPitchProcessor::renderPitchCorrected(sharp, analysis, cfg);
    REQUIRE(tuned.frameCount == sharp.frameCount);

    const auto post = vb::PitchDetector::analyzePitch(tuned);
    const float postFreq = medianVoicedFreq(post);
    REQUIRE(std::abs(postFreq - 440.0f) < 3.5f);
}

TEST_CASE("VocalTimeStretcher stretches duration 1.25x while preserving 440Hz pitch", "[pitch]") {
    constexpr uint32_t kRate = 48000;
    const auto src = makeSineBuffer(kRate, 48000, 440.0f, 0.5f);
    const auto stretched = vb::VocalTimeStretcher::timeStretch(src, 1.25, true);
    REQUIRE(stretched.frameCount == 60000);

    const auto post = vb::PitchDetector::analyzePitch(stretched);
    const float postFreq = medianVoicedFreq(post);
    REQUIRE(std::abs(postFreq - 440.0f) < 4.5f);
}

TEST_CASE("VocalHarmonyEngine produces shifted harmony and decorrelated stereo double", "[pitch]") {
    constexpr uint32_t kRate = 48000;
    const auto lead = makeSineBuffer(kRate, 36000, 440.0f, 0.5f); // A4
    const auto analysis = vb::PitchDetector::analyzePitch(lead);

    // +4 semitones from A4 -> C#5 (~554.37 Hz)
    vb::HarmonyVoiceConfig hv;
    hv.intervalSemitones = 4;
    hv.scaleAware = false;
    hv.gainDb = 0.0f;
    hv.pan = 0.0f;
    hv.timingOffsetMs = 0.0f;
    hv.detuneCents = 0.0f;
    const auto harm = vb::VocalHarmonyEngine::generateHarmonyVoice(lead, analysis, hv);
    const auto harmPitch = vb::PitchDetector::analyzePitch(harm);
    const float harmFreq = medianVoicedFreq(harmPitch);
    REQUIRE(std::abs(harmFreq - 554.37f) < 6.0f);

    // Stereo doubler L and R channels must be decorrelated (difference energy > 0)
    const auto dbl = vb::VocalHarmonyEngine::generateStereoDoubler(lead, analysis, 0.9f, 0.8f);
    double diffSq = 0.0;
    for (size_t f = 4000; f < dbl.frameCount; ++f) {
        const double d = static_cast<double>(dbl.samples[f * 2 + 0]) - static_cast<double>(dbl.samples[f * 2 + 1]);
        diffSq += d * d;
    }
    REQUIRE(diffSq > 1.0);
}
