#include "vb/pitch/VocalTimeStretcher.h"
#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>
#include <complex>
#include <vector>

namespace vb {

namespace {

void fftRadix2Stretch(std::vector<std::complex<double>>& data, bool inverse) {
    const size_t n = data.size();
    for (size_t i = 1, j = 0; i < n; ++i) {
        size_t bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) std::swap(data[i], data[j]);
    }
    for (size_t len = 2; len <= n; len <<= 1) {
        const double ang = 2.0 * static_cast<double>(kPi) / static_cast<double>(len) * (inverse ? 1.0 : -1.0);
        const std::complex<double> wlen(std::cos(ang), std::sin(ang));
        for (size_t i = 0; i < n; i += len) {
            std::complex<double> w(1.0, 0.0);
            for (size_t j = 0; j < len / 2; ++j) {
                const auto u = data[i + j];
                const auto v = data[i + j + len / 2] * w;
                data[i + j] = u + v;
                data[i + j + len / 2] = u - v;
                w *= wlen;
            }
        }
    }
    if (inverse) {
        for (auto& c : data) c /= static_cast<double>(n);
    }
}

double wrapPhaseStretch(double p) noexcept {
    constexpr double kTwoPi = 2.0 * static_cast<double>(kPi);
    p = std::fmod(p + static_cast<double>(kPi), kTwoPi);
    if (p < 0.0) p += kTwoPi;
    return p - static_cast<double>(kPi);
}

std::vector<float> computeRmsEnvelope10ms(const AudioBuffer& buf, size_t hop) {
    std::vector<float> env;
    if (buf.empty()) return env;
    for (size_t start = 0; start < buf.frameCount; start += hop) {
        const size_t end = std::min(buf.frameCount, start + hop);
        double sq = 0.0;
        for (size_t f = start; f < end; ++f) {
            float m = 0.0f;
            for (uint32_t c = 0; c < buf.channels; ++c) m += buf.samples[f * buf.channels + c];
            m /= static_cast<float>(buf.channels);
            sq += static_cast<double>(m) * m;
        }
        env.push_back(static_cast<float>(std::sqrt(sq / static_cast<double>(end - start))));
    }
    return env;
}

} // namespace

AudioBuffer VocalTimeStretcher::timeStretch(
    const AudioBuffer& input,
    double stretchRatio,
    bool preservePitch
) {
    AudioBuffer out;
    out.sampleRate = input.sampleRate;
    out.channels = input.channels;
    if (input.empty() || input.channels == 0) return out;

    const double ratio = std::clamp(stretchRatio, 0.25, 4.0);
    if (std::abs(ratio - 1.0) < 1e-4) {
        return input;
    }

    const size_t outFrames = std::max<size_t>(1, static_cast<size_t>(std::llround(static_cast<double>(input.frameCount) * ratio)));
    out.frameCount = outFrames;
    out.samples.assign(outFrames * input.channels, 0.0f);

    if (!preservePitch) {
        // Direct linear-interpolated varispeed resampling
        for (size_t i = 0; i < outFrames; ++i) {
            const double srcPos = static_cast<double>(i) / ratio;
            const size_t i0 = std::min(input.frameCount - 1, static_cast<size_t>(srcPos));
            const size_t i1 = std::min(input.frameCount - 1, i0 + 1);
            const float frac = static_cast<float>(srcPos - static_cast<double>(i0));
            for (uint32_t c = 0; c < input.channels; ++c) {
                const float s0 = input.samples[i0 * input.channels + c];
                const float s1 = input.samples[i1 * input.channels + c];
                out.samples[i * input.channels + c] = sanitizeSample(s0 + frac * (s1 - s0));
            }
        }
        return out;
    }

    // Phase-Vocoder pitch-preserving time stretch: fixed synthHop = 256, variable analysis read pos
    constexpr size_t kFft = 2048;
    constexpr size_t kSynthHop = 256;
    const size_t numBins = kFft / 2 + 1;
    const double analysisStep = static_cast<double>(kSynthHop) / ratio;
    const double binStepRad = 2.0 * static_cast<double>(kPi) / static_cast<double>(kFft);

    std::vector<double> win(kFft);
    for (size_t i = 0; i < kFft; ++i) {
        win[i] = 0.5 * (1.0 - std::cos(2.0 * static_cast<double>(kPi) * static_cast<double>(i) / static_cast<double>(kFft)));
    }

    const size_t outPad = kFft / 2;
    const size_t paddedOutFrames = outFrames + outPad * 2;
    std::vector<double> normAccum(paddedOutFrames, 0.0);
    std::vector<std::complex<double>> spec(kFft);
    std::vector<double> prevPhase(numBins);
    std::vector<double> synthPhase(numBins);

    for (uint32_t ch = 0; ch < input.channels; ++ch) {
        std::vector<double> chAccum(paddedOutFrames, 0.0);
        std::fill(prevPhase.begin(), prevPhase.end(), 0.0);
        std::fill(synthPhase.begin(), synthPhase.end(), 0.0);
        if (ch == 0) std::fill(normAccum.begin(), normAccum.end(), 0.0);

        double srcCenter = 0.0;
        double prevSrcCenter = 0.0;
        size_t stepIdx = 0;

        for (size_t outStart = 0; outStart + kFft <= paddedOutFrames; outStart += kSynthHop) {
            const int64_t inStart = static_cast<int64_t>(std::llround(srcCenter)) - static_cast<int64_t>(kFft / 2);
            for (size_t i = 0; i < kFft; ++i) {
                const int64_t idx = inStart + static_cast<int64_t>(i);
                const float sVal = (idx >= 0 && static_cast<size_t>(idx) < input.frameCount)
                    ? input.samples[static_cast<size_t>(idx) * input.channels + ch]
                    : 0.0f;
                spec[i] = std::complex<double>(static_cast<double>(sVal) * win[i], 0.0);
            }
            fftRadix2Stretch(spec, false);

            const double actualHopIn = (stepIdx == 0) ? 0.0 : (srcCenter - prevSrcCenter);

            for (size_t k = 0; k < numBins; ++k) {
                const double mag = std::abs(spec[k]);
                const double phi = std::arg(spec[k]);
                if (stepIdx == 0) {
                    synthPhase[k] = phi;
                } else {
                    const double expected = static_cast<double>(k) * binStepRad * actualHopIn;
                    const double dPhi = wrapPhaseStretch(phi - prevPhase[k] - expected);
                    const double trueFreq = static_cast<double>(k) * binStepRad + dPhi / std::max(1.0, actualHopIn);
                    synthPhase[k] = wrapPhaseStretch(synthPhase[k] + trueFreq * static_cast<double>(kSynthHop));
                }
                prevPhase[k] = phi;
                spec[k] = std::polar(mag, synthPhase[k]);
                if (k > 0 && k < numBins - 1) {
                    spec[kFft - k] = std::conj(spec[k]);
                }
            }
            spec[0] = std::complex<double>(std::abs(spec[0]), 0.0);
            spec[numBins - 1] = std::complex<double>(std::abs(spec[numBins - 1]), 0.0);

            fftRadix2Stretch(spec, true);
            for (size_t i = 0; i < kFft; ++i) {
                chAccum[outStart + i] += spec[i].real() * win[i];
                if (ch == 0) normAccum[outStart + i] += win[i] * win[i];
            }

            prevSrcCenter = srcCenter;
            srcCenter += analysisStep;
            stepIdx++;
        }

        for (size_t i = 0; i < outFrames; ++i) {
            const size_t pIdx = i + outPad;
            const float val = (normAccum[pIdx] > 0.1)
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
    if (target.empty() || reference.empty()) return res;

    const uint32_t sr = reference.sampleRate > 0 ? reference.sampleRate : 48000;
    const size_t envHop = std::max<size_t>(64, sr / 100); // 10 ms frames
    const auto envTgt = computeRmsEnvelope10ms(target, envHop);
    const auto envRef = computeRmsEnvelope10ms(reference, envHop);

    const int maxLag = std::min<int>(50, static_cast<int>(std::min(envTgt.size(), envRef.size())) / 2); // +/- 500 ms
    int bestLag = 0;
    double bestCorr = -1.0;

    for (int lag = -maxLag; lag <= maxLag; ++lag) {
        double num = 0.0, denA = 0.0, denB = 0.0;
        for (size_t i = 0; i < envRef.size(); ++i) {
            const int j = static_cast<int>(i) - lag;
            if (j < 0 || static_cast<size_t>(j) >= envTgt.size()) continue;
            num += static_cast<double>(envRef[i]) * envTgt[static_cast<size_t>(j)];
            denA += static_cast<double>(envRef[i]) * envRef[i];
            denB += static_cast<double>(envTgt[static_cast<size_t>(j)]) * envTgt[static_cast<size_t>(j)];
        }
        const double den = std::sqrt(denA * denB);
        const double corr = den > 1e-9 ? num / den : 0.0;
        if (corr > bestCorr) {
            bestCorr = corr;
            bestLag = lag;
        }
    }

    const int64_t shiftSamples = static_cast<int64_t>(bestLag) * static_cast<int64_t>(envHop);
    res.estimatedGlobalShiftMs = (static_cast<double>(shiftSamples) / static_cast<double>(sr)) * 1000.0;

    // Match target duration to reference if within reasonable alignment stretch bounds
    const double lenRatio = static_cast<double>(reference.frameCount) / static_cast<double>(std::max<size_t>(1, target.frameCount));
    AudioBuffer stretched = (lenRatio >= 0.85 && lenRatio <= 1.18 && std::abs(lenRatio - 1.0) > 0.015)
        ? timeStretch(target, lenRatio, true)
        : target;

    AudioBuffer aligned;
    aligned.sampleRate = sr;
    aligned.channels = stretched.channels;
    aligned.frameCount = reference.frameCount;
    aligned.samples.assign(reference.frameCount * stretched.channels, 0.0f);

    for (size_t f = 0; f < aligned.frameCount; ++f) {
        const int64_t srcIdx = static_cast<int64_t>(f) - shiftSamples;
        if (srcIdx >= 0 && static_cast<size_t>(srcIdx) < stretched.frameCount) {
            for (uint32_t c = 0; c < aligned.channels; ++c) {
                aligned.samples[f * aligned.channels + c] =
                    stretched.samples[static_cast<size_t>(srcIdx) * stretched.channels + c];
            }
        }
    }

    res.alignedBuffer = std::move(aligned);
    res.ok = true;
    return res;
}

} // namespace vb
