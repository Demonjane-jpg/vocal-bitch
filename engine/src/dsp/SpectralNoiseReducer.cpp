#include "vb/dsp/SpectralNoiseReducer.h"
#include "vb/core/FftUtils.h"
#include "vb/core/Types.h"
#include "vb/dsp/BiquadFilter.h"

#include <algorithm>
#include <cmath>
#include <complex>
#include <numeric>
#include <vector>

namespace vb {

namespace {

size_t sanitizeFftSize(size_t requested) noexcept {
    if (requested < 64) return 2048;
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

NoiseProfile SpectralNoiseReducer::autoCaptureNoiseProfile(
    const AudioBuffer& buffer,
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
    if (nFrames < safeFft) return prof;

    const size_t hop = std::max<size_t>(1, safeFft / 2);
    struct FrameRef {
        size_t pos = 0;
        double energy = 0.0;
    };
    std::vector<FrameRef> refs;
    refs.reserve((nFrames - safeFft) / hop + 1);

    for (size_t pos = 0; pos + safeFft <= nFrames; pos += hop) {
        double e = 0.0;
        for (size_t i = 0; i < safeFft; ++i) {
            double m = 0.0;
            for (uint32_t c = 0; c < buffer.channels; ++c) {
                m += static_cast<double>(sanitizeSample(buffer.samples[(pos + i) * buffer.channels + c]));
            }
            m /= static_cast<double>(buffer.channels);
            e += m * m;
        }
        refs.push_back(FrameRef{ pos, e / static_cast<double>(safeFft) });
    }
    if (refs.empty()) return prof;

    // Exclude purely digital dead-zero padding frames (> -110 dBFS) when real room tone exists.
    std::vector<FrameRef> nonZero;
    nonZero.reserve(refs.size());
    for (const auto& r : refs) {
        if (r.energy > 1e-11) nonZero.push_back(r);
    }
    auto& pool = nonZero.size() >= 4 ? nonZero : refs;
    std::sort(pool.begin(), pool.end(), [](const FrameRef& a, const FrameRef& b) noexcept {
        return a.energy < b.energy;
    });

    // Guard against continuously sung recordings with zero pauses: cap profile selection to quietest 12%
    // and scale slightly conservative so vocal formants are never hollowed out.
    const size_t pickCount = std::clamp<size_t>(pool.size() * 12 / 100, 1, std::min<size_t>(pool.size(), 96));
    const double medianEnergy = pool[pool.size() / 2].energy;
    const double quietEnergy = pool[pickCount - 1].energy;
    const double pauseRatio = (medianEnergy > 1e-15) ? (quietEnergy / medianEnergy) : 1.0;
    // If even the quietest frames are within ~8 dB of median vocal energy, dampen estimate to avoid voice eating.
    const double conservativeScale = (pauseRatio > 0.16) ? 0.50 : 1.0;

    const auto win = makePeriodicHannWindow(safeFft);
    std::vector<std::complex<double>> frame(safeFft);
    std::vector<double> sumPow(numBins, 0.0);
    size_t count = 0;

    for (size_t idx = 0; idx < pickCount; ++idx) {
        const size_t pos = pool[idx].pos;
        for (uint32_t ch = 0; ch < buffer.channels; ++ch) {
            for (size_t i = 0; i < safeFft; ++i) {
                const double s = static_cast<double>(sanitizeSample(buffer.samples[(pos + i) * buffer.channels + ch]));
                frame[i] = std::complex<double>(s * win[i], 0.0);
            }
            fftRadix2(frame, false);
            for (size_t k = 0; k < numBins; ++k) {
                sumPow[k] += frame[k].real() * frame[k].real() + frame[k].imag() * frame[k].imag();
            }
            ++count;
        }
    }

    if (count > 0) {
        for (size_t k = 0; k < numBins; ++k) {
            prof.magnitudeBins[k] = static_cast<float>(
                std::sqrt(sumPow[k] / static_cast<double>(count)) * conservativeScale
            );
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
    const size_t fftSize = sanitizeFftSize(profile.fftSize > 0 ? profile.fftSize : 2048);
    // 75% overlap with periodic Hann window yields exact COLA sum(w^2) == 1.5 everywhere.
    const size_t hop = std::max<size_t>(1, fftSize / 4);
    const size_t numBins = fftSize / 2 + 1;
    const auto win = makePeriodicHannWindow(fftSize);
    const double safeStrength = static_cast<double>(clampFinite(strength, 0.0f, 1.0f, 0.65f));
    const double floorGain = static_cast<double>(dbToLinear(clampFinite(floorDb, -60.0f, 0.0f, -24.0f)));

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

    const size_t padLeft = fftSize - hop;
    const size_t rem = (padLeft + nFrames + fftSize) % hop;
    const size_t padRight = fftSize + ((hop - rem) % hop);
    const size_t paddedFrames = padLeft + nFrames + padRight;

    std::vector<std::complex<double>> spec(fftSize);
    std::vector<double> normAccum(paddedFrames, 0.0);
    std::vector<double> chAccum(paddedFrames, 0.0);
    std::vector<double> sigPowBuf(numBins, 0.0);
    std::vector<double> prevCleanPow(numBins, 0.0);
    std::vector<double> rawGain(numBins, 1.0);
    std::vector<double> freqSmoothGain(numBins, 1.0);
    std::vector<double> smoothGain(numBins, 1.0);

    // Ephraim-Malah decision-directed a priori SNR weight (eliminates isolated random chirps).
    constexpr double kAlphaDD = 0.92;
    const double overSub = 0.6 + 1.65 * safeStrength;

    for (uint32_t ch = 0; ch < working.channels; ++ch) {
        std::fill(chAccum.begin(), chAccum.end(), 0.0);
        if (ch == 0) std::fill(normAccum.begin(), normAccum.end(), 0.0);
        std::fill(prevCleanPow.begin(), prevCleanPow.end(), 0.0);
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
                sigPowBuf[k] = sigPow;

                const double noiseMag = noiseMagBins[k];
                const double baseNoisePow = noiseMag * noiseMag;
                if (baseNoisePow <= 1e-22 || safeStrength <= 1e-6) {
                    rawGain[k] = 1.0;
                    continue;
                }

                const double effNoisePow = baseNoisePow * overSub;
                const double postSnr = std::min(sigPow / effNoisePow, 1.0e6);
                const double prevSnr = std::min(prevCleanPow[k] / effNoisePow, 1.0e6);
                const double priorSnr = std::max(
                    1e-4,
                    kAlphaDD * prevSnr + (1.0 - kAlphaDD) * std::max(postSnr - 1.0, 0.0)
                );

                // Smooth MMSE-LSA-inspired parametric Wiener suppression curve.
                const double wiener = priorSnr / (priorSnr + 1.0);
                // Blend softly toward floorGain by safeStrength so partial strengths stay super natural.
                const double gClamped = std::max(floorGain, wiener);
                rawGain[k] = (1.0 - safeStrength) * 1.0 + safeStrength * gClamped;
            }

            // 3-bin frequency gain smoothing eliminates metallic "musical noise" sparkles between harmonics.
            freqSmoothGain[0] = rawGain[0];
            if (numBins > 1) freqSmoothGain[numBins - 1] = rawGain[numBins - 1];
            for (size_t k = 1; k + 1 < numBins; ++k) {
                freqSmoothGain[k] = 0.20 * rawGain[k - 1] + 0.60 * rawGain[k] + 0.20 * rawGain[k + 1];
            }

            for (size_t k = 0; k < numBins; ++k) {
                // Fast attack preserves consonant & breath transients; smooth release avoids chatter.
                const double target = freqSmoothGain[k];
                const double coeff = (target > smoothGain[k]) ? 0.25 : 0.72;
                smoothGain[k] = coeff * smoothGain[k] + (1.0 - coeff) * target;
                const double g = smoothGain[k];
                prevCleanPow[k] = (g * g) * sigPowBuf[k];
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
    std::vector<double> winRmsSq;
    for (size_t off = 0; off < mono.size(); off += win) {
        const size_t end = std::min(mono.size(), off + win);
        double wSq = 0.0;
        for (size_t i = off; i < end; ++i) wSq += static_cast<double>(mono[i]) * mono[i];
        const double meanSq = wSq / static_cast<double>(end - off);
        winRmsSq.push_back(meanSq);
        const float wRmsDb = linearToDb(static_cast<float>(std::sqrt(meanSq)));
        if (wRmsDb < -55.0f) ++silentWins;
        ++totalWins;
    }
    m.silenceRatio = totalWins > 0 ? static_cast<float>(silentWins) / static_cast<float>(totalWins) : 0.0f;

    // Active RMS = RMS across the loudest 40% of 50 ms windows (robust even on takes with long silent gaps).
    if (!winRmsSq.empty()) {
        std::sort(winRmsSq.begin(), winRmsSq.end());
        const size_t startActive = (winRmsSq.size() * 60) / 100;
        double activeSum = 0.0;
        size_t activeN = 0;
        for (size_t i = startActive; i < winRmsSq.size(); ++i) {
            activeSum += winRmsSq[i];
            ++activeN;
        }
        m.activeRmsDb = (activeN > 0)
            ? linearToDb(static_cast<float>(std::sqrt(activeSum / static_cast<double>(activeN))))
            : m.rmsDb;
    } else {
        m.activeRmsDb = m.rmsDb;
    }

    // Spectral band ratios & effective bandwidth rolloff (catches 16 kHz narrowband headset mics!).
    constexpr size_t kSpecFft = 2048;
    if (mono.size() >= kSpecFft) {
        const size_t numBins = kSpecFft / 2 + 1;
        const auto hWin = makePeriodicHannWindow(kSpecFft);
        std::vector<std::complex<double>> spec(kSpecFft);
        std::vector<double> avgPow(numBins, 0.0);
        const size_t maxFrames = 64;
        const size_t step = std::max<size_t>(kSpecFft / 2, (mono.size() - kSpecFft) / maxFrames);
        size_t count = 0;
        for (size_t off = 0; off + kSpecFft <= mono.size(); off += step) {
            for (size_t i = 0; i < kSpecFft; ++i) {
                spec[i] = std::complex<double>(static_cast<double>(mono[off + i]) * hWin[i], 0.0);
            }
            fftRadix2(spec, false);
            for (size_t k = 0; k < numBins; ++k) {
                avgPow[k] += spec[k].real() * spec[k].real() + spec[k].imag() * spec[k].imag();
            }
            ++count;
        }
        if (count > 0) {
            double totalVoicePow = 0.0;
            double mudPow = 0.0;
            double presPow = 0.0;
            double airPow = 0.0;
            double peakBinPow = 0.0;
            const double hzPerBin = static_cast<double>(sr) / static_cast<double>(kSpecFft);
            for (size_t k = 1; k < numBins; ++k) {
                const double p = avgPow[k] / static_cast<double>(count);
                avgPow[k] = p;
                const double hz = static_cast<double>(k) * hzPerBin;
                if (hz >= 80.0 && hz <= 20000.0) {
                    totalVoicePow += p;
                    if (p > peakBinPow) peakBinPow = p;
                }
                if (hz >= 80.0 && hz < 300.0) mudPow += p;
                else if (hz >= 2500.0 && hz < 7000.0) presPow += p;
                else if (hz >= 8000.0 && hz <= 20000.0) airPow += p;
            }
            if (totalVoicePow > 1e-20) {
                m.mudEnergyRatio = static_cast<float>(mudPow / totalVoicePow);
                m.presenceEnergyRatio = static_cast<float>(presPow / totalVoicePow);
                m.airEnergyRatio = static_cast<float>(airPow / totalVoicePow);
            }
            // Highest frequency whose spectral power stays within 65 dB of peak voice bin.
            const double bwThresh = peakBinPow * 3.16227766e-7; // -65 dB
            float bwHz = 0.0f;
            if (peakBinPow > 1e-18) {
                for (size_t k = numBins - 1; k >= 1; --k) {
                    if (avgPow[k] >= bwThresh) {
                        bwHz = static_cast<float>(static_cast<double>(k) * hzPerBin);
                        break;
                    }
                }
            }
            m.detectedBandwidthHz = bwHz;
        }
    }
    return m;
}

} // namespace vb
