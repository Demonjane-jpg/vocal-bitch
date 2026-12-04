#pragma once

#include "vb/io/AudioBuffer.h"

#include <string>
#include <vector>

namespace vb {

struct SongAnalysisResult {
    double estimatedBpm = 120.0;
    int detectedKeyRoot = 0;
    bool detectedIsMinor = false;

    float integratedLufs = -70.0f;
    float maxShortTermLufs = -70.0f;
    float truePeakDb = -90.0f;
    float crestFactorDb = 0.0f;
    float stereoCorrelation = 1.0f;

    float bandSubDb = -90.0f;      // 20-120 Hz
    float bandLowMidDb = -90.0f;   // 120-500 Hz
    float bandHighMidDb = -90.0f;  // 500-5000 Hz
    float bandAirDb = -90.0f;      // 5000-16000 Hz

    float hum5060RatioDb = -60.0f;
    float sibilanceRatioDb = -60.0f;
    int clippingSamples = 0;

    std::string suggestedMasterPreset = "streaming_balanced";
    std::vector<std::string> warnings;
};

class SongAnalyzer {
public:
    static SongAnalysisResult analyze(const AudioBuffer& buf);
};

} // namespace vb
