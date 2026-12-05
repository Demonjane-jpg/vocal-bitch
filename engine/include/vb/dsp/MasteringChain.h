#pragma once

#include "vb/dsp/BiquadFilter.h"
#include "vb/dsp/Compressor.h"
#include "vb/dsp/ParametricEQ.h"
#include "vb/io/AudioBuffer.h"

#include <array>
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
 * Momentary (400 ms = 40 x 10 ms buckets) and Short-Term (3000 ms = 300 x 10 ms buckets) LUFS readings.
 * Uses direct bucket summation to guarantee zero cumulative floating-point drift.
 */
class KWeightedLoudnessMeter {
public:
    static constexpr size_t kShortTermBuckets = 300; // 3.0 s @ 10 ms/bucket
    static constexpr size_t kMomentaryBuckets = 40;  // 0.4 s @ 10 ms/bucket

    void prepare(uint32_t sampleRate);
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

    size_t samplesPerBucket_ = 480; // 10 ms
    std::array<double, kShortTermBuckets> bucketEnergy_{};
    std::array<size_t, kShortTermBuckets> bucketCount_{};
    size_t bucketWriteIdx_ = 0;
    size_t filledBuckets_ = 0;
    double currentEnergy_ = 0.0;
    size_t currentCount_ = 0;
};

/**
 * Full mastering chain (EQ -> 3-Band LR4 Multiband Comp -> M/S Stereo Imager w/ LR4 Mono Bass ->
 * Sliding-Window Lookahead True-Peak Limiter -> ITU-R BS.1770-4 K-weighted LUFS meter).
 * Zero heap allocations inside processBlock(). Handles arbitrary frameCount via internal chunking.
 */
class MasteringChain {
public:
    static constexpr size_t kMaxScratchFrames = 8192;

    void prepare(uint32_t sampleRate);
    void reset() noexcept;
    void setParams(const MasteringParams& params) noexcept;

    size_t latencySamples() const noexcept {
        return (!params_.bypassAll && params_.limiter.enabled) ? limRingLen_ : 0;
    }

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
     * 4x Catmull-Rom oversampled True Peak (dBTP), and Crest Factor (dB) over an AudioBuffer.
     */
    static void analyzeBufferLoudness(
        const AudioBuffer& buf,
        float& integratedLufsOut,
        float& maxShortTermLufsOut,
        float& truePeakDbOut,
        float& crestFactorDbOut
    );

private:
    void resetLimiterState() noexcept;

    uint32_t sampleRate_ = 48000;
    MasteringParams params_{};
    float configuredBassHz_ = 120.0f;
    bool prevMonoBassActive_ = false;

    ParametricEQ masterEq_;

    // 3-band Linkwitz-Riley 4th-order crossover (2x cascaded Butterworth per split + phase-aligning allpass on low)
    BiquadFilter lpLow1_, lpLow2_, hpLow1_, hpLow2_;
    BiquadFilter apLowHigh_; // 2nd-order Butterworth allpass at 3200 Hz to phase-align low band with mid+high
    BiquadFilter lpHigh1_, lpHigh2_, hpHigh1_, hpHigh2_;
    Compressor compLow_, compMid_, compHigh_;
    std::vector<float> bandLowBuf_;
    std::vector<float> bandMidBuf_;
    std::vector<float> bandHighBuf_;

    // Stereo Imager LR4 high-pass for side channel (mono bass below monoBassHz)
    BiquadFilter bassHp1_, bassHp2_;

    // Lookahead True-Peak Limiter (2 ms lookahead ring with sliding-window minimum target gain)
    std::vector<float> limDelayL_;
    std::vector<float> limDelayR_;
    std::vector<float> limGainRing_;
    size_t limRingLen_ = 0;
    size_t limDelayIdx_ = 0;
    float limEnvGain_ = 1.0f;
    // 4-sample history for Catmull-Rom 4x oversampled true-peak detection
    float limHistL_[3]{0.0f, 0.0f, 0.0f};
    float limHistR_[3]{0.0f, 0.0f, 0.0f};
    float tpHistL_[3]{0.0f, 0.0f, 0.0f};
    float tpHistR_[3]{0.0f, 0.0f, 0.0f};

    KWeightedLoudnessMeter lufsMeter_;
};

} // namespace vb
