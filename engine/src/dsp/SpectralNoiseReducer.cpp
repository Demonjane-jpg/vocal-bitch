#include "vb/dsp/SpectralNoiseReducer.h"
#include "vb/core/FftUtils.h"
#include "vb/core/Types.h"
#include "vb/dsp/BiquadFilter.h"

#include <algorithm>
#include <cmath>
#include <complex>
#include <vector>

namespace vb {

namespace {

size_t sanitizeFftSize(size_t requested) noexcept {
    if (requested < 64) return 1024;
    if (requested > 16384) return 16384;
    if (isPowerOfTwo(requested)) return requested;
    size_t p = 64;
    while (p < requested && p < 16384) p <<= 1;
    return p;
}

std::vector<double> makePeriodicHannWindow(size_t n) {
    std::vector<double> win(n);
    const double step = 2.0 * kPiD / static_cast<double>(n);
    for (size_t i = 0; i < n; ++i) {
        win[i] = 0.5 * (1.0 - std::cos(step * static_cast<double>(i)));
    }
    return win;
}

float estimateNoiseFloorFromSamples(const std::vector<float>& monoSamples, uint32_t sampleRate) {
    if (monoSamples.empty()) return -120.0f;
    const uint32_t sr = clampSampleRate(sampleRate);
    const size_t win = std::max<size_t>(64, sr / 20); // 50 ms windows
    std::vector<float> rmsWindows;
    for (size_t off = 0; off < monoSamples.size(); off += win) {
        const size_t end = std::min(monoSamples.size(), off + win);
        double sq = 0.0;
        for (size_t i = off; i < end; ++i) {
            const double v = static_cast<double>(sanitizeSample(monoSamples[i]));
            sq += v * v;
        }
        const float rms = static_cast<float>(std::sqrt(sq / static_cast<double>(end - off)));
        rmsWindows.push_back(linearToDb(rms));
    }
    std::sort(rmsWindows.begin(), rmsWindows.end());
    const size_t idx = std::min(rmsWindows.size() - 1, rmsWindows.size() / 10);
    return rmsWindows[idx];
}

} // namespace

NoiseProfile SpectralNoiseReducer::captureNoiseProfile(
    const AudioBuffer& buffer,
    int64_t startSample,
    int64_t endSample,
    size_t fftSize
) {
    const size_t safeFft = sanitizeFftSize(fftSize);
    NoiseProfile prof;
    prof.sampleRate = clampSampleRate(buffer.sampleRate);
    prof.fftSize = safeFft;
    const size_t numBins = safeFft / 2 + 1;
    prof.magnitudeBins.assign(numBins, 0.0f);

    if (!buffer.isValid()) return prof;

    const size_t nFrames = buffer.validFrameCount();
    const int64_t s0 = std::max<int64_t>(0, startSample);
    const int64_t s1 = std::min<int64_t>(
        static_cast<int64_t>(nFrames),
        (endSample >= 0) ? endSample : static_cast<int64_t>(nFrames)
    );
    if (s1 - s0 < static_cast<int64_t>(safeFft)) return prof;

    const size_t hop = std::max<size_t>(1, safeFft / 4);
    const auto win = makePeriodicHannWindow(safeFft);
    std::vector<std::complex<double>> frame(safeFft);
    // Accumulate RMS power across every channel individually (avoids -3 dB stereo cancellation & -1.05 dB Rayleigh bias).
    std::vector<double> sumPow(numBins, 0.0);
    size_t totalChannelFrames = 0;

    for (uint32_t ch = 0; ch < buffer.channels; ++ch) {
        for (int64_t pos = s0; pos + static_cast<int64_t>(safeFft) <= s1; pos += static_cast<int64_t>(hop)) {
            for (size_t i = 0; i < safeFft; ++i) {
                const size_t idx = static_cast<size_t>(pos + static_cast<int64_t>(i));
                const double s = static_cast<double>(sanitizeSample(buffer.samples[idx * buffer.channels + ch]));
                frame[i] = std::complex<double>(s * win[i], 0.0);
            }
            fftRadix2(frame, false);
            for (size_t k = 0; k < numBins; ++k) {
                const double re = frame[k].real();
                const double im = frame[k].imag();
                sumPow[k] += re * re + im * im;
            }
            ++totalChannelFrames;
        }
    }

    if (totalChannelFrames > 0) {
        for (size_t k = 0; k < numBins; ++k) {
            prof.magnitudeBins[k] = static_cast<float>(std::sqrt(sumPow[k] / static_cast<double>(totalChannelFrames)));
        }
    }
    return prof;
}

DenoiseResult SpectralNoiseReducer::reduceNoise(
    const AudioBuffer& input,
    const NoiseProfile& profile,
    float strength,
    float floorDb,
    bool removeDcAndRumble
) {
    DenoiseResult res;
    if (!input.isValid()) return res;

    const size_t nFrames = input.validFrameCount();
    const uint32_t sr = clampSampleRate(input.sampleRate);
    const size_t fftSize = sanitizeFftSize(profile.fftSize > 0 ? profile.fftSize : 1024);
    // 75% overlap with periodic Hann window yields exact COLA sum(w^2) == 1.5 everywhere.
    const size_t hop = std::max<size_t>(1, fftSize / 4);
    const size_t numBins = fftSize / 2 + 1;
    const auto win = makePeriodicHannWindow(fftSize);
    const float alpha = clampFinite(strength, 0.0f, 1.0f, 0.7f) * 2.2f;
    const float floorGain = dbToLinear(clampFinite(floorDb, -60.0f, 0.0f, -24.0f));

    // Resample profile magnitude bins if sample rates differ (or fftSize was rounded).
    std::vector<double> noiseMagBins(numBins, 0.0);
    if (!profile.magnitudeBins.empty()) {
        const double profSr = static_cast<double>(clampSampleRate(profile.sampleRate > 0 ? profile.sampleRate : sr));
        const size_t profMaxBin = profile.magnitudeBins.size() - 1;
        for (size_t k = 0; k < numBins; ++k) {
            const double freqHz = (static_cast<double>(k) * static_cast<double>(sr)) / static_cast<double>(fftSize);
            const double pBin = (freqHz / (profSr * 0.5)) * static_cast<double>(profMaxBin);
            if (pBin >= 0.0 && pBin <= static_cast<double>(profMaxBin)) {
                const size_t b0 = static_cast<size_t>(pBin);
                const size_t b1 = std::min(profMaxBin, b0 + 1);
                const double frac = pBin - static_cast<double>(b0);
                const double v0 = std::max(0.0, static_cast<double>(sanitizeSample(profile.magnitudeBins[b0])));
                const double v1 = std::max(0.0, static_cast<double>(sanitizeSample(profile.magnitudeBins[b1])));
                noiseMagBins[k] = v0 + (v1 - v0) * frac;
            }
        }
    }

    // Measure pre-denoise mono folddown BEFORE DC/rumble removal across ALL channels.
    std::vector<float> preF(nFrames, 0.0f);
    for (size_t i = 0; i < nFrames; ++i) {
        double sum = 0.0;
        for (uint32_t c = 0; c < input.channels; ++c) {
            sum += static_cast<double>(sanitizeSample(input.samples[i * input.channels + c]));
        }
        preF[i] = static_cast<float>(sum / static_cast<double>(input.channels));
    }

    AudioBuffer working;
    working.sampleRate = sr;
    working.channels = input.channels;
    working.frameCount = nFrames;
    working.samples.resize(nFrames * input.channels);
    for (size_t i = 0; i < working.samples.size(); ++i) {
        working.samples[i] = sanitizeSample(input.samples[i]);
    }

    if (removeDcAndRumble) {
        // One rumble HPF per channel so multichannel buffers (>2 ch) are all filtered cleanly.
        std::vector<BiquadFilter> rumbleFilters(working.channels);
        for (auto& flt : rumbleFilters) {
            flt.prepare(sr);
            flt.configure(BiquadType::HighPass, 75.0, 0.0, kInvSqrt2D);
        }
        for (size_t f = 0; f < nFrames; ++f) {
            for (uint32_t c = 0; c < working.channels; ++c) {
                float& s = working.samples[f * working.channels + c];
                s = rumbleFilters[c].processMono(s);
            }
        }
    }

    AudioBuffer out;
    out.sampleRate = sr;
    out.channels = working.channels;
    out.frameCount = nFrames;
    out.samples.assign(nFrames * working.channels, 0.0f);

    // Pad left by (fftSize - hop) and right past end aligned to hop so EVERY real sample has full 4-frame COLA coverage.
    const size_t padLeft = fftSize - hop;
    const size_t rem = (padLeft + nFrames + fftSize) % hop;
    const size_t padRight = fftSize + ((hop - rem) % hop);
    const size_t paddedFrames = padLeft + nFrames + padRight;

    std::vector<std::complex<double>> spec(fftSize);
    std::vector<double> normAccum(paddedFrames, 0.0);
    std::vector<double> chAccum(paddedFrames, 0.0);
    std::vector<double> smoothGain(numBins, 1.0);

    for (uint32_t ch = 0; ch < working.channels; ++ch) {
        std::fill(chAccum.begin(), chAccum.end(), 0.0);
        if (ch == 0) std::fill(normAccum.begin(), normAccum.end(), 0.0);
        std::fill(smoothGain.begin(), smoothGain.end(), 1.0);

        for (size_t start = 0; start + fftSize <= paddedFrames; start += hop) {
            for (size_t i = 0; i < fftSize; ++i) {
                const size_t pIdx = start + i;
                double sVal = 0.0;
                if (pIdx >= padLeft && (pIdx - padLeft) < nFrames) {
                    sVal = static_cast<double>(working.samples[(pIdx - padLeft) * working.channels + ch]);
                }
                spec[i] = std::complex<double>(sVal * win[i], 0.0);
            }
            fftRadix2(spec, false);

            for (size_t k = 0; k < numBins; ++k) {
                const double re = spec[k].real();
                const double im = spec[k].imag();
                const double sigPow = re * re + im * im;
                const double noiseMag = noiseMagBins[k];
                const double noisePow = static_cast<double>(alpha) * noiseMag * noiseMag;
                double targetGain = 1.0;
                if (sigPow > 1e-18 && noisePow > 0.0) {
                    targetGain = std::max(static_cast<double>(floorGain), (sigPow - noisePow) / sigPow);
                } else if (noisePow > 0.0) {
                    targetGain = static_cast<double>(floorGain);
                }
                // Temporal attack/release gain smoothing reduces musical-noise chirping.
                const double coeff = (targetGain > smoothGain[k]) ? 0.35 : 0.65;
                smoothGain[k] = coeff * smoothGain[k] + (1.0 - coeff) * targetGain;
                const double g = smoothGain[k];
                spec[k] *= g;
                if (k > 0 && k < numBins - 1) {
                    spec[fftSize - k] *= g;
                }
            }

            fftRadix2(spec, true);
            for (size_t i = 0; i < fftSize; ++i) {
                chAccum[start + i] += spec[i].real() * win[i];
                if (ch == 0) normAccum[start + i] += win[i] * win[i];
            }
        }

        for (size_t i = 0; i < nFrames; ++i) {
            const size_t pIdx = i + padLeft;
            const float val = (normAccum[pIdx] > 1e-6)
                ? static_cast<float>(chAccum[pIdx] / normAccum[pIdx])
                : 0.0f;
            out.samples[i * out.channels + ch] = sanitizeSample(val);
        }
    }

    std::vector<float> postF(nFrames, 0.0f);
    for (size_t i = 0; i < nFrames; ++i) {
        double sum = 0.0;
        for (uint32_t c = 0; c < out.channels; ++c) {
            sum += static_cast<double>(out.samples[i * out.channels + c]);
        }
        postF[i] = static_cast<float>(sum / static_cast<double>(out.channels));
    }

    res.estimatedInputNoiseFloorDb = estimateNoiseFloorFromSamples(preF, sr);
    res.estimatedOutputNoiseFloorDb = estimateNoiseFloorFromSamples(postF, sr);
    res.estimatedSnrImprovementDb = std::max(0.0f, res.estimatedInputNoiseFloorDb - res.estimatedOutputNoiseFloorDb);
    res.cleanedBuffer = std::move(out);
    res.ok = true;
    return res;
}

ClipAnalysisMetrics SpectralNoiseReducer::analyzeMetrics(
    const AudioBuffer& buffer,
    int64_t startSample,
    int64_t endSample
) {
    ClipAnalysisMetrics m;
    if (!buffer.isValid()) return m;

    const size_t nFrames = buffer.validFrameCount();
    const uint32_t sr = clampSampleRate(buffer.sampleRate);
    const size_t s0 = static_cast<size_t>(std::max<int64_t>(0, startSample));
    const size_t s1 = static_cast<size_t>(
        std::min<int64_t>(static_cast<int64_t>(nFrames), (endSample >= 0) ? endSample : static_cast<int64_t>(nFrames))
    );
    if (s1 <= s0) return m;

    float peak = 0.0f;
    double sqSum = 0.0;
    uint64_t clips = 0;
    std::vector<float> mono;
    mono.reserve(s1 - s0);

    for (size_t f = s0; f < s1; ++f) {
        double frameMono = 0.0;
        for (uint32_t c = 0; c < buffer.channels; ++c) {
            const float v = sanitizeSample(buffer.samples[f * buffer.channels + c]);
            const float av = std::abs(v);
            if (av > peak) peak = av;
            if (av >= 0.995f) ++clips;
            const double dv = std::clamp(static_cast<double>(v), -1e6, 1e6);
            sqSum += dv * dv;
            frameMono += dv;
        }
        mono.push_back(static_cast<float>(frameMono / static_cast<double>(buffer.channels)));
    }

    const size_t totalSamples = (s1 - s0) * buffer.channels;
    const float rms = static_cast<float>(std::sqrt(sqSum / static_cast<double>(totalSamples)));
    m.peakDb = linearToDb(peak);
    m.rmsDb = linearToDb(rms);
    m.clippingSamples = clips;
    m.estimatedNoiseFloorDb = estimateNoiseFloorFromSamples(mono, sr);

    const size_t win = std::max<size_t>(64, sr / 20);
    size_t silentWins = 0;
    size_t totalWins = 0;
    for (size_t off = 0; off < mono.size(); off += win) {
        const size_t end = std::min(mono.size(), off + win);
        double wSq = 0.0;
        for (size_t i = off; i < end; ++i) wSq += static_cast<double>(mono[i]) * mono[i];
        const float wRmsDb = linearToDb(static_cast<float>(std::sqrt(wSq / static_cast<double>(end - off))));
        if (wRmsDb < -55.0f) ++silentWins;
        ++totalWins;
    }
    m.silenceRatio = totalWins > 0 ? static_cast<float>(silentWins) / static_cast<float>(totalWins) : 0.0f;
    return m;
}

} // namespace vb
