#pragma once

#include "vb/io/AudioBuffer.h"
#include <cstdint>

namespace vb {

struct VocalEnhanceConfig {
    float strength = 0.72f;         // Overall polish/EQ/compression/exciter depth [0..1]
    float cleanStrength = 0.55f;    // Adaptive MMSE spectral denoise amount [0..1]
    float targetActiveRmsDb = -18.0f; // Target active vocal loudness (studio tracking standard)
    float ceilingDb = -1.5f;        // True-peak safe soft-limiter ceiling
    bool autoLevel = true;          // Normalize quiet mics up to target active RMS
    bool restoreAir = true;         // Synthesize subtle harmonic brilliance (rescues 16 kHz headset mics!)
    bool compress = true;           // Apply smooth parallel vocal compression + de-essing
    bool deMud = true;              // Adaptive low-mid boominess attenuation (80-320 Hz)
};

struct VocalEnhanceResult {
    bool ok = false;
    AudioBuffer enhancedBuffer;
    float inputPeakDb = -120.0f;
    float outputPeakDb = -120.0f;
    float inputRmsDb = -120.0f;
    float outputRmsDb = -120.0f;
    float inputActiveRmsDb = -120.0f;
    float outputActiveRmsDb = -120.0f;
    float detectedBandwidthHz = 0.0f;
    float outputBandwidthHz = 0.0f;
    float inputMudRatio = 0.0f;
    float outputMudRatio = 0.0f;
    float inputAirRatio = 0.0f;
    float outputAirRatio = 0.0f;
    float appliedGainDb = 0.0f;
    float appliedMudCutDb = 0.0f;
    float appliedPresenceBoostDb = 0.0f;
    float snrImprovementDb = 0.0f;
    float suggestedGateThresholdDb = -52.0f;
    float suggestedCompThresholdDb = -20.0f;
    float suggestedDeEsserThresholdDb = -22.0f;
};

/**
 * Intelligent offline adaptive vocal enhancer.
 * Measures real clip loudness, noise floor, low-mid mud ratio, and mic bandwidth rolloff,
 * then applies automatic noise cleanup, auto-leveling, adaptive de-mud & presence EQ,
 * voice-correlated harmonic air excitation (rescuing narrowband wireless headset mics),
 * smooth vocal de-essing + parallel compression, and transparent soft-limiting.
 * Strictly non-destructive (always writes a new derived AudioBuffer).
 */
class VocalEnhancer {
public:
    static VocalEnhanceResult enhance(const AudioBuffer& input, const VocalEnhanceConfig& cfg = {});
};

} // namespace vb
