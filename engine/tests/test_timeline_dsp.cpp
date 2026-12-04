#include <catch2/catch_test_macros.hpp>
#include <catch2/matchers/catch_matchers_floating_point.hpp>

#include "vb/core/Types.h"
#include "vb/timeline/TimelineRenderer.h"

#include <cmath>
#include <memory>
#include <vector>

namespace {

std::shared_ptr<vb::AudioBuffer> makeSineBuffer(uint32_t sampleRate, size_t frames, float freqHz, float amp = 1.0f) {
    auto buf = std::make_shared<vb::AudioBuffer>();
    buf->sampleRate = sampleRate;
    buf->channels = 2;
    buf->frameCount = frames;
    buf->samples.resize(frames * 2);
    for (size_t i = 0; i < frames; ++i) {
        const float v = amp * std::sin(2.0f * vb::kPi * freqHz * static_cast<float>(i) / static_cast<float>(sampleRate));
        buf->samples[i * 2 + 0] = v;
        buf->samples[i * 2 + 1] = v;
    }
    return buf;
}

} // namespace

TEST_CASE("TimelineRenderer sample-exact gain, pan, mute, solo and fades", "[dsp]") {
    constexpr uint32_t kRate = 48000;
    constexpr size_t kFrames = 1024;
    auto sine = makeSineBuffer(kRate, 48000, 440.0f, 0.5f);

    vb::EngineSnapshot snap;
    snap.sampleRate = kRate;
    snap.masterVolumeDb = 0.0f;
    snap.sources["s1"] = sine;

    vb::TrackState t1;
    t1.id = 1;
    t1.name = "Lead";
    t1.volumeDb = -6.0205999f; // ~0.5x linear
    t1.pan = 0.0f; // center: cos(pi/4) == sin(pi/4) == 0.70710678
    t1.clips.push_back(vb::AudioClip{
        .id = 10,
        .sourceId = "s1",
        .sourceOffsetSamples = 0,
        .timelineStartSamples = 0,
        .durationSamples = 48000,
        .gainDb = 0.0f,
        .fadeInSamples = 0,
        .fadeOutSamples = 0,
        .fadeCurve = vb::ClipFadeCurve::Linear,
        .muted = false
    });
    snap.tracks.push_back(t1);

    vb::TimelineRenderer renderer;
    vb::RenderBlockStats stats{};
    vb::MetronomeState metro{};
    std::vector<float> out(kFrames * 2, 0.0f);

    renderer.renderBlock(snap, 0, out.data(), kFrames, stats, metro, false);

    float expectedPan = 0.0f;
    float expectedPanR = 0.0f;
    vb::equalPowerPan(0.0f, expectedPan, expectedPanR);
    const float expectedGain = vb::dbToLinear(t1.volumeDb) * expectedPan;

    for (size_t i = 0; i < kFrames; ++i) {
        const float ref = sine->samples[i * 2] * expectedGain;
        REQUIRE_THAT(out[i * 2 + 0], Catch::Matchers::WithinAbs(ref, 1e-4));
        REQUIRE_THAT(out[i * 2 + 1], Catch::Matchers::WithinAbs(ref, 1e-4));
    }

    SECTION("Mute silences track") {
        snap.tracks[0].mute = true;
        renderer.renderBlock(snap, 0, out.data(), kFrames, stats, metro, false);
        REQUIRE_THAT(stats.masterPeakL, Catch::Matchers::WithinAbs(0.0f, 1e-6));
        REQUIRE_THAT(stats.masterPeakR, Catch::Matchers::WithinAbs(0.0f, 1e-6));
    }

    SECTION("Solo isolates soloed track") {
        vb::TrackState t2 = t1;
        t2.id = 2;
        t2.solo = true;
        t2.pan = 1.0f; // hard right
        t2.volumeDb = 0.0f;
        snap.tracks.push_back(t2);

        renderer.renderBlock(snap, 0, out.data(), kFrames, stats, metro, false);
        REQUIRE_THAT(stats.masterPeakL, Catch::Matchers::WithinAbs(0.0f, 1e-5));
        REQUIRE(stats.masterPeakR > 0.45f);
    }

    SECTION("Linear fade-in ramps from 0 to full") {
        snap.tracks[0].volumeDb = 0.0f;
        snap.tracks[0].clips[0].fadeInSamples = 512;
        snap.tracks[0].clips[0].fadeCurve = vb::ClipFadeCurve::Linear;
        renderer.renderBlock(snap, 0, out.data(), kFrames, stats, metro, false);
        REQUIRE_THAT(out[0], Catch::Matchers::WithinAbs(0.0f, 1e-6));
        const float expectedAt256 = sine->samples[256 * 2] * 0.5f * expectedPan;
        REQUIRE_THAT(out[256 * 2], Catch::Matchers::WithinAbs(expectedAt256, 1e-4));
    }
}
