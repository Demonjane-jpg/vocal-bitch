#include "vb/dsp/MasteringChain.h"

#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>

namespace vb {

namespace {

// Exact threshold corresponding to -70.0 LUFS: 10^((-70.0 + 0.691) / 10)
constexpr double kMinLufsPower = 1.1724653e-7;

inline float powerToLufs(double meanPower) noexcept {
    if (!std::isfinite(meanPower) || meanPower <= kMinLufsPower) return -70.0f;
    const float v = static_cast<float>(-0.691 + 10.0 * std::log10(meanPower));
    return std::max(-70.0f, v);
}

inline void configureBs1770Filters(uint32_t sampleRate, BiquadFilter& shelf, BiquadFilter& hp) noexcept {
    // Analytical ITU-R BS.1770-4 pre-filter (+4 dB @ 1682 Hz) and RLB high-pass (~38.14 Hz)
    shelf.prepare(sampleRate);
    hp.prepare(sampleRate);
    shelf.configure(BiquadType::HighShelf, 1681.97445, 3.99984, 0.707175);
    hp.configure(BiquadType::HighPass, 38.13547, 0.0, 0.500327);
}

/**
 * 4-point Catmull-Rom cubic 4x oversampled inter-sample peak estimator over interval [y1, y2].
 * Exact unity on DC (no +0.42 dB overshoot bias) and detects fs/4 inter-sample peaks accurately.
 */
inline float evalCatmullRom4xPeak(float y0, float y1, float y2, float y3) noexcept {
    const float a = -0.5f * y0 + 1.5f * y1 - 1.5f * y2 + 0.5f * y3;
    const float b = y0 - 2.5f * y1 + 2.0f * y2 - 0.5f * y3;
    const float c = -0.5f * y0 + 0.5f * y2;
    const float d = y1;

    float peak = std::max(std::abs(y1), std::abs(y2));
    constexpr float kPhases[3] = { 0.25f, 0.50f, 0.75f };
    for (float t : kPhases) {
        const float val = ((a * t + b) * t + c) * t + d;
        const float av = std::abs(val);
        if (av > peak) peak = av;
    }
    return sanitizeSample(peak);
}

inline float pushAndEval4xPeak(float hist[3], float sample) noexcept {
    const float s = sanitizeSample(sample);
    const float peak = evalCatmullRom4xPeak(hist[0], hist[1], hist[2], s);
    hist[0] = hist[1];
    hist[1] = hist[2];
    hist[2] = s;
    return std::max(peak, std::abs(s));
}

} // namespace

void KWeightedLoudnessMeter::prepare(uint32_t sampleRate) {
    sampleRate_ = clampSampleRate(sampleRate);
    configureBs1770Filters(sampleRate_, kShelf_, kHighPass_);
    samplesPerBucket_ = std::max<size_t>(1, static_cast<size_t>(std::llround(0.010 * sampleRate_)));
    reset();
}

void KWeightedLoudnessMeter::reset() noexcept {
    kShelf_.reset();
    kHighPass_.reset();
    bucketEnergy_.fill(0.0);
    bucketCount_.fill(0);
    bucketWriteIdx_ = 0;
    filledBuckets_ = 0;
    currentEnergy_ = 0.0;
    currentCount_ = 0;
}

void KWeightedLoudnessMeter::processBlock(
    const float* interleavedStereo,
    size_t frameCount,
    float& momentaryLufsOut,
    float& shortTermLufsOut
) noexcept {
    if (!interleavedStereo || frameCount == 0 || samplesPerBucket_ == 0) {
        momentaryLufsOut = -70.0f;
        shortTermLufsOut = -70.0f;
        return;
    }

    for (size_t i = 0; i < frameCount; ++i) {
        float l = sanitizeSample(interleavedStereo[i * 2 + 0]);
        float r = sanitizeSample(interleavedStereo[i * 2 + 1]);
        kShelf_.processStereo(l, r);
        kHighPass_.processStereo(l, r);

        const double dl = std::clamp(static_cast<double>(l), -1e6, 1e6);
        const double dr = std::clamp(static_cast<double>(r), -1e6, 1e6);
        currentEnergy_ += dl * dl + dr * dr;
        ++currentCount_;

        if (currentCount_ >= samplesPerBucket_) {
            bucketEnergy_[bucketWriteIdx_] = currentEnergy_;
            bucketCount_[bucketWriteIdx_] = currentCount_;
            bucketWriteIdx_ = (bucketWriteIdx_ + 1) % kShortTermBuckets;
            if (filledBuckets_ < kShortTermBuckets) {
                ++filledBuckets_;
            }
            currentEnergy_ = 0.0;
            currentCount_ = 0;
        }
    }

    // Direct summation across <= 300 / 40 buckets: zero floating-point cancellation drift or Inf-Inf=NaN.
    double stEnergy = currentEnergy_;
    size_t stSamples = currentCount_;
    double momEnergy = currentEnergy_;
    size_t momSamples = currentCount_;

    const size_t nBuckets = filledBuckets_;
    for (size_t k = 0; k < nBuckets; ++k) {
        const size_t idx = (bucketWriteIdx_ + kShortTermBuckets - 1 - k) % kShortTermBuckets;
        const double e = bucketEnergy_[idx];
        const size_t c = bucketCount_[idx];
        stEnergy += e;
        stSamples += c;
        if (k < kMomentaryBuckets) {
            momEnergy += e;
            momSamples += c;
        }
    }

    const double momMean = (momSamples > 0) ? (momEnergy / static_cast<double>(momSamples)) : 0.0;
    const double stMean = (stSamples > 0) ? (stEnergy / static_cast<double>(stSamples)) : 0.0;
    momentaryLufsOut = powerToLufs(momMean);
    shortTermLufsOut = powerToLufs(stMean);
}

void MasteringChain::prepare(uint32_t sampleRate) {
    sampleRate_ = clampSampleRate(sampleRate);
    masterEq_.prepare(sampleRate_);

    lpLow1_.prepare(sampleRate_);
    lpLow2_.prepare(sampleRate_);
    hpLow1_.prepare(sampleRate_);
    hpLow2_.prepare(sampleRate_);
    apLowHigh_.prepare(sampleRate_);
    lpHigh1_.prepare(sampleRate_);
    lpHigh2_.prepare(sampleRate_);
    hpHigh1_.prepare(sampleRate_);
    hpHigh2_.prepare(sampleRate_);

    lpLow1_.configure(BiquadType::LowPass, 220.0, 0.0, kInvSqrt2D);
    lpLow2_.configure(BiquadType::LowPass, 220.0, 0.0, kInvSqrt2D);
    hpLow1_.configure(BiquadType::HighPass, 220.0, 0.0, kInvSqrt2D);
    hpLow2_.configure(BiquadType::HighPass, 220.0, 0.0, kInvSqrt2D);
    apLowHigh_.configure(BiquadType::AllPass, 3200.0, 0.0, kInvSqrt2D);

    lpHigh1_.configure(BiquadType::LowPass, 3200.0, 0.0, kInvSqrt2D);
    lpHigh2_.configure(BiquadType::LowPass, 3200.0, 0.0, kInvSqrt2D);
    hpHigh1_.configure(BiquadType::HighPass, 3200.0, 0.0, kInvSqrt2D);
    hpHigh2_.configure(BiquadType::HighPass, 3200.0, 0.0, kInvSqrt2D);

    compLow_.prepare(sampleRate_);
    compMid_.prepare(sampleRate_);
    compHigh_.prepare(sampleRate_);

    bandLowBuf_.assign(kMaxScratchFrames * 2, 0.0f);
    bandMidBuf_.assign(kMaxScratchFrames * 2, 0.0f);
    bandHighBuf_.assign(kMaxScratchFrames * 2, 0.0f);

    bassHp1_.prepare(sampleRate_);
    bassHp2_.prepare(sampleRate_);
    configuredBassHz_ = clampFinite(params_.imager.monoBassHz, 40.0f, 350.0f, 120.0f);
    bassHp1_.configure(BiquadType::HighPass, configuredBassHz_, 0.0, kInvSqrt2D);
    bassHp2_.configure(BiquadType::HighPass, configuredBassHz_, 0.0, kInvSqrt2D);

    limRingLen_ = std::max<size_t>(16, static_cast<size_t>(std::llround(0.002 * static_cast<double>(sampleRate_))));
    limDelayL_.assign(limRingLen_, 0.0f);
    limDelayR_.assign(limRingLen_, 0.0f);
    limGainRing_.assign(limRingLen_, 1.0f);

    lufsMeter_.prepare(sampleRate_);
    reset();
    setParams(params_);
}

void MasteringChain::resetLimiterState() noexcept {
    std::fill(limDelayL_.begin(), limDelayL_.end(), 0.0f);
    std::fill(limDelayR_.begin(), limDelayR_.end(), 0.0f);
    std::fill(limGainRing_.begin(), limGainRing_.end(), 1.0f);
    limDelayIdx_ = 0;
    limEnvGain_ = 1.0f;
    for (int k = 0; k < 3; ++k) {
        limHistL_[k] = 0.0f;
        limHistR_[k] = 0.0f;
    }
}

void MasteringChain::reset() noexcept {
    masterEq_.reset();
    lpLow1_.reset();
    lpLow2_.reset();
    hpLow1_.reset();
    hpLow2_.reset();
    apLowHigh_.reset();
    lpHigh1_.reset();
    lpHigh2_.reset();
    hpHigh1_.reset();
    hpHigh2_.reset();
    compLow_.reset();
    compMid_.reset();
    compHigh_.reset();
    bassHp1_.reset();
    bassHp2_.reset();
    prevMonoBassActive_ = false;
    resetLimiterState();
    for (int k = 0; k < 3; ++k) {
        tpHistL_[k] = 0.0f;
        tpHistR_[k] = 0.0f;
    }
    lufsMeter_.reset();
}

void MasteringChain::setParams(const MasteringParams& params) noexcept {
    const bool unBypassed = params_.bypassAll && !params.bypassAll;
    const bool mbReEnabled = !params_.multiband.enabled && params.multiband.enabled;
    const bool limReEnabled = !params_.limiter.enabled && params.limiter.enabled;
    params_ = params;

    if (unBypassed) {
        reset();
    } else {
        if (mbReEnabled) {
            lpLow1_.reset();
            lpLow2_.reset();
            hpLow1_.reset();
            hpLow2_.reset();
            apLowHigh_.reset();
            lpHigh1_.reset();
            lpHigh2_.reset();
            hpHigh1_.reset();
            hpHigh2_.reset();
            compLow_.reset();
            compMid_.reset();
            compHigh_.reset();
        }
        if (limReEnabled) {
            resetLimiterState();
        }
    }

    masterEq_.setParams(params_.eq);

    auto makeComp = [](const MultibandBandParams& b, float att, float rel) {
        CompressorParams cp;
        cp.enabled = true;
        cp.thresholdDb = clampFinite(b.thresholdDb, -60.0f, 12.0f, -18.0f);
        cp.ratio = clampFinite(b.ratio, 1.0f, 20.0f, 2.5f);
        cp.attackMs = att;
        cp.releaseMs = rel;
        cp.kneeDb = 4.0f;
        cp.makeupGainDb = clampFinite(b.makeupGainDb, -24.0f, 24.0f, 0.0f);
        cp.wetDryMix = 1.0f;
        return cp;
    };
    compLow_.setParams(makeComp(params_.multiband.low, 16.0f, 140.0f));
    compMid_.setParams(makeComp(params_.multiband.mid, 8.0f, 100.0f));
    compHigh_.setParams(makeComp(params_.multiband.high, 3.0f, 75.0f));

    // Compare against last actually configured frequency so fine (< 1 Hz) slider drags always track accurately.
    const float targetBassHz = clampFinite(params_.imager.monoBassHz, 40.0f, 350.0f, 120.0f);
    if (std::abs(targetBassHz - configuredBassHz_) > 0.25f) {
        configuredBassHz_ = targetBassHz;
        bassHp1_.configure(BiquadType::HighPass, configuredBassHz_, 0.0, kInvSqrt2D);
        bassHp2_.configure(BiquadType::HighPass, configuredBassHz_, 0.0, kInvSqrt2D);
    }
}

void MasteringChain::processBlock(
    float* interleavedStereo,
    size_t frameCount,
    float& limiterGrDbOut,
    float& truePeakDbOut,
    float& momentaryLufsOut,
    float& shortTermLufsOut
) noexcept {
    limiterGrDbOut = 0.0f;
    if (!interleavedStereo || frameCount == 0) {
        truePeakDbOut = -90.0f;
        momentaryLufsOut = -70.0f;
        shortTermLufsOut = -70.0f;
        return;
    }

    float overallMaxGrDb = 0.0f;
    float overallMaxTp = 0.0f;
    float lastMom = -70.0f;
    float lastSt = -70.0f;

    // Process arbitrarily large buffers in kMaxScratchFrames chunks so tail frames are never bypassed.
    for (size_t offset = 0; offset < frameCount; offset += kMaxScratchFrames) {
        float* chunk = interleavedStereo + offset * 2;
        const size_t n = std::min(kMaxScratchFrames, frameCount - offset);

        if (!params_.bypassAll) {
            // 1. Master EQ
            masterEq_.processBlock(chunk, n);

            // 2. True Phase-Aligned 3-Band LR4 Multiband Dynamics (24 dB/oct LP + HP, zero +4 dB subtraction bump)
            if (params_.multiband.enabled && bandLowBuf_.size() >= n * 2) {
                for (size_t i = 0; i < n; ++i) {
                    const float inL = sanitizeSample(chunk[i * 2 + 0]);
                    const float inR = sanitizeSample(chunk[i * 2 + 1]);

                    float lowL = inL, lowR = inR;
                    lpLow1_.processStereo(lowL, lowR);
                    lpLow2_.processStereo(lowL, lowR);
                    // Phase-align low band with the 3200 Hz LR4 split applied to rest
                    apLowHigh_.processStereo(lowL, lowR);
                    bandLowBuf_[i * 2 + 0] = lowL;
                    bandLowBuf_[i * 2 + 1] = lowR;

                    float restL = inL, restR = inR;
                    hpLow1_.processStereo(restL, restR);
                    hpLow2_.processStereo(restL, restR);

                    float midL = restL, midR = restR;
                    lpHigh1_.processStereo(midL, midR);
                    lpHigh2_.processStereo(midL, midR);
                    bandMidBuf_[i * 2 + 0] = midL;
                    bandMidBuf_[i * 2 + 1] = midR;

                    float highL = restL, highR = restR;
                    hpHigh1_.processStereo(highL, highR);
                    hpHigh2_.processStereo(highL, highR);
                    bandHighBuf_[i * 2 + 0] = highL;
                    bandHighBuf_[i * 2 + 1] = highR;
                }

                compLow_.processBlock(bandLowBuf_.data(), n);
                compMid_.processBlock(bandMidBuf_.data(), n);
                compHigh_.processBlock(bandHighBuf_.data(), n);

                for (size_t i = 0; i < n; ++i) {
                    chunk[i * 2 + 0] = sanitizeSample(
                        bandLowBuf_[i * 2 + 0] + bandMidBuf_[i * 2 + 0] + bandHighBuf_[i * 2 + 0]);
                    chunk[i * 2 + 1] = sanitizeSample(
                        bandLowBuf_[i * 2 + 1] + bandMidBuf_[i * 2 + 1] + bandHighBuf_[i * 2 + 1]);
                }
            }

            // 3. Stereo Imager with True LR4 High-Pass Mono-Bass Crossover
            if (params_.imager.enabled) {
                const float width = clampFinite(params_.imager.width, 0.0f, 2.0f, 1.0f);
                const bool monoBass = std::isfinite(params_.imager.monoBassHz) && params_.imager.monoBassHz >= 40.0f && width > 0.0f;
                if (monoBass && !prevMonoBassActive_) {
                    bassHp1_.reset();
                    bassHp2_.reset();
                }
                prevMonoBassActive_ = monoBass;

                for (size_t i = 0; i < n; ++i) {
                    const float inL = sanitizeSample(chunk[i * 2 + 0]);
                    const float inR = sanitizeSample(chunk[i * 2 + 1]);

                    const float mid = 0.5f * (inL + inR);
                    const float side = 0.5f * (inL - inR);

                    float scaledSide = side * width;
                    if (monoBass) {
                        scaledSide = bassHp2_.processMono(bassHp1_.processMono(scaledSide));
                    }
                    chunk[i * 2 + 0] = sanitizeSample(mid + scaledSide);
                    chunk[i * 2 + 1] = sanitizeSample(mid - scaledSide);
                }
            } else {
                prevMonoBassActive_ = false;
            }

            // 4. Sliding-Window Lookahead True-Peak Limiter (2 ms lookahead)
            if (params_.limiter.enabled && limRingLen_ > 0 && limDelayL_.size() == limRingLen_) {
                const float driveLin = dbToLinear(clampFinite(params_.limiter.driveDb, 0.0f, 18.0f, 0.0f));
                const float ceilingLin = std::max(1e-4f, dbToLinear(clampFinite(params_.limiter.ceilingDb, -12.0f, -0.05f, -1.0f)));
                const float sr = static_cast<float>(sampleRate_);
                const float relSec = clampFinite(params_.limiter.releaseMs, 5.0f, 2000.0f, 60.0f) * 0.001f;
                const float relCoeff = std::exp(-1.0f / std::max(1.0f, relSec * sr));
                // Fast attack matched to lookahead window so gain settles smoothly before transient exits delay ring.
                const float attTauSamples = std::max(1.0f, static_cast<float>(limRingLen_) * 0.25f);
                const float attCoeff = std::exp(-1.0f / attTauSamples);

                for (size_t i = 0; i < n; ++i) {
                    const float dryL = sanitizeSample(chunk[i * 2 + 0] * driveLin);
                    const float dryR = sanitizeSample(chunk[i * 2 + 1] * driveLin);

                    const float interPeak = std::max(
                        pushAndEval4xPeak(limHistL_, dryL),
                        pushAndEval4xPeak(limHistR_, dryR)
                    );
                    const float instTarget = (interPeak > ceilingLin) ? (ceilingLin / interPeak) : 1.0f;

                    // Write new audio + target gain into lookahead ring; read delayed audio from oldest slot.
                    const float delayedL = limDelayL_[limDelayIdx_];
                    const float delayedR = limDelayR_[limDelayIdx_];
                    limDelayL_[limDelayIdx_] = dryL;
                    limDelayR_[limDelayIdx_] = dryR;
                    limGainRing_[limDelayIdx_] = instTarget;
                    limDelayIdx_ = (limDelayIdx_ + 1) % limRingLen_;

                    // Minimum target gain across the lookahead window guarantees transients aren't released early.
                    float windowMinGain = 1.0f;
                    for (size_t k = 0; k < limRingLen_; ++k) {
                        if (limGainRing_[k] < windowMinGain) {
                            windowMinGain = limGainRing_[k];
                        }
                    }

                    if (windowMinGain < limEnvGain_) {
                        limEnvGain_ = attCoeff * limEnvGain_ + (1.0f - attCoeff) * windowMinGain;
                    } else {
                        limEnvGain_ = relCoeff * limEnvGain_ + (1.0f - relCoeff) * windowMinGain;
                    }
                    limEnvGain_ = clampFinite(limEnvGain_, 1e-4f, 1.0f, 1.0f);

                    float outL = delayedL * limEnvGain_;
                    float outR = delayedR * limEnvGain_;

                    // Strict ceiling safety clamp (includes inter-sample margin & reflected in GR meter!)
                    float safety = 1.0f;
                    const float blkPeak = std::max(std::abs(outL), std::abs(outR));
                    if (blkPeak > ceilingLin) {
                        safety = ceilingLin / blkPeak;
                        outL *= safety;
                        outR *= safety;
                    }

                    const float usedGain = std::clamp(limEnvGain_ * safety, 1e-4f, 1.0f);
                    const float grDb = (usedGain < 0.9999f) ? -20.0f * std::log10(usedGain) : 0.0f;
                    if (grDb > overallMaxGrDb) overallMaxGrDb = grDb;

                    chunk[i * 2 + 0] = sanitizeSample(outL);
                    chunk[i * 2 + 1] = sanitizeSample(outR);
                }
            }
        }

        // 5. True-Peak (4x Catmull-Rom dBTP) & K-weighted LUFS across every chunk
        for (size_t i = 0; i < n; ++i) {
            const float l = sanitizeSample(chunk[i * 2 + 0]);
            const float r = sanitizeSample(chunk[i * 2 + 1]);
            const float tpL = pushAndEval4xPeak(tpHistL_, l);
            const float tpR = pushAndEval4xPeak(tpHistR_, r);
            overallMaxTp = std::max({ overallMaxTp, tpL, tpR });
        }

        lufsMeter_.processBlock(chunk, n, lastMom, lastSt);
    }

    limiterGrDbOut = sanitizeSample(overallMaxGrDb);
    truePeakDbOut = (overallMaxTp > 1e-9f) ? 20.0f * std::log10(overallMaxTp) : -90.0f;
    momentaryLufsOut = lastMom;
    shortTermLufsOut = lastSt;
}

void MasteringChain::analyzeBufferLoudness(
    const AudioBuffer& buf,
    float& integratedLufsOut,
    float& maxShortTermLufsOut,
    float& truePeakDbOut,
    float& crestFactorDbOut
) {
    integratedLufsOut = -70.0f;
    maxShortTermLufsOut = -70.0f;
    truePeakDbOut = -90.0f;
    crestFactorDbOut = 0.0f;

    if (!buf.isValid()) return;

    const size_t nFrames = buf.validFrameCount();
    if (nFrames == 0) return;

    const uint32_t sr = clampSampleRate(buf.sampleRate);
    BiquadFilter shelf, hp;
    configureBs1770Filters(sr, shelf, hp);

    const size_t block400Frames = std::max<size_t>(1, static_cast<size_t>(0.400 * sr));
    const size_t hop100Frames = std::max<size_t>(1, static_cast<size_t>(0.100 * sr));

    // Prefix sums yield exact O(N) gating & short-term peak instead of O(N*W).
    std::vector<double> prefixPower(nFrames + 1, 0.0);
    double totalSq = 0.0;
    float maxTp = 0.0f;
    float histL[3]{0.0f, 0.0f, 0.0f};
    float histR[3]{0.0f, 0.0f, 0.0f};
    const bool isMono = (buf.channels == 1);

    for (size_t i = 0; i < nFrames; ++i) {
        const float rawL = sanitizeSample(buf.samples[i * buf.channels + 0]);
        const float rawR = isMono ? rawL : sanitizeSample(buf.samples[i * buf.channels + 1]);
        maxTp = std::max({ maxTp, pushAndEval4xPeak(histL, rawL), isMono ? 0.0f : pushAndEval4xPeak(histR, rawR) });

        const double dL = std::clamp(static_cast<double>(rawL), -1e6, 1e6);
        const double dR = std::clamp(static_cast<double>(rawR), -1e6, 1e6);
        totalSq += 0.5 * (dL * dL + dR * dR);

        float kl = rawL, kr = rawR;
        shelf.processStereo(kl, kr);
        hp.processStereo(kl, kr);
        const double pL = static_cast<double>(kl) * kl;
        const double pR = static_cast<double>(kr) * kr;
        // Single-channel mono weight G=1.0 aligns with ITU-R BS.1770-4 & equal-power center pan.
        prefixPower[i + 1] = prefixPower[i] + (isMono ? pL : (pL + pR));
    }

    truePeakDbOut = (maxTp > 1e-9f) ? 20.0f * std::log10(maxTp) : -90.0f;
    const double rmsAll = std::sqrt(totalSq / static_cast<double>(nFrames));
    const float rmsDb = (rmsAll > 1e-9) ? static_cast<float>(20.0 * std::log10(rmsAll)) : -90.0f;
    crestFactorDbOut = std::max(0.0f, truePeakDbOut - rmsDb);

    // 400 ms gating blocks (75% overlap / 100 ms hop per ITU-R BS.1770-4)
    if (nFrames < block400Frames) {
        const double mean = prefixPower[nFrames] / static_cast<double>(nFrames);
        integratedLufsOut = powerToLufs(mean);
        maxShortTermLufsOut = integratedLufsOut;
        return;
    }

    std::vector<double> gatedPowers;
    gatedPowers.reserve((nFrames / hop100Frames) + 2);
    for (size_t start = 0; start + block400Frames <= nFrames; start += hop100Frames) {
        const double sum = prefixPower[start + block400Frames] - prefixPower[start];
        const double z = sum / static_cast<double>(block400Frames);
        if (z > kMinLufsPower) {
            const double l = -0.691 + 10.0 * std::log10(z);
            if (l > -70.0) {
                gatedPowers.push_back(z);
            }
        }
    }

    // 3.0s Short-Term peak (O(N) via prefix sums)
    const size_t block3sFrames = std::max<size_t>(1, static_cast<size_t>(3.0 * sr));
    if (nFrames >= block3sFrames) {
        for (size_t start = 0; start + block3sFrames <= nFrames; start += hop100Frames) {
            const double sum = prefixPower[start + block3sFrames] - prefixPower[start];
            const double z = sum / static_cast<double>(block3sFrames);
            maxShortTermLufsOut = std::max(maxShortTermLufsOut, powerToLufs(z));
        }
    } else if (!gatedPowers.empty()) {
        double sumZ = 0.0;
        for (double z : gatedPowers) sumZ += z;
        maxShortTermLufsOut = powerToLufs(sumZ / static_cast<double>(gatedPowers.size()));
    }

    if (gatedPowers.empty()) {
        return;
    }

    // Relative gate at -10 LU below ungated power (strict > per ITU-R BS.1770-4)
    double ungatedSum = 0.0;
    for (double z : gatedPowers) ungatedSum += z;
    const double gammaA = (-0.691 + 10.0 * std::log10(ungatedSum / static_cast<double>(gatedPowers.size()))) - 10.0;

    double relSum = 0.0;
    size_t relCount = 0;
    for (double z : gatedPowers) {
        const double l = -0.691 + 10.0 * std::log10(z);
        if (l > gammaA) {
            relSum += z;
            ++relCount;
        }
    }
    if (relCount > 0) {
        integratedLufsOut = powerToLufs(relSum / static_cast<double>(relCount));
    }
}

} // namespace vb
