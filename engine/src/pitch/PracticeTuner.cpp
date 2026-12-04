#include "vb/pitch/PracticeTuner.h"

#include "vb/core/Types.h"
#include "vb/pitch/PitchDetector.h"

#include <algorithm>
#include <cmath>
#include <vector>

namespace vb {

std::vector<int> PracticeTuner::intervalsForPattern(const std::string& pattern) {
    if (pattern == "major_scale") {
        return { 0, 2, 4, 5, 7, 9, 11, 12 };
    }
    if (pattern == "octave_arpeggio") {
        return { 0, 4, 7, 12, 7, 4, 0 };
    }
    if (pattern == "minor_scale") {
        return { 0, 2, 3, 5, 7, 8, 10, 12 };
    }
    // Default "five_tone" vocal warm-up: 1-2-3-4-5-4-3-2-1
    return { 0, 2, 4, 5, 7, 5, 4, 2, 0 };
}

AudioBuffer PracticeTuner::generateWarmupScale(const WarmupConfig& cfg) {
    const uint32_t sr = cfg.sampleRate > 0 ? cfg.sampleRate : 48000;
    const double bpm = std::clamp(cfg.tempoBpm, 40.0, 220.0);
    const std::vector<int> intervals = intervalsForPattern(cfg.pattern);

    const double secPerBeat = 60.0 / bpm;
    const size_t stepFrames = std::max<size_t>(sr / 4, static_cast<size_t>(secPerBeat * static_cast<double>(sr)));
    const size_t gapFrames = std::min<size_t>(stepFrames / 8, static_cast<size_t>(0.025 * static_cast<double>(sr)));
    const size_t activeFrames = stepFrames - gapFrames;
    const size_t rampFrames = std::min<size_t>(activeFrames / 4, static_cast<size_t>(0.015 * static_cast<double>(sr)));

    AudioBuffer out;
    out.sampleRate = sr;
    out.channels = 2;
    out.frameCount = intervals.size() * stepFrames;
    out.samples.assign(out.frameCount * 2, 0.0f);

    for (size_t idx = 0; idx < intervals.size(); ++idx) {
        const float midi = static_cast<float>(std::clamp(cfg.rootMidi + intervals[idx], 36, 96));
        const float freqHz = PitchDetector::midiToFreq(midi);
        const size_t base = idx * stepFrames;

        for (size_t i = 0; i < activeFrames; ++i) {
            float env = 1.0f;
            if (i < rampFrames) {
                env = 0.5f * (1.0f - std::cos(kPi * static_cast<float>(i) / static_cast<float>(rampFrames)));
            } else if (i > activeFrames - rampFrames) {
                const size_t rem = activeFrames - i;
                env = 0.5f * (1.0f - std::cos(kPi * static_cast<float>(rem) / static_cast<float>(rampFrames)));
            }

            const double t = static_cast<double>(i) / static_cast<double>(sr);
            // Warm electric-piano / vocal guide harmonic balance
            const float sig = env * (
                0.34f * std::sin(2.0f * kPi * freqHz * static_cast<float>(t)) +
                0.10f * std::sin(4.0f * kPi * freqHz * static_cast<float>(t)) +
                0.04f * std::sin(6.0f * kPi * freqHz * static_cast<float>(t))
            );
            const size_t frame = base + i;
            out.samples[frame * 2 + 0] = sig;
            out.samples[frame * 2 + 1] = sig;
        }
    }

    return out;
}

} // namespace vb
