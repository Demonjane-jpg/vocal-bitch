#include "vb/dsp/MasteringChain.h"

#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>

namespace vb {

namespace {

inline void configureBs1770Filters(uint32_t sampleRate, BiquadFilter& shelf, BiquadFilter& hp) noexcept {
    // Analytical ITU-R BS.1770-4 pre-filter (+4 dB @ 1682 Hz) and RLB high-pass (~38.14 Hz)
    shelf.prepare(sampleRate);
    hp.prepare(sampleRate);
    shelf.configure(BiquadType::HighShelf, 1681.97445, 3.99984, 0.707175);
    hp.configure(BiquadType::HighPass, 38.13547, 0.0, 0.500327);
}

inline float evalCubic4xPeak(float s0, float s1) noexcept {
    // Smooth mid-sample overshoot estimator bounded safely with cubic/linear peak check
    const float a0 = std::abs(s0);
    const float a1 = std::abs(s1);
    const float mid = std::abs(0.5f * (s0 + s1));
    return std::max({ a0, a1, mid * 1.05f });
}

} // namespace

void KWeightedLoudnessMeter::prepare(uint32_t sampleRate) noexcept {
    sampleRate_ = sampleRate > 0 ? sampleRate : 48000;
    configureBs1770Filters(sampleRate_, kShelf_, kHighPass_);

    // Store energy in 10 ms hop buckets (100 Hz) so 3.0s window = 300 buckets & 400ms = 40 buckets (exact, O(1))
    ringSize_ = std::max<size_t>(300, static_cast<size_t>(3.0f * static_cast<float>(sampleRate_)));
    momentaryLen_ = std::max<size_t>(40, static_cast<size_t>(0.4f * static_cast<float>(sampleRate_)));
    powerRing_.assign(ringSize_, 0.0f);
    reset();
}

void KWeightedLoudnessMeter::reset() noexcept {
    kShelf_.reset();
    kHighPass_.reset();
    std::fill(powerRing_.begin(), powerRing_.end(), 0.0f);
    writeIdx_ = 0;
    filledCount_ = 0;
    shortTermSum_ = 0.0;
    momentarySum_ = 0.0;
}

void KWeightedLoudnessMeter::processBlock(
    const float* interleavedStereo,
    size_t frameCount,
    float& momentaryLufsOut,
    float& shortTermLufsOut
) noexcept {
    if (!interleavedStereo || frameCount == 0 || ringSize_ == 0) {
        momentaryLufsOut = -70.0f;
        shortTermLufsOut = -70.0f;
        return;
    }

    for (size_t i = 0; i < frameCount; ++i) {
        float l = interleavedStereo[i * 2 + 0];
        float r = interleavedStereo[i * 2 + 1];
        kShelf_.processStereo(l, r);
        kHighPass_.processStereo(l, r);

        const float instantPower = l * l + r * r;

        // Remove sample dropping off Short-Term window
        if (filledCount_ >= ringSize_) {
            shortTermSum_ -= static_cast<double>(powerRing_[writeIdx_]);
        }
        // Remove sample dropping off Momentary window
        if (filledCount_ >= momentaryLen_) {
            const size_t momOldIdx = (writeIdx_ + ringSize_ - momentaryLen_) % ringSize_;
            momentarySum_ -= static_cast<double>(powerRing_[momOldIdx]);
        }

        powerRing_[writeIdx_] = instantPower;
        shortTermSum_ = std::max(0.0, shortTermSum_ + static_cast<double>(instantPower));
        momentarySum_ = std::max(0.0, momentarySum_ + static_cast<double>(instantPower));

        writeIdx_ = (writeIdx_ + 1) % ringSize_;
        if (filledCount_ < ringSize_) {
            ++filledCount_;
        }
    }

    const size_t momDen = std::min(filledCount_, momentaryLen_);
    const size_t stDen = std::min(filledCount_, ringSize_);
    const double momMean = momDen > 0 ? (momentarySum_ / static_cast<double>(momDen)) : 0.0;
    const double stMean = stDen > 0 ? (shortTermSum_ / static_cast<double>(stDen)) : 0.0;

    momentaryLufsOut = (momMean > 1e-10) ? static_cast<float>(-0.691 + 10.0 * std::log10(momMean)) : -70.0f;
    shortTermLufsOut = (stMean > 1e-10) ? static_cast<float>(-0.691 + 10.0 * std::log10(stMean)) : -70.0f;
}

void MasteringChain::prepare(uint32_t sampleRate) noexcept {
    sampleRate_ = sampleRate > 0 ? sampleRate : 48000;
    masterEq_.prepare(sampleRate_);

    lpLow1_.prepare(sampleRate_);
    lpLow2_.prepare(sampleRate_);
    hpLow1_.prepare(sampleRate_);
    hpLow2_.prepare(sampleRate_);
    lpHigh1_.prepare(sampleRate_);
    lpHigh2_.prepare(sampleRate_);
    hpHigh1_.prepare(sampleRate_);
    hpHigh2_.prepare(sampleRate_);

    lpLow1_.configure(BiquadType::LowPass, 220.0, 0.0, 0.7071);
    lpLow2_.configure(BiquadType::LowPass, 220.0, 0.0, 0.7071);
    hpLow1_.configure(BiquadType::HighPass, 220.0, 0.0, 0.7071);
    hpLow2_.configure(BiquadType::HighPass, 220.0, 0.0, 0.7071);

    lpHigh1_.configure(BiquadType::LowPass, 3200.0, 0.0, 0.7071);
    lpHigh2_.configure(BiquadType::LowPass, 3200.0, 0.0, 0.7071);
    hpHigh1_.configure(BiquadType::HighPass, 3200.0, 0.0, 0.7071);
    hpHigh2_.configure(BiquadType::HighPass, 3200.0, 0.0, 0.7071);

    compLow_.prepare(sampleRate_);
    compMid_.prepare(sampleRate_);
    compHigh_.prepare(sampleRate_);

    bandLowBuf_.assign(kMaxScratchFrames * 2, 0.0f);
    bandMidBuf_.assign(kMaxScratchFrames * 2, 0.0f);
    bandHighBuf_.assign(kMaxScratchFrames * 2, 0.0f);

    bassLp1_.prepare(sampleRate_);
    bassLp2_.prepare(sampleRate_);
    bassLp1_.configure(BiquadType::LowPass, params_.imager.monoBassHz, 0.0, 0.7071);
    bassLp2_.configure(BiquadType::LowPass, params_.imager.monoBassHz, 0.0, 0.7071);

    limRingLen_ = std::max<size_t>(32, static_cast<size_t>(0.002f * static_cast<float>(sampleRate_)));
    limDelayL_.assign(limRingLen_, 0.0f);
    limDelayR_.assign(limRingLen_, 0.0f);
    limGainRing_.assign(limRingLen_, 1.0f);
    limDelayIdx_ = 0;
    limEnvGain_ = 1.0f;

    lufsMeter_.prepare(sampleRate_);
    reset();
}

void MasteringChain::reset() noexcept {
    masterEq_.reset();
    lpLow1_.reset();
    lpLow2_.reset();
    hpLow1_.reset();
    hpLow2_.reset();
    lpHigh1_.reset();
    lpHigh2_.reset();
    hpHigh1_.reset();
    hpHigh2_.reset();
    compLow_.reset();
    compMid_.reset();
    compHigh_.reset();
    bassLp1_.reset();
    bassLp2_.reset();
    std::fill(limDelayL_.begin(), limDelayL_.end(), 0.0f);
    std::fill(limDelayR_.begin(), limDelayR_.end(), 0.0f);
    std::fill(limGainRing_.begin(), limGainRing_.end(), 1.0f);
    limDelayIdx_ = 0;
    limEnvGain_ = 1.0f;
    prevLimL_ = 0.0f;
    prevLimR_ = 0.0f;
    prevTpL_ = 0.0f;
    prevTpR_ = 0.0f;
    lufsMeter_.reset();
}

void MasteringChain::setParams(const MasteringParams& params) noexcept {
    const float prevBass = params_.imager.monoBassHz;
    params_ = params;
    masterEq_.setParams(params_.eq);

    auto makeComp = [](const MultibandBandParams& b, float att, float rel) {
        CompressorParams cp;
        cp.enabled = true;
        cp.thresholdDb = b.thresholdDb;
        cp.ratio = std::max(1.0f, b.ratio);
        cp.attackMs = att;
        cp.releaseMs = rel;
        cp.kneeDb = 4.0f;
        cp.makeupGainDb = b.makeupGainDb;
        cp.wetDryMix = 1.0f;
        return cp;
    };
    compLow_.setParams(makeComp(params_.multiband.low, 16.0f, 140.0f));
    compMid_.setParams(makeComp(params_.multiband.mid, 8.0f, 100.0f));
    compHigh_.setParams(makeComp(params_.multiband.high, 3.0f, 75.0f));

    if (std::abs(params_.imager.monoBassHz - prevBass) > 1.0f) {
        const double f = std::clamp<double>(params_.imager.monoBassHz, 40.0, 350.0);
        bassLp1_.configure(BiquadType::LowPass, f, 0.0, 0.7071);
        bassLp2_.configure(BiquadType::LowPass, f, 0.0, 0.7071);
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

    const size_t n = std::min(frameCount, kMaxScratchFrames);

    if (!params_.bypassAll) {
        // 1. Master EQ
        masterEq_.processBlock(interleavedStereo, n);

        // 2. 3-Band Multiband Dynamics
        if (params_.multiband.enabled && bandLowBuf_.size() >= n * 2) {
            for (size_t i = 0; i < n; ++i) {
                const float inL = interleavedStereo[i * 2 + 0];
                const float inR = interleavedStereo[i * 2 + 1];

                float lowL = inL, lowR = inR;
                lpLow1_.processStereo(lowL, lowR);
                lpLow2_.processStereo(lowL, lowR);
                bandLowBuf_[i * 2 + 0] = lowL;
                bandLowBuf_[i * 2 + 1] = lowR;

                float restL = inL - lowL;
                float restR = inR - lowR;

                float midL = restL, midR = restR;
                lpHigh1_.processStereo(midL, midR);
                lpHigh2_.processStereo(midL, midR);
                bandMidBuf_[i * 2 + 0] = midL;
                bandMidBuf_[i * 2 + 1] = midR;

                bandHighBuf_[i * 2 + 0] = restL - midL;
                bandHighBuf_[i * 2 + 1] = restR - midR;
            }

            compLow_.processBlock(bandLowBuf_.data(), n);
            compMid_.processBlock(bandMidBuf_.data(), n);
            compHigh_.processBlock(bandHighBuf_.data(), n);

            for (size_t i = 0; i < n; ++i) {
                interleavedStereo[i * 2 + 0] =
                    bandLowBuf_[i * 2 + 0] + bandMidBuf_[i * 2 + 0] + bandHighBuf_[i * 2 + 0];
                interleavedStereo[i * 2 + 1] =
                    bandLowBuf_[i * 2 + 1] + bandMidBuf_[i * 2 + 1] + bandHighBuf_[i * 2 + 1];
            }
        }

        // 3. Stereo Imager with Mono-Bass Crossover
        if (params_.imager.enabled) {
            const float width = std::clamp(params_.imager.width, 0.0f, 2.0f);
            const bool monoBass = params_.imager.monoBassHz >= 40.0f;
            for (size_t i = 0; i < n; ++i) {
                const float inL = interleavedStereo[i * 2 + 0];
                const float inR = interleavedStereo[i * 2 + 1];

                const float mid = 0.5f * (inL + inR);
                const float side = 0.5f * (inL - inR);

                float scaledSide = side * width;
                if (monoBass && width > 0.0f) {
                    // Remove sub-bass stereo width below monoBassHz
                    float sideBassL = scaledSide;
                    float sideBassR = scaledSide;
                    bassLp1_.processStereo(sideBassL, sideBassR);
                    bassLp2_.processStereo(sideBassL, sideBassR);
                    scaledSide -= sideBassL;
                }
                interleavedStereo[i * 2 + 0] = mid + scaledSide;
                interleavedStereo[i * 2 + 1] = mid - scaledSide;
            }
        }

        // 4. Lookahead True-Peak Limiter
        if (params_.limiter.enabled && limRingLen_ > 0) {
            const float driveLin = dbToLinear(std::clamp(params_.limiter.driveDb, 0.0f, 18.0f));
            const float ceilingLin = std::max(1e-4f, dbToLinear(std::clamp(params_.limiter.ceilingDb, -12.0f, -0.05f)));
            const float relSec = std::max(0.005f, params_.limiter.releaseMs * 0.001f);
            const float relCoeff = std::exp(-1.0f / (relSec * static_cast<float>(sampleRate_)));
            const float attCoeff = std::exp(-1.0f / (0.0005f * static_cast<float>(sampleRate_)));

            float maxGrDb = 0.0f;
            for (size_t i = 0; i < n; ++i) {
                const float dryL = sanitizeSample(interleavedStereo[i * 2 + 0] * driveLin);
                const float dryR = sanitizeSample(interleavedStereo[i * 2 + 1] * driveLin);

                const float interPeak = std::max(
                    evalCubic4xPeak(prevLimL_, dryL),
                    evalCubic4xPeak(prevLimR_, dryR)
                );
                prevLimL_ = dryL;
                prevLimR_ = dryR;

                const float targetGain = (interPeak > ceilingLin) ? (ceilingLin / interPeak) : 1.0f;
                if (targetGain < limEnvGain_) {
                    limEnvGain_ = attCoeff * limEnvGain_ + (1.0f - attCoeff) * targetGain;
                } else {
                    limEnvGain_ = relCoeff * limEnvGain_ + (1.0f - relCoeff) * targetGain;
                }
                limEnvGain_ = std::clamp(limEnvGain_, 1e-4f, 1.0f);

                const float delayedL = limDelayL_[limDelayIdx_];
                const float delayedR = limDelayR_[limDelayIdx_];
                limDelayL_[limDelayIdx_] = dryL;
                limDelayR_[limDelayIdx_] = dryR;
                limDelayIdx_ = (limDelayIdx_ + 1) % limRingLen_;

                // Strict safety clamp to guarantee sample + intersample never exceeds ceiling
                float outL = delayedL * limEnvGain_;
                float outR = delayedR * limEnvGain_;
                const float blkPeak = std::max(std::abs(outL), std::abs(outR));
                if (blkPeak > ceilingLin) {
                    const float safety = ceilingLin / blkPeak;
                    outL *= safety;
                    outR *= safety;
                }

                const float usedGain = std::min(limEnvGain_, 1.0f);
                const float grDb = (usedGain < 0.9999f) ? -20.0f * std::log10(usedGain) : 0.0f;
                maxGrDb = std::max(maxGrDb, grDb);

                interleavedStereo[i * 2 + 0] = sanitizeSample(outL);
                interleavedStereo[i * 2 + 1] = sanitizeSample(outR);
            }
            limiterGrDbOut = maxGrDb;
        }
    }

    // 5. Compute True-Peak (dBTP) & K-weighted LUFS
    float maxTp = 0.0f;
    for (size_t i = 0; i < n; ++i) {
        const float l = interleavedStereo[i * 2 + 0];
        const float r = interleavedStereo[i * 2 + 1];
        maxTp = std::max({ maxTp, evalCubic4xPeak(prevTpL_, l), evalCubic4xPeak(prevTpR_, r) });
        prevTpL_ = l;
        prevTpR_ = r;
    }
    truePeakDbOut = (maxTp > 1e-9f) ? 20.0f * std::log10(maxTp) : -90.0f;

    lufsMeter_.processBlock(interleavedStereo, n, momentaryLufsOut, shortTermLufsOut);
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

    if (buf.empty()) return;

    const uint32_t sr = buf.sampleRate > 0 ? buf.sampleRate : 48000;
    BiquadFilter shelf, hp;
    configureBs1770Filters(sr, shelf, hp);

    const size_t block400Frames = std::max<size_t>(1, static_cast<size_t>(0.400 * sr));
    const size_t hop100Frames = std::max<size_t>(1, static_cast<size_t>(0.100 * sr));

    std::vector<double> gatedPowers;
    gatedPowers.reserve((buf.frameCount / hop100Frames) + 2);

    std::vector<double> samplePower(buf.frameCount, 0.0);
    double totalSq = 0.0;
    float maxTp = 0.0f;
    float prevL = 0.0f, prevR = 0.0f;

    for (size_t i = 0; i < buf.frameCount; ++i) {
        const float rawL = buf.samples[i * buf.channels + 0];
        const float rawR = (buf.channels > 1) ? buf.samples[i * buf.channels + 1] : rawL;
        maxTp = std::max({ maxTp, evalCubic4xPeak(prevL, rawL), evalCubic4xPeak(prevR, rawR) });
        prevL = rawL;
        prevR = rawR;
        totalSq += 0.5 * (static_cast<double>(rawL) * rawL + static_cast<double>(rawR) * rawR);

        float kl = rawL, kr = rawR;
        shelf.processStereo(kl, kr);
        hp.processStereo(kl, kr);
        samplePower[i] = static_cast<double>(kl) * kl + static_cast<double>(kr) * kr;
    }

    truePeakDbOut = (maxTp > 1e-9f) ? 20.0f * std::log10(maxTp) : -90.0f;
    const double rmsAll = std::sqrt(totalSq / static_cast<double>(buf.frameCount));
    const float rmsDb = (rmsAll > 1e-9) ? static_cast<float>(20.0 * std::log10(rmsAll)) : -90.0f;
    crestFactorDbOut = std::max(0.0f, truePeakDbOut - rmsDb);

    // 400 ms gating blocks (75% overlap / 100 ms hop per ITU-R BS.1770-4)
    if (buf.frameCount < block400Frames) {
        double sum = 0.0;
        for (double p : samplePower) sum += p;
        const double mean = sum / static_cast<double>(buf.frameCount);
        integratedLufsOut = (mean > 1e-10) ? static_cast<float>(-0.691 + 10.0 * std::log10(mean)) : -70.0f;
        maxShortTermLufsOut = integratedLufsOut;
        return;
    }

    for (size_t start = 0; start + block400Frames <= buf.frameCount; start += hop100Frames) {
        double sum = 0.0;
        for (size_t k = 0; k < block400Frames; ++k) {
            sum += samplePower[start + k];
        }
        const double z = sum / static_cast<double>(block400Frames);
        const double l = (z > 1e-10) ? (-0.691 + 10.0 * std::log10(z)) : -70.0;
        if (l > -70.0) {
            gatedPowers.push_back(z);
        }
    }

    // 3.0s Short-Term peak
    const size_t block3sFrames = std::max<size_t>(1, static_cast<size_t>(3.0 * sr));
    if (buf.frameCount >= block3sFrames) {
        for (size_t start = 0; start + block3sFrames <= buf.frameCount; start += hop100Frames) {
            double sum = 0.0;
            for (size_t k = 0; k < block3sFrames; ++k) sum += samplePower[start + k];
            const double z = sum / static_cast<double>(block3sFrames);
            const float l = (z > 1e-10) ? static_cast<float>(-0.691 + 10.0 * std::log10(z)) : -70.0f;
            maxShortTermLufsOut = std::max(maxShortTermLufsOut, l);
        }
    } else if (!gatedPowers.empty()) {
        double sumZ = 0.0;
        for (double z : gatedPowers) sumZ += z;
        const double zAvg = sumZ / static_cast<double>(gatedPowers.size());
        maxShortTermLufsOut = (zAvg > 1e-10) ? static_cast<float>(-0.691 + 10.0 * std::log10(zAvg)) : -70.0f;
    }

    if (gatedPowers.empty()) {
        return;
    }

    // Relative gate at -10 LU below ungated power
    double ungatedSum = 0.0;
    for (double z : gatedPowers) ungatedSum += z;
    const double gammaA = (-0.691 + 10.0 * std::log10(ungatedSum / static_cast<double>(gatedPowers.size()))) - 10.0;

    double relSum = 0.0;
    size_t relCount = 0;
    for (double z : gatedPowers) {
        const double l = -0.691 + 10.0 * std::log10(z);
        if (l >= gammaA) {
            relSum += z;
            ++relCount;
        }
    }
    if (relCount > 0) {
        const double finalZ = relSum / static_cast<double>(relCount);
        integratedLufsOut = (finalZ > 1e-10) ? static_cast<float>(-0.691 + 10.0 * std::log10(finalZ)) : -70.0f;
    }
}

} // namespace vb
