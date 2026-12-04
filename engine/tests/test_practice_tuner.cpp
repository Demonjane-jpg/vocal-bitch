#include <catch2/catch_test_macros.hpp>

#include "vb/pitch/PitchDetector.h"
#include "vb/pitch/PracticeTuner.h"

#include <cmath>

using namespace vb;

TEST_CASE("PracticeTuner generates clean five-tone warm-up tracked by PitchDetector", "[practice]") {
    WarmupConfig cfg;
    cfg.rootMidi = 60; // C4
    cfg.pattern = "five_tone";
    cfg.tempoBpm = 110.0;
    cfg.sampleRate = 48000;

    const AudioBuffer buf = PracticeTuner::generateWarmupScale(cfg);
    REQUIRE(buf.frameCount > 48000 * 3);
    REQUIRE(buf.channels == 2);

    for (float s : buf.samples) {
        REQUIRE(std::isfinite(s));
    }

    const PitchAnalysisResult analysis = PitchDetector::analyzePitch(buf);
    REQUIRE(analysis.notes.size() >= 5);

    int inRangeCount = 0;
    for (const auto& n : analysis.notes) {
        if (n.meanMidiNote >= 59.4f && n.meanMidiNote <= 67.6f) {
            ++inRangeCount;
        }
    }
    REQUIRE(inRangeCount >= 5);
}
