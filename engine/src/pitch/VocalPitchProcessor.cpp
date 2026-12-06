#include "vb/pitch/VocalPitchProcessor.h"
#include "vb/core/FftUtils.h"
#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>
#include <complex>
#include <vector>

namespace vb {

namespace {

size_t sanitizePvFftSize(size_t requested) noexcept {
    if (requested < 64) return 2048;
    if (requested > 16384) return 16384;
    if (isPowerOfTwo(requested)) return requested;
    size_t p = 64;
    while (p < requested && p < 16384) p <<= 1;
    return p;
}

std::vector<double> makePeriodicHann(size_t n) {
    std::vector<double> w(n);
    const double step = 2.0 * kPiD / static_cast<double>(n);
    for (size_t i = 0; i < n; ++i) {
        w[i] = 0.5 * (1.0 - std::cos(step * static_cast<double>(i)));
    }
    return w;
}

// Compute smooth spectral formant envelope via SR-scaled cosine-tapered cepstral low-quefrency liftering.
void computeFormantEnvelope(
    const std::vector<double>& mag,
    size_t fftSize,
    uint32_t sampleRate,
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

    // 0.75 ms quefrency cutoff scales properly with sampleRate and stays strictly < fftSize/2 (no OOB on small FFTs).
    const size_t maxCutoff = (fftSize / 2 > 2) ? (fftSize / 2 - 1) : 1;
    const size_t rawCutoff = static_cast<size_t>(std::llround(0.00075 * static_cast<double>(sampleRate)));
    const size_t cutoff = std::clamp<size_t>(rawCutoff, std::min<size_t>(4, maxCutoff), maxCutoff);
    const size_t taper = std::min<size_t>(4, cutoff);
    const size_t taperStart = cutoff - taper;

    for (size_t q = cutoff + 1; q < fftSize - cutoff; ++q) {
        cepScratch[q] = std::complex<double>(0.0, 0.0);
    }
    for (size_t q = taperStart; q <= cutoff; ++q) {
        const double u = (taper > 0)
            ? static_cast<double>(q - taperStart) / static_cast<double>(taper + 1)
            : 0.5;
        const double w = 0.5 * (1.0 + std::cos(kPiD * u));
        cepScratch[q] *= w;
        if (q > 0 && fftSize - q != q) {
            cepScratch[fftSize - q] *= w;
        }
    }

    fftRadix2(cepScratch, false);
    envOut.resize(numBins);
    for (size_t k = 0; k < numBins; ++k) {
        const double r = std::isfinite(cepScratch[k].real()) ? std::clamp(cepScratch[k].real(), -14.0, 14.0) : 0.0;
        envOut[k] = std::exp(r);
    }
}

} // namespace

float VocalPitchProcessor::snapMidiToScale(float midiNote, int keyRoot, uint16_t scaleMask) noexcept {
    if (!std::isfinite(midiNote)) return 60.0f;
    if (scaleMask == 0 || (scaleMask & 0x0FFF) == 0) {
        return std::round(midiNote);
    }
    const int normRoot = ((keyRoot % 12) + 12) % 12;
    const int baseOct = static_cast<int>(std::floor(midiNote / 12.0f)) - 1;
    float bestMidi = std::round(midiNote);
    float bestDist = 999.0f;

    for (int oct = baseOct - 1; oct <= baseOct + 2; ++oct) {
        for (int deg = 0; deg < 12; ++deg) {
            if ((scaleMask & (1u << deg)) == 0) continue;
            const float candidate = static_cast<float>(oct * 12 + normRoot + deg);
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
    const uint32_t sr = clampSampleRate(input.sampleRate);
    out.sampleRate = sr;
    out.channels = input.channels;
    if (!input.isValid()) return out;

    const size_t nFrames = input.validFrameCount();
    out.frameCount = nFrames;
    out.samples.assign(nFrames * input.channels, 0.0f);

    const size_t safeFft = sanitizePvFftSize(fftSize);
    const size_t safeHop = std::clamp<size_t>(hopSize == 0 ? 256u : hopSize, 1u, std::max<size_t>(1u, safeFft / 2));
    const size_t numBins = safeFft / 2 + 1;
    const auto win = makePeriodicHann(safeFft);

    // Full left & hop-aligned right padding guarantees every real sample has complete COLA overlap.
    const size_t padLeft = safeFft - safeHop;
    const size_t rem = (padLeft + nFrames + safeFft) % safeHop;
    const size_t padRight = safeFft + ((safeHop - rem) % safeHop);
    const size_t paddedFrames = padLeft + nFrames + padRight;
    const double binStepRad = 2.0 * kPiD / static_cast<double>(safeFft);
    const double expectedPhaseAdv = binStepRad * static_cast<double>(safeHop);

    std::vector<std::complex<double>> spec(safeFft);
    std::vector<std::complex<double>> cepScratch(safeFft);
    std::vector<double> mag(numBins);
    std::vector<double> inPhase(numBins);
    std::vector<double> prevInPhase(numBins);
    std::vector<double> trueFreq(numBins);
    std::vector<double> env(numBins);
    std::vector<double> fine(numBins);
    std::vector<double> synthPhase(numBins);
    std::vector<double> peakSynthPhase(numBins);
    std::vector<uint8_t> peakPhaseReady(numBins);
    // Continuous peak-tracking state across hops (prevents integer-bin rounding phase jumps during vibrato!).
    struct TrackedPeak {
        double srcBin = 0.0;
        double shiftedOmega = 0.0;
        double synthPhase = 0.0;
    };
    std::vector<TrackedPeak> prevTrackedPeaks;
    std::vector<TrackedPeak> curTrackedPeaks;
    prevTrackedPeaks.reserve(numBins / 2);
    curTrackedPeaks.reserve(numBins / 2);
    double prevFrameEnergy = 0.0;
    std::vector<double> outMag(numBins);
    std::vector<double> outPhase(numBins);
    std::vector<size_t> nearestPeak(numBins);
    std::vector<size_t> peaks;
    peaks.reserve(numBins / 2);
    std::vector<double> normAccum(paddedFrames, 0.0);
    std::vector<double> chAccum(paddedFrames, 0.0);

    const double hzPerBin = static_cast<double>(sr) / static_cast<double>(safeFft);

    for (uint32_t ch = 0; ch < input.channels; ++ch) {
        std::fill(chAccum.begin(), chAccum.end(), 0.0);
        std::fill(prevInPhase.begin(), prevInPhase.end(), 0.0);
        std::fill(synthPhase.begin(), synthPhase.end(), 0.0);
        prevTrackedPeaks.clear();
        prevFrameEnergy = 0.0;
        if (ch == 0) std::fill(normAccum.begin(), normAccum.end(), 0.0);

        size_t hopIdx = 0;
        for (size_t start = 0; start + safeFft <= paddedFrames; start += safeHop) {
            for (size_t i = 0; i < safeFft; ++i) {
                const size_t pIdx = start + i;
                double sVal = 0.0;
                if (pIdx >= padLeft && (pIdx - padLeft) < nFrames) {
                    sVal = static_cast<double>(sanitizeSample(input.samples[(pIdx - padLeft) * input.channels + ch]));
                }
                spec[i] = std::complex<double>(sVal * win[i], 0.0);
            }
            fftRadix2(spec, false);

            const double dcSign = (spec[0].real() < 0.0) ? -1.0 : 1.0;
            const double nyqSign = (spec[numBins - 1].real() < 0.0) ? -1.0 : 1.0;

            double frameEnergy = 0.0;
            double hfEnergy = 0.0;
            for (size_t k = 0; k < numBins; ++k) {
                mag[k] = std::abs(spec[k]);
                const double p = mag[k] * mag[k];
                frameEnergy += p;
                if (static_cast<double>(k) * hzPerBin >= 4500.0) hfEnergy += p;
                inPhase[k] = std::arg(spec[k]);
                const double dPhi = wrapPhase(inPhase[k] - prevInPhase[k] - static_cast<double>(k) * expectedPhaseAdv);
                trueFreq[k] = static_cast<double>(k) * binStepRad + dPhi / static_cast<double>(safeHop);
                prevInPhase[k] = inPhase[k];
            }

            // Map window center relative to original frame 0 into pitchRatios/formantRatios curve.
            const size_t centerPadded = start + safeFft / 2;
            const size_t sampleCenter = (centerPadded >= padLeft) ? (centerPadded - padLeft) : 0;
            const size_t curveHop = sampleCenter / safeHop;

            double pRatio = 1.0;
            if (!pitchRatios.empty()) {
                const size_t pIdx = std::min(curveHop, pitchRatios.size() - 1);
                pRatio = clampFiniteD(static_cast<double>(pitchRatios[pIdx]), 0.25, 4.0, 1.0);
            }
            double fRatio = 1.0;
            if (!formantRatios.empty()) {
                const size_t fIdx = std::min(curveHop, formantRatios.size() - 1);
                fRatio = clampFiniteD(static_cast<double>(formantRatios[fIdx]), 0.5, 2.0, 1.0);
            }

            // Detect sharp vocal consonant transients / pure sibilant breaths for natural phase reset.
            const bool isSubtleTune = std::abs(pRatio - 1.0) < 0.22;
            const bool isTransient = (hopIdx > 0 && frameEnergy > 1e-8 && prevFrameEnergy > 1e-10 && frameEnergy > prevFrameEnergy * 6.5);
            const bool isUnvoicedSibilant = isSubtleTune && (frameEnergy > 1e-9) && ((hfEnergy / frameEnergy) > 0.72);
            prevFrameEnergy = frameEnergy;

            if ((std::abs(pRatio - 1.0) < 1e-4 && std::abs(fRatio - 1.0) < 1e-4) || isUnvoicedSibilant) {
                for (size_t m = 0; m < numBins; ++m) {
                    outMag[m] = mag[m];
                    outPhase[m] = inPhase[m];
                    synthPhase[m] = inPhase[m];
                }
                prevTrackedPeaks.clear();
            } else {
                computeFormantEnvelope(mag, safeFft, sr, env, cepScratch);
                // Noise-floor regularization stops silent >8 kHz narrowband mic bins from dividing by ~0.
                double maxEnv = 0.0;
                for (size_t k = 0; k < numBins; ++k) {
                    if (env[k] > maxEnv) maxEnv = env[k];
                }
                const double envFloor = std::max(1e-6, maxEnv * 1e-4);
                for (size_t k = 0; k < numBins; ++k) {
                    fine[k] = mag[k] / std::max(envFloor, env[k]);
                }

                // Identify local magnitude peaks for continuous-phase Identity Phase Locking (IPL).
                peaks.clear();
                const double peakMagFloor = std::max(1e-7, maxEnv * 1e-5);
                for (size_t k = 1; k + 1 < numBins; ++k) {
                    if (mag[k] >= mag[k - 1] && mag[k] >= mag[k + 1] && mag[k] > peakMagFloor) {
                        peaks.push_back(k);
                    }
                }
                if (peaks.empty()) peaks.push_back(0);

                size_t pCursor = 0;
                for (size_t k = 0; k < numBins; ++k) {
                    while (pCursor + 1 < peaks.size()) {
                        const size_t dNext = (peaks[pCursor + 1] > k) ? (peaks[pCursor + 1] - k) : (k - peaks[pCursor + 1]);
                        const size_t dCur = (peaks[pCursor] > k) ? (peaks[pCursor] - k) : (k - peaks[pCursor]);
                        if (dNext < dCur) {
                            ++pCursor;
                        } else {
                            break;
                        }
                    }
                    nearestPeak[k] = peaks[pCursor];
                }

                // Advance synthesis phase by tracking matched previous-frame spectral peaks (trapezoidal integration).
                std::fill(peakPhaseReady.begin(), peakPhaseReady.end(), uint8_t{0});
                curTrackedPeaks.clear();
                size_t prevIdx = 0;
                for (size_t pk : peaks) {
                    const double mPeakF = static_cast<double>(pk) * pRatio;
                    if (!(mPeakF >= 0.0 && mPeakF < static_cast<double>(numBins))) continue;
                    const double shiftedOmega = trueFreq[pk] * pRatio;
                    double nextPh = inPhase[pk];

                    if (hopIdx > 0 && !isTransient && !prevTrackedPeaks.empty()) {
                        while (prevIdx + 1 < prevTrackedPeaks.size() &&
                               std::abs(prevTrackedPeaks[prevIdx + 1].srcBin - static_cast<double>(pk)) <
                               std::abs(prevTrackedPeaks[prevIdx].srcBin - static_cast<double>(pk))) {
                            ++prevIdx;
                        }
                        const auto& cand = prevTrackedPeaks[prevIdx];
                        if (std::abs(cand.srcBin - static_cast<double>(pk)) <= 3.5) {
                            const double avgOmega = 0.5 * (cand.shiftedOmega + shiftedOmega);
                            nextPh = wrapPhase(cand.synthPhase + avgOmega * static_cast<double>(safeHop));
                        } else {
                            const size_t mPeak = std::min(numBins - 1, static_cast<size_t>(std::llround(mPeakF)));
                            nextPh = wrapPhase(synthPhase[mPeak] + shiftedOmega * static_cast<double>(safeHop));
                        }
                    }

                    peakSynthPhase[pk] = nextPh;
                    peakPhaseReady[pk] = 1;
                    curTrackedPeaks.push_back(TrackedPeak{ static_cast<double>(pk), shiftedOmega, nextPh });
                }
                prevTrackedPeaks.swap(curTrackedPeaks);

                const bool preserveAirBand = (std::abs(pRatio - 1.0) < 0.14 && std::abs(fRatio - 1.0) < 0.05);

                for (size_t m = 0; m < numBins; ++m) {
                    // For subtle vocal tuning, pass natural >8 kHz breath/air untouched so consonants stay crisp.
                    if (preserveAirBand && static_cast<double>(m) * hzPerBin > 8000.0) {
                        outMag[m] = mag[m];
                        outPhase[m] = inPhase[m];
                        synthPhase[m] = inPhase[m];
                        continue;
                    }
                    const double srcF = static_cast<double>(m) / pRatio;
                    if (!(srcF >= 0.0 && srcF < static_cast<double>(numBins - 1))) {
                        outMag[m] = 0.0;
                        outPhase[m] = 0.0;
                        synthPhase[m] = 0.0;
                        continue;
                    }
                    const size_t k0 = static_cast<size_t>(srcF);
                    const double frac = srcF - static_cast<double>(k0);
                    double fineInterp = fine[k0] * (1.0 - frac) + fine[k0 + 1] * frac;
                    if (pRatio < 0.75 && k0 > 0 && k0 + 2 < numBins) {
                        fineInterp = std::max(fineInterp, 0.5 * (fine[k0] + fine[k0 + 1]));
                    }

                    const double envSrc = static_cast<double>(m) / fRatio;
                    double targetEnv = 0.0;
                    if (envSrc >= 0.0 && envSrc < static_cast<double>(numBins - 1)) {
                        const size_t e0 = static_cast<size_t>(envSrc);
                        const double eFrac = envSrc - static_cast<double>(e0);
                        targetEnv = env[e0] * (1.0 - eFrac) + env[e0 + 1] * eFrac;
                    }

                    outMag[m] = fineInterp * targetEnv;

                    const size_t srcNearest = std::min(numBins - 1, static_cast<size_t>(std::llround(srcF)));
                    const size_t peakK = nearestPeak[srcNearest];
                    if (peakPhaseReady[peakK]) {
                        const int64_t relBin = static_cast<int64_t>(m) - static_cast<int64_t>(std::llround(static_cast<double>(peakK) * pRatio));
                        const int64_t refSrc = std::clamp<int64_t>(
                            static_cast<int64_t>(peakK) + relBin,
                            0,
                            static_cast<int64_t>(numBins - 1)
                        );
                        const double locked = wrapPhase(
                            peakSynthPhase[peakK] + (inPhase[static_cast<size_t>(refSrc)] - inPhase[peakK])
                        );
                        outPhase[m] = locked;
                        synthPhase[m] = locked;
                    } else {
                        const double shiftedOmega = trueFreq[peakK] * pRatio;
                        synthPhase[m] = (hopIdx == 0 || isTransient)
                            ? inPhase[srcNearest]
                            : wrapPhase(synthPhase[m] + shiftedOmega * static_cast<double>(safeHop));
                        outPhase[m] = synthPhase[m];
                    }
                }
            }

            for (size_t m = 1; m + 1 < numBins; ++m) {
                spec[m] = std::polar(outMag[m], outPhase[m]);
                spec[safeFft - m] = std::conj(spec[m]);
            }
            // Preserve signed real DC & Nyquist bins (no full-wave rectification / DC buzz).
            spec[0] = std::complex<double>(outMag[0] * dcSign, 0.0);
            spec[numBins - 1] = std::complex<double>(outMag[numBins - 1] * nyqSign, 0.0);

            fftRadix2(spec, true);
            for (size_t i = 0; i < safeFft; ++i) {
                chAccum[start + i] += spec[i].real() * win[i];
                if (ch == 0) normAccum[start + i] += win[i] * win[i];
            }
            ++hopIdx;
        }

        for (size_t i = 0; i < nFrames; ++i) {
            const size_t pIdx = i + padLeft;
            const float val = (normAccum[pIdx] > 1e-6)
                ? static_cast<float>(chAccum[pIdx] / normAccum[pIdx])
                : 0.0f;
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
    if (!input.isValid() || analysis.frames.empty()) {
        return input;
    }

    const size_t nFrames = input.validFrameCount();
    const uint32_t sr = clampSampleRate(input.sampleRate);
    constexpr size_t kHop = 256;
    constexpr size_t kFft = 2048;
    const size_t numHops = (nFrames + kHop - 1) / kHop + 4;
    std::vector<float> pitchRatios(numHops, 1.0f);
    std::vector<float> formantRatios(numHops, 1.0f);

    const float globalFormantSt = clampFinite(cfg.formantShiftSemitones, -12.0f, 12.0f, 0.0f);
    const float hopMs = (static_cast<float>(kHop) / static_cast<float>(sr)) * 1000.0f;
    const float retuneMs = clampFinite(cfg.retuneSpeedMs, 0.0f, 500.0f, 25.0f);
    const float retuneAlpha = (retuneMs <= 0.5f)
        ? 1.0f
        : std::clamp(hopMs / (retuneMs + hopMs), 0.02f, 1.0f);

    const float strength = clampFinite(cfg.strength, 0.0f, 1.0f, 0.85f);
    const float humanize = clampFinite(cfg.humanize, 0.0f, 1.0f, 0.15f);
    const float vibScale = clampFinite(cfg.vibratoScale, 0.0f, 2.0f, 1.0f);
    const float unvoicedThresh = clampFinite(cfg.unvoicedConfidenceThreshold, 0.0f, 1.0f, 0.55f);
    const uint32_t analysisHop = std::max<uint32_t>(1u, analysis.hopSamples);

    // Smooth in semitones (log2 pitch) for symmetric upward/downward glides.
    float smoothedShiftSt = 0.0f;
    float smoothedFormantSt = 0.0f;

    for (size_t h = 0; h < numHops; ++h) {
        const int64_t samplePos = static_cast<int64_t>(h * kHop);
        const size_t fIdx = std::min(
            analysis.frames.size() - 1,
            static_cast<size_t>(samplePos / analysisHop)
        );
        const PitchFrame& pf = analysis.frames[fIdx];

        if (!pf.voiced || !std::isfinite(pf.midiNote) || pf.confidence < unvoicedThresh) {
            // Decay quickly toward bypass on unvoiced consonants/breaths (and return formants to 0 st).
            smoothedShiftSt *= 0.65f;
            smoothedFormantSt *= 0.65f;
            const float pr = std::pow(2.0f, smoothedShiftSt / 12.0f);
            float fr = std::pow(2.0f, smoothedFormantSt / 12.0f);
            if (!cfg.preserveFormants) fr *= pr;
            pitchRatios[h] = pr;
            formantRatios[h] = fr;
            continue;
        }

        // Half-open [startSample, endSample) avoids boundary overlap between adjacent notes.
        const DetectedNote* activeNote = nullptr;
        const NoteEditOverride* activeEdit = nullptr;
        for (const auto& n : analysis.notes) {
            if (samplePos >= n.startSample && samplePos < n.endSample) {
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
            smoothedShiftSt *= 0.70f;
            smoothedFormantSt *= 0.70f;
            const float pr = std::pow(2.0f, smoothedShiftSt / 12.0f);
            float fr = std::pow(2.0f, smoothedFormantSt / 12.0f);
            if (!cfg.preserveFormants) fr *= pr;
            pitchRatios[h] = pr;
            formantRatios[h] = fr;
            continue;
        }

        float desiredFormantSt = globalFormantSt;
        float autoTargetMidi = snapMidiToScale(pf.midiNote, cfg.keyRoot, cfg.scaleMask);
        float manualOffsetSt = 0.0f;

        if (activeNote) {
            const float snappedCenter = snapMidiToScale(activeNote->meanMidiNote, cfg.keyRoot, cfg.scaleMask);
            const float devFromCenter = pf.midiNote - activeNote->meanMidiNote;
            const float localVib = activeEdit
                ? clampFinite(activeEdit->vibratoDepthScale, 0.0f, 2.0f, vibScale)
                : vibScale;
            // Blend snapped center with original center using strength so manual fineCents with strength=0 doesn't force snapping!
            autoTargetMidi = snappedCenter + devFromCenter * localVib;
            if (activeEdit) {
                const float editSt = clampFinite(activeEdit->pitchShiftSemitones, -24.0f, 24.0f, 0.0f);
                const float editCents = clampFinite(activeEdit->fineCents, -200.0f, 200.0f, 0.0f);
                const float editFormant = clampFinite(activeEdit->formantShiftSemitones, -12.0f, 12.0f, 0.0f);
                manualOffsetSt = editSt + editCents * 0.01f;
                desiredFormantSt = std::clamp(globalFormantSt + editFormant, -12.0f, 12.0f);
            }
        }

        const float autoDiff = autoTargetMidi - pf.midiNote;
        const float toleranceMidi = humanize * 0.18f;
        float autoShift = 0.0f;
        if (std::abs(autoDiff) > toleranceMidi) {
            const float excess = autoDiff - std::copysign(toleranceMidi, autoDiff);
            autoShift = excess * strength;
        }
        const float effectiveShift = std::clamp(autoShift + manualOffsetSt, -24.0f, 24.0f);

        smoothedShiftSt = smoothedShiftSt + retuneAlpha * (effectiveShift - smoothedShiftSt);
        smoothedFormantSt = smoothedFormantSt + retuneAlpha * (desiredFormantSt - smoothedFormantSt);

        const float pr = std::pow(2.0f, smoothedShiftSt / 12.0f);
        float fr = std::pow(2.0f, smoothedFormantSt / 12.0f);
        if (!cfg.preserveFormants) {
            fr *= pr;
        }
        pitchRatios[h] = pr;
        formantRatios[h] = fr;
    }

    return renderWithRatioCurves(input, pitchRatios, formantRatios, kHop, kFft);
}

} // namespace vb
