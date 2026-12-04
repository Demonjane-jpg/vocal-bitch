#pragma once

#include "vb/io/AudioBuffer.h"

#include <cstdint>
#include <string>
#include <vector>

namespace vb {

struct WarmupConfig {
    int rootMidi = 60;              // C4 default
    std::string pattern = "five_tone"; // five_tone, major_scale, octave_arpeggio, minor_scale
    double tempoBpm = 100.0;
    uint32_t sampleRate = 48000;
};

class PracticeTuner {
public:
    static std::vector<int> intervalsForPattern(const std::string& pattern);
    static AudioBuffer generateWarmupScale(const WarmupConfig& cfg);
};

} // namespace vb
