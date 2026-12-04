#include "vb/pitch/VocalPitchProcessor.h"
#include "vb/core/Types.h"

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

double wrapPhase(double p) noexcept {
    constexpr double kTwoPi = 2.0 * static_cast<double>(kPi);
    p = std::fmod(p + static_cast<double>(kPi), kTwoPi);
    if (p < 0.0) p += kTwoPi;
    return p - static_cast<double>(kPi);
}

std::vector<double> makeHann(size_t n) {
    std::vector<double> w(n);
    for (size_t i = 0; i < n; ++i) {
        w[i] = 0.5 * (1.0 - std::cos(2.0 * static_cast<double>(kPi) * static_cast<double>(i) / static_cast<double>(n)));
    }
    return w;
}

// Compute smooth spectral formant envelope via cepstral low-quefrency liftering
void computeFormantEnvelope(
    const std::vector<double>& mag,
    size_t fftSize,
    std::vector<double>& envOut,
    std::vector<std::complex<double>>& cepScratch
) {
    const size_t numBins = fftSize / 2 + 1;
    cepScratch.resize(fftSize);
    for (size_t k = 0; k < numBins; ++k) {
        const double lm = std::log(std::max(1e-6, mag[k]));
        cepScratch[k] = std::complex<double>(lm, 0.0);
        if (k > 0 && k < numBins - 1) {
            cepScratch[fftSize - k] = std::complex<double>(lm, 0.0);
        }
    }
    fftRadix2(cepScratch, true);

    // Keep low quefrency coefficients (<= 36 @ 2048 FFT captures vocal tract formants cleanly)
    constexpr size_t kCutoff = 36;
    for (size_t q = kCutoff + 1; q < fftSize - kCutoff; ++q) {
        cepScratch[q] = std::complex<double>(0.0, 0.0);
    }
    cepScratch[kCutoff] *= 0.5;
    cepScratch[fftSize - kCutoff] *= 0.5;

    fftRadix2(cepScratch, false);
    envOut.resize(numBins);
    for (size_t k = 0; k < numBins; ++k) {
        envOut[k] = std::exp(std::clamp(cepScratch[k].real(), -14.0, 14.0));
    }
}

} // namespace

float VocalPitchProcessor::snapMidiToScale(float midiNote, int keyRoot, uint16_t scaleMask) noexcept {
    if (scaleMask == 0 || (scaleMask & 0x0FFF) == 0) {
        return std::round(midiNote);
    }
    const int baseOct = static_cast<int>(std::floor(midiNote / 12.0f)) - 1;
    float bestMidi = std::round(midiNote);
    float bestDist = 999.0f;

    for (int oct = baseOct - 1; oct <= baseOct + 2; ++oct) {
        for (int deg = 0; deg < 12; ++deg) {
            if ((scaleMask & (1u << deg)) == 0) continue;
            const float candidate = static_cast<float>(oct * 12 + keyRoot + deg);
            const float dist = std::abs(candidate - midiNote);
            if (dist < bestDist) {
                bestDist = dist;
                bestMidi = candidate;
            }
        }
    }
    return bestMidi;
}

AudioBuffer VocalPitchProcessor::renderWithRatioCurves(
    const AudioBuffer& input,
    const std::vector<float>& pitchRatios,
    const std::vector<float>& formantRatios,
    size_t hopSize,
    size_t fftSize
) {
    AudioBuffer out;
    out.sampleRate = input.sampleRate;
    out.channels = input.channels;
    out.frameCount = input.frameCount;
    if (input.empty() || input.channels == 0) return out;

    const size_t numBins = fftSize / 2 + 1;
    const auto win = makeHann(fftSize);
    const size_t pad = fftSize / 2;
    const size_t paddedFrames = input.frameCount + pad * 2;
    const double binStepRad = 2.0 * static_cast<double>(kPi) / static_cast<double>(fftSize);
    const double expectedPhaseAdv = binStepRad * static_cast<double>(hopSize);

    out.samples.assign(input.frameCount * input.channels, 0.0f);

    std::vector<std::complex<double>> spec(fftSize);
    std::vector<std::complex<double>> cepScratch(fftSize);
    std::vector<double> mag(numBins);
    std::vector<double> inPhase(numBins);
    std::vector<double> prevInPhase(numBins);
    std::vector<double> trueFreq(numBins);
    std::vector<double> env(numBins);
    std::vector<double> fine(numBins);
    std::vector<double> synthPhase(numBins);
    std::vector<double> outMag(numBins);
    std::vector<double> outPhase(numBins);
    std::vector<int> nearestPeak(numBins);
    std::vector<double> normAccum(paddedFrames, 0.0);

    for (uint32_t ch = 0; ch < input.channels; ++ch) {
        std::vector<double> chAccum(paddedFrames, 0.0);
        std::fill(prevInPhase.begin(), prevInPhase.end(), 0.0);
        std::fill(synthPhase.begin(), synthPhase.end(), 0.0);
        if (ch == 0) std::fill(normAccum.begin(), normAccum.end(), 0.0);

        size_t hopIdx = 0;
        for (size_t start = 0; start + fftSize <= paddedFrames; start += hopSize) {
            for (size_t i = 0; i < fftSize; ++i) {
                const size_t pIdx = start + i;
                double sVal = 0.0;
                if (pIdx >= pad && (pIdx - pad) < input.frameCount) {
                    sVal = input.samples[(pIdx - pad) * input.channels + ch];
                }
                spec[i] = std::complex<double>(sVal * win[i], 0.0);
            }
            fftRadix2(spec, false);

            for (size_t k = 0; k < numBins; ++k) {
                mag[k] = std::abs(spec[k]);
                inPhase[k] = std::arg(spec[k]);
                const double dPhi = wrapPhase(inPhase[k] - prevInPhase[k] - static_cast<double>(k) * expectedPhaseAdv);
                trueFreq[k] = static_cast<double>(k) * binStepRad + dPhi / static_cast<double>(hopSize);
                prevInPhase[k] = inPhase[k];
            }

            const size_t rIdx = std::min(hopIdx, pitchRatios.empty() ? size_t{0} : pitchRatios.size() - 1);
            const double pRatio = pitchRatios.empty() ? 1.0 : std::clamp<double>(pitchRatios[rIdx], 0.25, 4.0);
            const double fRatio = (rIdx < formantRatios.size()) ? std::clamp<double>(formantRatios[rIdx], 0.5, 2.0) : 1.0;

            if (std::abs(pRatio - 1.0) < 1e-4 && std::abs(fRatio - 1.0) < 1e-4) {
                for (size_t m = 0; m < numBins; ++m) {
                    outMag[m] = mag[m];
                    outPhase[m] = inPhase[m];
                    synthPhase[m] = inPhase[m];
                }
            } else {
                computeFormantEnvelope(mag, fftSize, env, cepScratch);
                for (size_t k = 0; k < numBins; ++k) {
                    fine[k] = mag[k] / std::max(1e-6, env[k]);
                }

                // Identify local magnitude peaks for identity phase locking
                std::vector<size_t> peaks;
                for (size_t k = 1; k + 1 < numBins; ++k) {
                    if (mag[k] >= mag[k - 1] && mag[k] >= mag[k + 1] && mag[k] > 1e-7) {
                        peaks.push_back(k);
                    }
                }
                if (peaks.empty()) peaks.push_back(0);

                size_t pCursor = 0;
                for (size_t k = 0; k < numBins; ++k) {
                    while (pCursor + 1 < peaks.size() &&
                           std::abs(static_cast<long>(peaks[pCursor + 1]) - static_cast<long>(k)) <
                           std::abs(static_cast<long>(peaks[pCursor]) - static_cast<long>(k))) {
                        pCursor++;
                    }
                    nearestPeak[k] = static_cast<int>(peaks[pCursor]);
                }

                for (size_t m = 0; m < numBins; ++m) {
                    const double srcF = static_cast<double>(m) / pRatio;
                    if (srcF >= static_cast<double>(numBins - 1)) {
                        outMag[m] = 0.0;
                        outPhase[m] = 0.0;
                        continue;
                    }
                    const size_t k0 = static_cast<size_t>(srcF);
                    const double frac = srcF - static_cast<double>(k0);
                    const double fineInterp = fine[k0] * (1.0 - frac) + fine[k0 + 1] * frac;

                    const double envSrc = static_cast<double>(m) / fRatio;
                    double targetEnv = 0.0;
                    if (envSrc < static_cast<double>(numBins - 1)) {
                        const size_t e0 = static_cast<size_t>(envSrc);
                        const double eFrac = envSrc - static_cast<double>(e0);
                        targetEnv = env[e0] * (1.0 - eFrac) + env[e0 + 1] * eFrac;
                    }

                    outMag[m] = fineInterp * targetEnv;

                    const size_t srcNearest = std::min(numBins - 1, static_cast<size_t>(std::llround(srcF)));
                    const size_t peakK = static_cast<size_t>(nearestPeak[srcNearest]);
                    const double shiftedOmega = trueFreq[peakK] * pRatio;
                    if (hopIdx == 0) {
                        synthPhase[m] = inPhase[srcNearest];
                    } else {
                        synthPhase[m] = wrapPhase(synthPhase[m] + shiftedOmega * static_cast<double>(hopSize));
                    }
                    outPhase[m] = synthPhase[m];
                }
            }

            for (size_t m = 0; m < numBins; ++m) {
                spec[m] = std::polar(outMag[m], outPhase[m]);
                if (m > 0 && m < numBins - 1) {
                    spec[fftSize - m] = std::conj(spec[m]);
                }
            }
            spec[0] = std::complex<double>(outMag[0], 0.0);
            spec[numBins - 1] = std::complex<double>(outMag[numBins - 1], 0.0);

            fftRadix2(spec, true);
            for (size_t i = 0; i < fftSize; ++i) {
                chAccum[start + i] += spec[i].real() * win[i];
                if (ch == 0) normAccum[start + i] += win[i] * win[i];
            }
            hopIdx++;
        }

        for (size_t i = 0; i < input.frameCount; ++i) {
            const size_t pIdx = i + pad;
            const float val = (normAccum[pIdx] > 0.1)
                ? static_cast<float>(chAccum[pIdx] / normAccum[pIdx])
                : input.samples[i * input.channels + ch];
            out.samples[i * out.channels + ch] = sanitizeSample(val);
        }
    }

    return out;
}

AudioBuffer VocalPitchProcessor::renderPitchCorrected(
    const AudioBuffer& input,
    const PitchAnalysisResult& analysis,
    const PitchCorrectionConfig& cfg
) {
    if (input.empty() || analysis.frames.empty()) {
        return input;
    }

    constexpr size_t kHop = 256;
    constexpr size_t kFft = 2048;
    const size_t numHops = (input.frameCount + kHop - 1) / kHop + 4;
    std::vector<float> pitchRatios(numHops, 1.0f);
    std::vector<float> formantRatios(numHops, std::pow(2.0f, cfg.formantShiftSemitones / 12.0f));

    const float hopMs = (static_cast<float>(kHop) / static_cast<float>(std::max<uint32_t>(1, input.sampleRate))) * 1000.0f;
    const float retuneAlpha = (cfg.retuneSpeedMs <= 0.5f)
        ? 1.0f
        : std::clamp(hopMs / (cfg.retuneSpeedMs + hopMs), 0.02f, 1.0f);

    float smoothedRatio = 1.0f;
    const float strength = std::clamp(cfg.strength, 0.0f, 1.0f);
    const float humanize = std::clamp(cfg.humanize, 0.0f, 1.0f);
    const float vibScale = std::clamp(cfg.vibratoScale, 0.0f, 2.0f);

    for (size_t h = 0; h < numHops; ++h) {
        const int64_t samplePos = static_cast<int64_t>(h * kHop);
        // Find matching analysis frame
        const size_t fIdx = std::min(
            analysis.frames.size() - 1,
            static_cast<size_t>(samplePos / std::max<uint32_t>(1, analysis.hopSamples))
        );
        const PitchFrame& pf = analysis.frames[fIdx];

        if (!pf.voiced || pf.confidence < cfg.unvoicedConfidenceThreshold) {
            smoothedRatio = smoothedRatio * 0.85f + 1.0f * 0.15f;
            pitchRatios[h] = smoothedRatio;
            continue;
        }

        // Check if sample belongs to a detected note with manual overrides
        const DetectedNote* activeNote = nullptr;
        const NoteEditOverride* activeEdit = nullptr;
        for (const auto& n : analysis.notes) {
            if (samplePos >= n.startSample && samplePos <= n.endSample) {
                activeNote = &n;
                for (const auto& ed : cfg.noteEdits) {
                    if (ed.noteId == n.id) {
                        activeEdit = &ed;
                        break;
                    }
                }
                break;
            }
        }

        if (activeEdit && activeEdit->bypass) {
            smoothedRatio = smoothedRatio * 0.8f + 1.0f * 0.2f;
            pitchRatios[h] = smoothedRatio;
            continue;
        }

        float targetMidi = snapMidiToScale(pf.midiNote, cfg.keyRoot, cfg.scaleMask);
        if (activeNote) {
            const float snappedCenter = snapMidiToScale(activeNote->meanMidiNote, cfg.keyRoot, cfg.scaleMask);
            const float devFromCenter = pf.midiNote - activeNote->meanMidiNote;
            const float localVib = activeEdit ? activeEdit->vibratoDepthScale : vibScale;
            targetMidi = snappedCenter + devFromCenter * localVib;
            if (activeEdit) {
                targetMidi += activeEdit->pitchShiftSemitones + activeEdit->fineCents * 0.01f;
                formantRatios[h] = std::pow(2.0f, (cfg.formantShiftSemitones + activeEdit->formantShiftSemitones) / 12.0f);
            }
        }

        // Apply humanize deadzone tolerance (up to ~18 cents natural variation) and strength
        const float diffMidi = targetMidi - pf.midiNote;
        const float toleranceMidi = humanize * 0.18f;
        float effectiveShift = 0.0f;
        if (std::abs(diffMidi) > toleranceMidi) {
            const float excess = diffMidi - std::copysign(toleranceMidi, diffMidi);
            effectiveShift = excess * strength;
        }
        // Always honor explicit manual note shifts directly
        if (activeEdit && (std::abs(activeEdit->pitchShiftSemitones) > 0.01f || std::abs(activeEdit->fineCents) > 0.1f)) {
            effectiveShift = targetMidi - pf.midiNote;
        }

        const float desiredRatio = std::pow(2.0f, effectiveShift / 12.0f);
        smoothedRatio = smoothedRatio + retuneAlpha * (desiredRatio - smoothedRatio);
        pitchRatios[h] = smoothedRatio;

        if (!cfg.preserveFormants) {
            formantRatios[h] *= pitchRatios[h];
        }
    }

    return renderWithRatioCurves(input, pitchRatios, formantRatios, kHop, kFft);
}

} // namespace vb
