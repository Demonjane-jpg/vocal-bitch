#pragma once

#include "vb/dsp/BiquadFilter.h"
#include "vb/dsp/Compressor.h"
#include "vb/dsp/ParametricEQ.h"
#include "vb/io/AudioBuffer.h"

#include <cstddef>
#include <cstdint>
#include <vector>

namespace vb {

struct MultibandBandParams {
    float thresholdDb = -18.0f;
    float ratio = 2.5f;
    float makeupGainDb = 0.0f;
};

struct MultibandCompParams {
    bool enabled = false;
    MultibandBandParams low{-18.0f, 2.4f, 0.5f};   // < 220 Hz
    MultibandBandParams mid{-18.0f, 2.5f, 0.5f};   // 220 Hz - 3.2 kHz
    MultibandBandParams high{-20.0f, 2.8f, 0.5f};  // > 3.2 kHz
};

struct StereoImagerParams {
    bool enabled = false;
    float width = 1.0f;       // 0.0 (mono) .. 1.0 (unity) .. 2.0 (wide)
    float monoBassHz = 120.0f;
};

struct LimiterParams {
    bool enabled = false;
    float ceilingDb = -1.0f;
    float driveDb = 0.0f;
    float releaseMs = 60.0f;
};

struct MasteringParams {
    bool bypassAll = false;
    ParametricEqParams eq{};
    MultibandCompParams multiband{};
    StereoImagerParams imager{};
    LimiterParams limiter{};
};

/**
 * Allocation-free ITU-R BS.1770-4 K-weighted loudness meter providing real-time
 * Momentary (400 ms) and Short-Term (3000 ms) LUFS readings.
 */
class KWeightedLoudnessMeter {
public:
    void prepare(uint32_t sampleRate) noexcept;
    void reset() noexcept;
    void processBlock(
        const float* interleavedStereo,
        size_t frameCount,
        float& momentaryLufsOut,
        float& shortTermLufsOut
    ) noexcept;

private:
    uint32_t sampleRate_ = 48000;
    BiquadFilter kShelf_;
    BiquadFilter kHighPass_;

    std::vector<float> powerRing_;
    size_t ringSize_ = 0;      // 3.0 seconds
    size_t momentaryLen_ = 0;  // 0.4 seconds
    size_t writeIdx_ = 0;
    size_t filledCount_ = 0;
    double shortTermSum_ = 0.0;
    double momentarySum_ = 0.0;
};

/**
 * Full mastering chain (EQ -> 3-Band Multiband Comp -> M/S Stereo Imager w/ Mono Bass ->
 * Lookahead True-Peak Limiter -> ITU-R BS.1770-4 K-weighted LUFS meter).
 * Zero heap allocations inside processBlock().
 */
class MasteringChain {
public:
    static constexpr size_t kMaxScratchFrames = 8192;

    void prepare(uint32_t sampleRate) noexcept;
    void reset() noexcept;
    void setParams(const MasteringParams& params) noexcept;

    void processBlock(
        float* interleavedStereo,
        size_t frameCount,
        float& limiterGrDbOut,
        float& truePeakDbOut,
        float& momentaryLufsOut,
        float& shortTermLufsOut
    ) noexcept;

    /**
     * Offline helper to measure Integrated LUFS (gated -70 / -10 LU), max Short-Term LUFS,
     * 4x oversampled True Peak (dBTP), and Crest Factor (dB) over an AudioBuffer.
     */
    static void analyzeBufferLoudness(
        const AudioBuffer& buf,
        float& integratedLufsOut,
        float& maxShortTermLufsOut,
        float& truePeakDbOut,
        float& crestFactorDbOut
    );

private:
    uint32_t sampleRate_ = 48000;
    MasteringParams params_{};

    ParametricEQ masterEq_;

    // 3-band Linkwitz-Riley 4th-order crossover (2x cascaded Butterworth per split)
    BiquadFilter lpLow1_, lpLow2_, hpLow1_, hpLow2_;
    BiquadFilter lpHigh1_, lpHigh2_, hpHigh1_, hpHigh2_;
    Compressor compLow_, compMid_, compHigh_;
    std::vector<float> bandLowBuf_;
    std::vector<float> bandMidBuf_;
    std::vector<float> bandHighBuf_;

    // Stereo Imager mono-bass split
    BiquadFilter bassLp1_, bassLp2_;

    // Lookahead True-Peak Limiter (2 ms lookahead ring)
    std::vector<float> limDelayL_;
    std::vector<float> limDelayR_;
    std::vector<float> limGainRing_;
    size_t limRingLen_ = 0;
    size_t limDelayIdx_ = 0;
    float limEnvGain_ = 1.0f;
    float prevLimL_ = 0.0f;
    float prevLimR_ = 0.0f;
    float prevTpL_ = 0.0f;
    float prevTpR_ = 0.0f;

    KWeightedLoudnessMeter lufsMeter_;
};

} // namespace vb
