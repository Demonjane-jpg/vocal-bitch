#include "vb/pitch/PitchDetector.h"
#include "vb/core/Types.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

namespace vb {

namespace {

// Krumhansl-Schmuckler major & minor key profiles
constexpr std::array<float, 12> kMajorProfile = {
    6.35f, 2.23f, 3.48f, 2.33f, 4.38f, 4.09f, 2.52f, 5.19f, 2.39f, 3.66f, 2.29f, 2.88f
};
constexpr std::array<float, 12> kMinorProfile = {
    6.33f, 2.68f, 3.52f, 5.38f, 2.60f, 3.53f, 2.54f, 4.75f, 3.98f, 2.69f, 3.34f, 3.17f
};

float correlateProfile(const std::array<float, 12>& hist, const std::array<float, 12>& prof, int root) {
    float sumH = 0.0f, sumP = 0.0f;
    for (int i = 0; i < 12; ++i) {
        sumH += hist[i];
        sumP += prof[i];
    }
    const float meanH = sumH / 12.0f;
    const float meanP = sumP / 12.0f;
    float num = 0.0f, denH = 0.0f, denP = 0.0f;
    for (int i = 0; i < 12; ++i) {
        const float dh = hist[(i + root) % 12] - meanH;
        const float dp = prof[i] - meanP;
        num += dh * dp;
        denH += dh * dh;
        denP += dp * dp;
    }
    const float den = std::sqrt(denH * denP);
    return den > 1e-8f ? num / den : 0.0f;
}

} // namespace

float PitchDetector::freqToMidi(float freqHz) noexcept {
    if (!std::isfinite(freqHz) || freqHz <= 1.0f) return 0.0f;
    const float midi = 69.0f + 12.0f * std::log2(freqHz / 440.0f);
    return std::max(0.0f, midi);
}

float PitchDetector::midiToFreq(float midi) noexcept {
    if (!std::isfinite(midi)) return 440.0f;
    const float safeMidi = std::clamp(midi, 0.0f, 127.0f);
    return 440.0f * std::pow(2.0f, (safeMidi - 69.0f) / 12.0f);
}

PitchAnalysisResult PitchDetector::analyzePitch(
    const AudioBuffer& buffer,
    uint32_t hopSamples,
    uint32_t windowSamples
) {
    PitchAnalysisResult result;
    result.sampleRate = clampSampleRate(buffer.sampleRate);
    result.hopSamples = hopSamples > 0 ? std::max<uint32_t>(hopSamples, 16u) : 256u;

    uint32_t effWindow = (windowSamples < 16u) ? 2048u : windowSamples;
    // Scale default 2048 window upward at 96/192 kHz so low male vocals (60 Hz) stay detectable.
    if (windowSamples == 2048u && result.sampleRate > 50000u) {
        const uint32_t needed = (result.sampleRate / 30u) + 8u;
        while (effWindow < needed && effWindow < 16384u) {
            effWindow <<= 1;
        }
    }

    if (!buffer.isValid()) return result;
    const size_t nFrames = buffer.validFrameCount();
    if (nFrames < effWindow) {
        return result;
    }

    const uint32_t halfWin = effWindow / 2u;
    if (halfWin <= 3u) return result;

    // Pad input by halfWin on each side so frame index at pos is centered on sample pos (eliminates 21.3 ms early shift).
    const size_t pad = halfWin;
    std::vector<float> mono(nFrames + pad * 2, 0.0f);
    const double invCh = 1.0 / static_cast<double>(buffer.channels);
    for (size_t f = 0; f < nFrames; ++f) {
        double sum = 0.0;
        for (uint32_t c = 0; c < buffer.channels; ++c) {
            sum += static_cast<double>(sanitizeSample(buffer.samples[f * buffer.channels + c]));
        }
        mono[pad + f] = static_cast<float>(sum * invCh);
    }

    const uint32_t minTau = std::max<uint32_t>(4u, result.sampleRate / 1200u); // <= 1200 Hz
    const uint32_t maxTau = std::min<uint32_t>(halfWin - 2u, result.sampleRate / 60u); // >= 60 Hz
    std::vector<float> yin(halfWin, 0.0f);
    std::array<float, 12> pitchClassHist{};

    for (size_t sampleCenter = 0; sampleCenter < nFrames; sampleCenter += result.hopSamples) {
        const size_t pos = sampleCenter; // Window spans [sampleCenter - halfWin, sampleCenter + halfWin) in original buffer
        if (pos + effWindow > mono.size()) break;

        // Silence gate check (-55 dBFS RMS)
        double rmsSq = 0.0;
        for (uint32_t i = 0; i < effWindow; ++i) {
            const double s = static_cast<double>(mono[pos + i]);
            rmsSq += s * s;
        }
        const float rms = static_cast<float>(std::sqrt(rmsSq / static_cast<double>(effWindow)));

        PitchFrame pf;
        pf.samplePos = static_cast<int64_t>(sampleCenter);

        if (!std::isfinite(rms) || rms < 0.0018f || maxTau <= minTau + 2u) {
            result.frames.push_back(pf);
            continue;
        }

        // Step 1 & 2: Difference function & cumulative mean normalized difference (CMNDF)
        yin[0] = 1.0f;
        double runningSum = 0.0;
        const uint32_t tauLimit = std::min<uint32_t>(maxTau + 1u, halfWin - 1u);
        for (uint32_t tau = 1; tau <= tauLimit; ++tau) {
            double diff = 0.0;
            for (uint32_t j = 0; j < halfWin; ++j) {
                const double d = static_cast<double>(mono[pos + j]) - static_cast<double>(mono[pos + j + tau]);
                diff += d * d;
            }
            runningSum += diff;
            yin[tau] = (runningSum > 1e-12)
                ? static_cast<float>(diff * static_cast<double>(tau) / runningSum)
                : 1.0f;
        }

        // Step 3: Absolute threshold (0.18) first dip
        constexpr float kYinThresh = 0.18f;
        uint32_t bestTau = 0;
        float bestVal = 1.0f;
        for (uint32_t tau = minTau; tau <= maxTau; ++tau) {
            if (yin[tau] < kYinThresh) {
                while (tau + 1u <= maxTau && yin[tau + 1u] < yin[tau]) {
                    ++tau;
                }
                bestTau = tau;
                bestVal = yin[tau];
                break;
            }
        }

        if (bestTau == 0) {
            // Fallback: check global minimum for confidence reporting; mark unvoiced if >= 0.30
            for (uint32_t tau = minTau; tau <= maxTau; ++tau) {
                if (yin[tau] < bestVal) {
                    bestVal = yin[tau];
                    bestTau = tau;
                }
            }
        }

        const float confidence = clampFinite(1.0f - bestVal, 0.0f, 1.0f, 0.0f);
        if (bestTau > 0 && bestVal < 0.30f) {
            // Parabolic minimum interpolation around bestTau: x* = (s0 - s2) / (2 * (s0 - 2*s1 + s2))
            float refinedTau = static_cast<float>(bestTau);
            if (bestTau >= 1u && bestTau + 1u <= tauLimit) {
                const float s0 = yin[bestTau - 1u];
                const float s1 = yin[bestTau];
                const float s2 = yin[bestTau + 1u];
                const float denom = 2.0f * (s0 - 2.0f * s1 + s2);
                if (denom > 1e-6f) {
                    refinedTau += std::clamp((s0 - s2) / denom, -0.5f, 0.5f);
                }
            }
            pf.freqHz = static_cast<float>(result.sampleRate) / std::max(1.0f, refinedTau);
            pf.midiNote = freqToMidi(pf.freqHz);
            pf.confidence = confidence;
            pf.voiced = (pf.freqHz >= 60.0f && pf.freqHz <= 1250.0f);

            if (pf.voiced) {
                const int pc = ((static_cast<int>(std::lround(pf.midiNote)) % 12) + 12) % 12;
                pitchClassHist[pc] += confidence;
            }
        } else {
            pf.confidence = confidence;
            pf.voiced = false;
        }

        result.frames.push_back(pf);
    }

    // Segment voiced frames into coherent sung notes (with running EMA anchor & 1-frame glitch bridging)
    uint32_t nextNoteId = 1;
    size_t i = 0;
    const size_t minNoteFrames = std::max<size_t>(3, (result.sampleRate / 25u) / result.hopSamples); // ~40 ms min note
    while (i < result.frames.size()) {
        if (!result.frames[i].voiced) {
            ++i;
            continue;
        }

        size_t j = i + 1;
        float anchorMidi = result.frames[i].midiNote;
        while (j < result.frames.size()) {
            if (result.frames[j].voiced) {
                if (std::abs(result.frames[j].midiNote - anchorMidi) > 1.35f) {
                    break;
                }
                anchorMidi = anchorMidi * 0.85f + result.frames[j].midiNote * 0.15f;
                ++j;
            } else if (j + 1 < result.frames.size() && result.frames[j + 1].voiced &&
                       std::abs(result.frames[j + 1].midiNote - anchorMidi) <= 1.0f) {
                // Bridge single-frame (~5 ms) unvoiced YIN glitch inside a sustained note.
                j += 2;
            } else {
                break;
            }
        }

        size_t voicedCount = 0;
        double sumMidi = 0.0;
        double sumConf = 0.0;
        for (size_t k = i; k < j; ++k) {
            if (result.frames[k].voiced) {
                sumMidi += result.frames[k].midiNote;
                sumConf += result.frames[k].confidence;
                ++voicedCount;
            }
        }

        if (voicedCount >= minNoteFrames) {
            const float meanMidi = static_cast<float>(sumMidi / static_cast<double>(voicedCount));
            const float startMidi = result.frames[i].midiNote;
            size_t lastVoiced = j - 1;
            while (lastVoiced > i && !result.frames[lastVoiced].voiced) --lastVoiced;
            const float endMidi = result.frames[lastVoiced].midiNote;
            const float slopePerFrame = (lastVoiced > i)
                ? (endMidi - startMidi) / static_cast<float>(lastVoiced - i)
                : 0.0f;

            // Detrend linear pitch drift before estimating vibrato depth & strict zero-crossing rate.
            double sqCents = 0.0;
            int crossings = 0;
            int lastSign = 0;
            for (size_t k = i; k <= lastVoiced; ++k) {
                if (!result.frames[k].voiced) continue;
                const float trend = startMidi + slopePerFrame * static_cast<float>(k - i);
                const float diff = result.frames[k].midiNote - trend;
                const float cents = diff * 100.0f;
                sqCents += static_cast<double>(cents) * cents;
                const int sign = (diff > 1e-4f) ? 1 : (diff < -1e-4f ? -1 : 0);
                if (sign != 0) {
                    if (lastSign != 0 && sign != lastSign) {
                        ++crossings;
                    }
                    lastSign = sign;
                }
            }
            const float noteDurSec = static_cast<float>((lastVoiced - i + 1) * result.hopSamples) / static_cast<float>(result.sampleRate);
            const float vibratoRate = noteDurSec > 0.1f ? (static_cast<float>(crossings) * 0.5f) / noteDurSec : 0.0f;
            const float vibratoDepth = static_cast<float>(std::sqrt(sqCents / static_cast<double>(voicedCount)) * 1.41421356);

            DetectedNote note;
            note.id = nextNoteId++;
            note.startSample = result.frames[i].samplePos;
            note.endSample = std::min<int64_t>(
                static_cast<int64_t>(nFrames),
                result.frames[lastVoiced].samplePos + static_cast<int64_t>(result.hopSamples)
            );
            note.meanMidiNote = meanMidi;
            note.pitchDriftCents = (endMidi - startMidi) * 100.0f;
            const bool isVibrato = (vibratoDepth > 12.0f && vibratoRate >= 3.0f && vibratoRate <= 9.5f);
            note.vibratoRateHz = isVibrato ? vibratoRate : 0.0f;
            note.vibratoDepthCents = vibratoDepth;
            note.confidence = static_cast<float>(sumConf / static_cast<double>(voicedCount));
            result.notes.push_back(note);
        }
        i = j;
    }

    // Krumhansl-Schmuckler key estimation
    float histSum = 0.0f;
    for (float v : pitchClassHist) histSum += v;
    if (histSum > 1e-6f) {
        float bestCorr = -999.0f;
        for (int root = 0; root < 12; ++root) {
            const float majC = correlateProfile(pitchClassHist, kMajorProfile, root);
            if (majC > bestCorr) {
                bestCorr = majC;
                result.detectedKeyRoot = root;
                result.detectedIsMinor = false;
            }
            const float minC = correlateProfile(pitchClassHist, kMinorProfile, root);
            if (minC > bestCorr) {
                bestCorr = minC;
                result.detectedKeyRoot = root;
                result.detectedIsMinor = true;
            }
        }
    }

    return result;
}

} // namespace vb
