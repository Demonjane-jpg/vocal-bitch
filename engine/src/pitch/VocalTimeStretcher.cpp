#include "vb/pitch/VocalTimeStretcher.h"
#include "vb/core/FftUtils.h"
#include "vb/core/Types.h"
#include "vb/dsp/BiquadFilter.h"

#include <algorithm>
#include <cmath>
#include <complex>
#include <vector>

namespace vb {

namespace {

std::vector<float> computeRmsEnvelope10ms(const AudioBuffer& buf, size_t hop) {
    std::vector<float> env;
    if (!buf.isValid() || hop == 0) return env;
    const size_t nFrames = buf.validFrameCount();
    const double invCh = 1.0 / static_cast<double>(buf.channels);
    for (size_t start = 0; start < nFrames; start += hop) {
        const size_t end = std::min(nFrames, start + hop);
        double sq = 0.0;
        for (size_t f = start; f < end; ++f) {
            double m = 0.0;
            for (uint32_t c = 0; c < buf.channels; ++c) {
                m += static_cast<double>(sanitizeSample(buf.samples[f * buf.channels + c]));
            }
            m *= invCh;
            sq += m * m;
        }
        env.push_back(static_cast<float>(std::sqrt(sq / static_cast<double>(end - start))));
    }
    return env;
}

AudioBuffer resampleSimpleAntialiased(const AudioBuffer& src, uint32_t targetSr) {
    if (!src.isValid() || src.sampleRate == targetSr || src.sampleRate == 0 || targetSr == 0) {
        return src;
    }
    const double ratio = static_cast<double>(targetSr) / static_cast<double>(src.sampleRate);
    AudioBuffer res = VocalTimeStretcher::timeStretch(src, ratio, false);
    res.sampleRate = targetSr;
    return res;
}

} // namespace

AudioBuffer VocalTimeStretcher::timeStretch(
    const AudioBuffer& input,
    double stretchRatio,
    bool preservePitch
) {
    AudioBuffer out;
    const uint32_t sr = clampSampleRate(input.sampleRate);
    out.sampleRate = sr;
    out.channels = input.channels;
    if (!input.isValid()) return out;

    const size_t nFrames = input.validFrameCount();
    // Guard NaN/Inf before casting to size_t (eliminates UB/OOM crash).
    const double ratio = clampFiniteD(stretchRatio, 0.25, 4.0, 1.0);
    if (std::abs(ratio - 1.0) < 1e-4) {
        out.frameCount = nFrames;
        out.samples.assign(input.samples.begin(), input.samples.begin() + nFrames * input.channels);
        return out;
    }

    const size_t outFrames = std::max<size_t>(
        1u,
        static_cast<size_t>(std::llround(static_cast<double>(nFrames) * ratio))
    );
    out.frameCount = outFrames;
    out.samples.assign(outFrames * input.channels, 0.0f);

    if (!preservePitch) {
        // Anti-aliased linear varispeed resampling: low-pass below 0.45 * ratio * sr when speeding up.
        std::vector<float> filtered(input.samples.begin(), input.samples.begin() + nFrames * input.channels);
        for (float& s : filtered) s = sanitizeSample(s);
        if (ratio < 0.98) {
            const double cutoff = std::max(100.0, 0.44 * ratio * static_cast<double>(sr));
            std::vector<BiquadFilter> lp1(input.channels), lp2(input.channels);
            for (uint32_t c = 0; c < input.channels; ++c) {
                lp1[c].prepare(sr);
                lp2[c].prepare(sr);
                lp1[c].configure(BiquadType::LowPass, cutoff, 0.0, kInvSqrt2D);
                lp2[c].configure(BiquadType::LowPass, cutoff, 0.0, kInvSqrt2D);
            }
            for (size_t f = 0; f < nFrames; ++f) {
                for (uint32_t c = 0; c < input.channels; ++c) {
                    float& s = filtered[f * input.channels + c];
                    s = lp2[c].processMono(lp1[c].processMono(s));
                }
            }
        }

        for (size_t i = 0; i < outFrames; ++i) {
            const double srcPos = static_cast<double>(i) / ratio;
            const size_t i0 = std::min(nFrames - 1, static_cast<size_t>(srcPos));
            const size_t i1 = std::min(nFrames - 1, i0 + 1);
            const float frac = static_cast<float>(srcPos - static_cast<double>(i0));
            for (uint32_t c = 0; c < input.channels; ++c) {
                const float s0 = filtered[i0 * input.channels + c];
                const float s1 = filtered[i1 * input.channels + c];
                out.samples[i * input.channels + c] = sanitizeSample(s0 + frac * (s1 - s0));
            }
        }
        return out;
    }

    // Phase-locked Phase-Vocoder pitch-preserving time stretch (exact integer hop tracking + IPL).
    constexpr size_t kFft = 2048;
    constexpr size_t kSynthHop = 256;
    const size_t numBins = kFft / 2 + 1;
    const double analysisStep = static_cast<double>(kSynthHop) / ratio;
    const double binStepRad = 2.0 * kPiD / static_cast<double>(kFft);

    std::vector<double> win(kFft);
    for (size_t i = 0; i < kFft; ++i) {
        win[i] = 0.5 * (1.0 - std::cos(binStepRad * static_cast<double>(i)));
    }

    const size_t outPadLeft = kFft - kSynthHop;
    const size_t rem = (outPadLeft + outFrames + kFft) % kSynthHop;
    const size_t outPadRight = kFft + ((kSynthHop - rem) % kSynthHop);
    const size_t paddedOutFrames = outPadLeft + outFrames + outPadRight;

    std::vector<double> normAccum(paddedOutFrames, 0.0);
    std::vector<double> chAccum(paddedOutFrames, 0.0);
    std::vector<std::complex<double>> spec(kFft);
    std::vector<double> mag(numBins);
    std::vector<double> phi(numBins);
    std::vector<double> prevPhase(numBins);
    std::vector<double> synthPhase(numBins);
    std::vector<double> nextSynthPhase(numBins);
    std::vector<size_t> peaks;
    peaks.reserve(numBins / 2);

    for (uint32_t ch = 0; ch < input.channels; ++ch) {
        std::fill(chAccum.begin(), chAccum.end(), 0.0);
        std::fill(prevPhase.begin(), prevPhase.end(), 0.0);
        std::fill(synthPhase.begin(), synthPhase.end(), 0.0);
        if (ch == 0) std::fill(normAccum.begin(), normAccum.end(), 0.0);

        int64_t prevInStart = 0;
        size_t stepIdx = 0;

        for (size_t outStart = 0; outStart + kFft <= paddedOutFrames; outStart += kSynthHop) {
            const double outCenter = static_cast<double>(static_cast<int64_t>(outStart + kFft / 2) - static_cast<int64_t>(outPadLeft));
            const double srcCenter = outCenter / ratio;
            const int64_t inStart = static_cast<int64_t>(std::llround(srcCenter)) - static_cast<int64_t>(kFft / 2);
            (void)analysisStep;

            for (size_t i = 0; i < kFft; ++i) {
                const int64_t idx = inStart + static_cast<int64_t>(i);
                const float sVal = (idx >= 0 && static_cast<size_t>(idx) < nFrames)
                    ? sanitizeSample(input.samples[static_cast<size_t>(idx) * input.channels + ch])
                    : 0.0f;
                spec[i] = std::complex<double>(static_cast<double>(sVal) * win[i], 0.0);
            }
            fftRadix2(spec, false);

            const double dcReal = spec[0].real();
            const double nyqReal = spec[numBins - 1].real();

            // Use the EXACT integer hop between consecutive read windows (eliminates +/-1 sample phase jitter).
            const double actualHopIn = (stepIdx == 0) ? 0.0 : static_cast<double>(inStart - prevInStart);

            for (size_t k = 0; k < numBins; ++k) {
                mag[k] = std::abs(spec[k]);
                phi[k] = std::arg(spec[k]);
            }

            if (stepIdx == 0 || std::abs(actualHopIn) < 0.5) {
                for (size_t k = 0; k < numBins; ++k) {
                    nextSynthPhase[k] = (stepIdx == 0) ? phi[k] : synthPhase[k];
                }
            } else {
                peaks.clear();
                for (size_t k = 1; k + 1 < numBins; ++k) {
                    if (mag[k] >= mag[k - 1] && mag[k] >= mag[k + 1] && mag[k] > 1e-8) {
                        peaks.push_back(k);
                    }
                }
                if (peaks.empty()) {
                    for (size_t k = 0; k < numBins; ++k) {
                        const double expected = static_cast<double>(k) * binStepRad * actualHopIn;
                        const double dPhi = wrapPhase(phi[k] - prevPhase[k] - expected);
                        const double trueFreq = static_cast<double>(k) * binStepRad + dPhi / actualHopIn;
                        nextSynthPhase[k] = wrapPhase(synthPhase[k] + trueFreq * static_cast<double>(kSynthHop));
                    }
                } else {
                    // Identity phase locking around spectral peaks
                    for (size_t pIdx = 0; pIdx < peaks.size(); ++pIdx) {
                        const size_t pk = peaks[pIdx];
                        const double expected = static_cast<double>(pk) * binStepRad * actualHopIn;
                        const double dPhi = wrapPhase(phi[pk] - prevPhase[pk] - expected);
                        const double trueFreq = static_cast<double>(pk) * binStepRad + dPhi / actualHopIn;
                        const double pkOutPh = wrapPhase(synthPhase[pk] + trueFreq * static_cast<double>(kSynthHop));
                        const double rot = pkOutPh - phi[pk];

                        const size_t lo = (pIdx == 0) ? 0 : (peaks[pIdx - 1] + pk + 1) / 2;
                        const size_t hi = (pIdx + 1 == peaks.size()) ? numBins : (pk + peaks[pIdx + 1] + 1) / 2;
                        for (size_t k = lo; k < hi; ++k) {
                            nextSynthPhase[k] = wrapPhase(phi[k] + rot);
                        }
                    }
                }
            }

            for (size_t k = 0; k < numBins; ++k) {
                prevPhase[k] = phi[k];
                synthPhase[k] = nextSynthPhase[k];
                if (k > 0 && k < numBins - 1) {
                    spec[k] = std::polar(mag[k], synthPhase[k]);
                    spec[kFft - k] = std::conj(spec[k]);
                }
            }
            // Preserve signed DC & Nyquist bins (no full-wave rectification).
            spec[0] = std::complex<double>(dcReal, 0.0);
            spec[numBins - 1] = std::complex<double>(nyqReal, 0.0);

            fftRadix2(spec, true);
            for (size_t i = 0; i < kFft; ++i) {
                chAccum[outStart + i] += spec[i].real() * win[i];
                if (ch == 0) normAccum[outStart + i] += win[i] * win[i];
            }

            prevInStart = inStart;
            ++stepIdx;
        }

        for (size_t i = 0; i < outFrames; ++i) {
            const size_t pIdx = i + outPadLeft;
            const float val = (normAccum[pIdx] > 1e-6)
                ? static_cast<float>(chAccum[pIdx] / normAccum[pIdx])
                : 0.0f;
            out.samples[i * out.channels + ch] = sanitizeSample(val);
        }
    }

    return out;
}

TimingAlignResult VocalTimeStretcher::alignVocalToReference(
    const AudioBuffer& target,
    const AudioBuffer& reference
) {
    TimingAlignResult res;
    if (!target.isValid() || !reference.isValid()) return res;

    const uint32_t sr = clampSampleRate(reference.sampleRate);
    // Resample target if its sample rate differs from reference.
    AudioBuffer workingTarget = (target.sampleRate != sr && target.sampleRate > 0)
        ? resampleSimpleAntialiased(target, sr)
        : target;

    // Stretch duration FIRST (when close) so lag correlation measures exact post-stretch alignment!
    const size_t refFrames = reference.validFrameCount();
    const size_t tgtFrames = workingTarget.validFrameCount();
    const double lenRatio = static_cast<double>(refFrames) / static_cast<double>(std::max<size_t>(1u, tgtFrames));
    AudioBuffer stretched = (lenRatio >= 0.85 && lenRatio <= 1.18 && std::abs(lenRatio - 1.0) > 0.015)
        ? timeStretch(workingTarget, lenRatio, true)
        : std::move(workingTarget);

    const size_t envHop = std::max<size_t>(64u, sr / 100u); // 10 ms frames
    const auto envTgt = computeRmsEnvelope10ms(stretched, envHop);
    const auto envRef = computeRmsEnvelope10ms(reference, envHop);

    const int maxLag = std::min<int>(50, static_cast<int>(std::min(envTgt.size(), envRef.size())) / 2); // +/- 500 ms
    int bestLag = 0;
    double bestCorr = 0.05; // Require meaningful correlation so silent/flat buffers stay at lag = 0 (not -500 ms!).
    std::vector<double> corrVec(static_cast<size_t>(maxLag * 2 + 1), 0.0);

    for (int lag = -maxLag; lag <= maxLag; ++lag) {
        double num = 0.0, denA = 0.0, denB = 0.0;
        for (size_t i = 0; i < envRef.size(); ++i) {
            const int j = static_cast<int>(i) - lag;
            if (j < 0 || static_cast<size_t>(j) >= envTgt.size()) continue;
            const double a = static_cast<double>(envRef[i]);
            const double b = static_cast<double>(envTgt[static_cast<size_t>(j)]);
            num += a * b;
            denA += a * a;
            denB += b * b;
        }
        const double den = std::sqrt(denA * denB);
        const double corr = (den > 1e-9) ? (num / den) : 0.0;
        corrVec[static_cast<size_t>(lag + maxLag)] = corr;
        if (corr > bestCorr + 1e-6 || (std::abs(corr - bestCorr) <= 1e-6 && corr > 0.05 && std::abs(lag) < std::abs(bestLag))) {
            bestCorr = corr;
            bestLag = lag;
        }
    }

    // Parabolic sub-frame refinement around bestLag
    double refinedLag = static_cast<double>(bestLag);
    if (bestCorr > 0.05 && bestLag > -maxLag && bestLag < maxLag) {
        const size_t idx = static_cast<size_t>(bestLag + maxLag);
        const double y0 = corrVec[idx - 1];
        const double y1 = corrVec[idx];
        const double y2 = corrVec[idx + 1];
        const double denom = 2.0 * (y0 - 2.0 * y1 + y2);
        if (denom < -1e-9) {
            refinedLag += std::clamp((y0 - y2) / denom, -0.5, 0.5);
        }
    }

    const int64_t shiftSamples = static_cast<int64_t>(std::llround(refinedLag * static_cast<double>(envHop)));
    res.estimatedGlobalShiftMs = (static_cast<double>(shiftSamples) / static_cast<double>(sr)) * 1000.0;

    AudioBuffer aligned;
    aligned.sampleRate = sr;
    aligned.channels = stretched.channels;
    aligned.frameCount = refFrames;
    aligned.samples.assign(refFrames * stretched.channels, 0.0f);

    const size_t strFrames = stretched.validFrameCount();
    for (size_t f = 0; f < refFrames; ++f) {
        const int64_t srcIdx = static_cast<int64_t>(f) - shiftSamples;
        if (srcIdx >= 0 && static_cast<size_t>(srcIdx) < strFrames) {
            for (uint32_t c = 0; c < aligned.channels; ++c) {
                aligned.samples[f * aligned.channels + c] =
                    sanitizeSample(stretched.samples[static_cast<size_t>(srcIdx) * stretched.channels + c]);
            }
        }
    }

    res.alignedBuffer = std::move(aligned);
    res.ok = true;
    return res;
}

} // namespace vb
