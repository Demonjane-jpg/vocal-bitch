#include "vb/dsp/SpectralNoiseReducer.h"
#include "vb/core/Types.h"
#include "vb/dsp/BiquadFilter.h"

#include <algorithm>
#include <cmath>
#include <complex>
#include <vector>

namespace vb {

namespace {

void fftRadix2(std::vector<std::complex<double>>& data, bool inverse) {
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
                const std::complex<double> u = data[i + j];
                const std::complex<double> v = data[i + j + len / 2] * w;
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

std::vector<double> makeHannWindow(size_t n) {
    std::vector<double> win(n);
    for (size_t i = 0; i < n; ++i) {
        win[i] = 0.5 * (1.0 - std::cos(2.0 * static_cast<double>(kPi) * static_cast<double>(i) / static_cast<double>(n)));
    }
    return win;
}

float estimateNoiseFloorFromSamples(const std::vector<float>& monoSamples, uint32_t sampleRate) {
    if (monoSamples.empty()) return -120.0f;
    const size_t win = std::max<size_t>(64, sampleRate / 20); // 50 ms windows
    std::vector<float> rmsWindows;
    for (size_t off = 0; off < monoSamples.size(); off += win) {
        const size_t end = std::min(monoSamples.size(), off + win);
        double sq = 0.0;
        for (size_t i = off; i < end; ++i) sq += static_cast<double>(monoSamples[i]) * monoSamples[i];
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
    NoiseProfile prof;
    prof.sampleRate = buffer.sampleRate;
    prof.fftSize = fftSize;
    const size_t numBins = fftSize / 2 + 1;
    prof.magnitudeBins.assign(numBins, 0.0f);

    if (buffer.empty() || buffer.channels == 0) return prof;

    const int64_t s0 = std::max<int64_t>(0, startSample);
    const int64_t s1 = std::min<int64_t>(static_cast<int64_t>(buffer.frameCount), endSample > 0 ? endSample : static_cast<int64_t>(buffer.frameCount));
    if (s1 - s0 < static_cast<int64_t>(fftSize)) return prof;

    const size_t hop = fftSize / 2;
    const auto win = makeHannWindow(fftSize);
    std::vector<std::complex<double>> frame(fftSize);
    std::vector<double> sumMag(numBins, 0.0);
    size_t frameCount = 0;

    for (int64_t pos = s0; pos + static_cast<int64_t>(fftSize) <= s1; pos += static_cast<int64_t>(hop)) {
        for (size_t i = 0; i < fftSize; ++i) {
            const size_t idx = static_cast<size_t>(pos + static_cast<int64_t>(i));
            double mono = 0.0;
            for (uint32_t c = 0; c < buffer.channels; ++c) {
                mono += buffer.samples[idx * buffer.channels + c];
            }
            mono /= static_cast<double>(buffer.channels);
            frame[i] = std::complex<double>(mono * win[i], 0.0);
        }
        fftRadix2(frame, false);
        for (size_t k = 0; k < numBins; ++k) {
            sumMag[k] += std::abs(frame[k]);
        }
        frameCount++;
    }

    if (frameCount > 0) {
        for (size_t k = 0; k < numBins; ++k) {
            prof.magnitudeBins[k] = static_cast<float>(sumMag[k] / static_cast<double>(frameCount));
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
    if (input.empty() || input.channels == 0) return res;

    const size_t fftSize = profile.fftSize > 0 ? profile.fftSize : 1024;
    const size_t hop = fftSize / 2;
    const size_t numBins = fftSize / 2 + 1;
    const auto win = makeHannWindow(fftSize);
    const float alpha = std::clamp(strength, 0.0f, 1.0f) * 2.2f;
    const float floorGain = dbToLinear(std::clamp(floorDb, -60.0f, 0.0f));

    AudioBuffer working = input;
    if (removeDcAndRumble) {
        BiquadFilter rumble;
        rumble.prepare(working.sampleRate);
        rumble.configure(BiquadType::HighPass, 75.0, 0.0, 0.707);
        for (size_t f = 0; f < working.frameCount; ++f) {
            if (working.channels >= 2) {
                rumble.processStereo(working.samples[f * working.channels + 0], working.samples[f * working.channels + 1]);
            } else {
                working.samples[f] = rumble.processMono(working.samples[f]);
            }
        }
    }

    AudioBuffer out;
    out.sampleRate = working.sampleRate;
    out.channels = working.channels;
    out.frameCount = working.frameCount;
    out.samples.assign(working.samples.size(), 0.0f);

    std::vector<double> inMonoPre(working.frameCount);
    for (size_t i = 0; i < working.frameCount; ++i) {
        inMonoPre[i] = working.samples[i * working.channels];
    }

    // Pad by hop on each side so every real sample satisfies exact COLA overlap normalization
    const size_t pad = hop;
    const size_t paddedFrames = working.frameCount + pad * 2;
    std::vector<std::complex<double>> spec(fftSize);
    std::vector<double> normAccum(paddedFrames, 0.0);

    for (uint32_t ch = 0; ch < working.channels; ++ch) {
        std::vector<double> chAccum(paddedFrames, 0.0);
        if (ch == 0) std::fill(normAccum.begin(), normAccum.end(), 0.0);

        for (size_t start = 0; start + fftSize <= paddedFrames; start += hop) {
            for (size_t i = 0; i < fftSize; ++i) {
                const size_t pIdx = start + i;
                double sVal = 0.0;
                if (pIdx >= pad && (pIdx - pad) < working.frameCount) {
                    sVal = working.samples[(pIdx - pad) * working.channels + ch];
                }
                spec[i] = std::complex<double>(sVal * win[i], 0.0);
            }
            fftRadix2(spec, false);

            for (size_t k = 0; k < numBins; ++k) {
                const double mag = std::abs(spec[k]);
                const double noiseMag = (k < profile.magnitudeBins.size()) ? static_cast<double>(profile.magnitudeBins[k]) : 0.0;
                const double sigPow = mag * mag;
                const double noisePow = static_cast<double>(alpha) * noiseMag * noiseMag;
                double gain = 1.0;
                if (sigPow > 1e-18 && noisePow > 0.0) {
                    gain = std::max(static_cast<double>(floorGain), (sigPow - noisePow) / sigPow);
                } else if (noisePow > 0.0) {
                    gain = static_cast<double>(floorGain);
                }
                spec[k] *= gain;
                if (k > 0 && k < numBins - 1) {
                    spec[fftSize - k] *= gain;
                }
            }

            fftRadix2(spec, true);
            for (size_t i = 0; i < fftSize; ++i) {
                chAccum[start + i] += spec[i].real() * win[i];
                if (ch == 0) normAccum[start + i] += win[i] * win[i];
            }
        }

        for (size_t i = 0; i < working.frameCount; ++i) {
            const size_t pIdx = i + pad;
            const float val = (normAccum[pIdx] > 0.1)
                ? static_cast<float>(chAccum[pIdx] / normAccum[pIdx])
                : working.samples[i * working.channels + ch];
            out.samples[i * out.channels + ch] = sanitizeSample(val);
        }
    }

    std::vector<float> preF(working.frameCount);
    std::vector<float> postF(working.frameCount);
    for (size_t i = 0; i < working.frameCount; ++i) {
        preF[i] = static_cast<float>(inMonoPre[i]);
        postF[i] = out.samples[i * out.channels];
    }

    res.estimatedInputNoiseFloorDb = estimateNoiseFloorFromSamples(preF, working.sampleRate);
    res.estimatedOutputNoiseFloorDb = estimateNoiseFloorFromSamples(postF, out.sampleRate);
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
    if (buffer.empty() || buffer.channels == 0) return m;

    const size_t s0 = static_cast<size_t>(std::max<int64_t>(0, startSample));
    const size_t s1 = static_cast<size_t>(
        std::min<int64_t>(static_cast<int64_t>(buffer.frameCount), endSample > 0 ? endSample : static_cast<int64_t>(buffer.frameCount))
    );
    if (s1 <= s0) return m;

    float peak = 0.0f;
    double sqSum = 0.0;
    uint64_t clips = 0;
    std::vector<float> mono;
    mono.reserve(s1 - s0);

    for (size_t f = s0; f < s1; ++f) {
        float frameMono = 0.0f;
        for (uint32_t c = 0; c < buffer.channels; ++c) {
            const float v = buffer.samples[f * buffer.channels + c];
            const float av = std::abs(v);
            if (av > peak) peak = av;
            if (av >= 0.999f) clips++;
            sqSum += static_cast<double>(v) * v;
            frameMono += v;
        }
        mono.push_back(frameMono / static_cast<float>(buffer.channels));
    }

    const size_t totalSamples = (s1 - s0) * buffer.channels;
    const float rms = static_cast<float>(std::sqrt(sqSum / static_cast<double>(totalSamples)));
    m.peakDb = linearToDb(peak);
    m.rmsDb = linearToDb(rms);
    m.clippingSamples = clips;
    m.estimatedNoiseFloorDb = estimateNoiseFloorFromSamples(mono, buffer.sampleRate);

    // Silence ratio across 50 ms windows (< -55 dBFS)
    const size_t win = std::max<size_t>(64, buffer.sampleRate / 20);
    size_t silentWins = 0;
    size_t totalWins = 0;
    for (size_t off = 0; off < mono.size(); off += win) {
        const size_t end = std::min(mono.size(), off + win);
        double wSq = 0.0;
        for (size_t i = off; i < end; ++i) wSq += static_cast<double>(mono[i]) * mono[i];
        const float wRmsDb = linearToDb(static_cast<float>(std::sqrt(wSq / static_cast<double>(end - off))));
        if (wRmsDb < -55.0f) silentWins++;
        totalWins++;
    }
    m.silenceRatio = totalWins > 0 ? static_cast<float>(silentWins) / static_cast<float>(totalWins) : 0.0f;
    return m;
}

} // namespace vb
