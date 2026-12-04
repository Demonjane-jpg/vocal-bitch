#include "vb/pitch/PitchDetector.h"
#include "vb/core/Types.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <numeric>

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
    if (freqHz <= 1.0f) return 0.0f;
    return 69.0f + 12.0f * std::log2(freqHz / 440.0f);
}

float PitchDetector::midiToFreq(float midi) noexcept {
    return 440.0f * std::pow(2.0f, (midi - 69.0f) / 12.0f);
}

PitchAnalysisResult PitchDetector::analyzePitch(
    const AudioBuffer& buffer,
    uint32_t hopSamples,
    uint32_t windowSamples
) {
    PitchAnalysisResult result;
    result.sampleRate = buffer.sampleRate > 0 ? buffer.sampleRate : 48000;
    result.hopSamples = hopSamples > 0 ? hopSamples : 256;

    if (buffer.empty() || buffer.frameCount < windowSamples) {
        return result;
    }

    // Fold to mono for YIN pitch detection
    std::vector<float> mono(buffer.frameCount, 0.0f);
    for (size_t f = 0; f < buffer.frameCount; ++f) {
        float sum = 0.0f;
        for (uint32_t c = 0; c < buffer.channels; ++c) {
            sum += buffer.samples[f * buffer.channels + c];
        }
        mono[f] = sum / static_cast<float>(std::max<uint32_t>(1, buffer.channels));
    }

    const uint32_t halfWin = windowSamples / 2;
    const uint32_t minTau = std::max<uint32_t>(4, result.sampleRate / 1200); // <= 1200 Hz
    const uint32_t maxTau = std::min<uint32_t>(halfWin - 2, result.sampleRate / 60); // >= 60 Hz
    std::vector<float> yin(halfWin, 0.0f);

    std::array<float, 12> pitchClassHist{};

    for (size_t pos = 0; pos + windowSamples <= buffer.frameCount; pos += result.hopSamples) {
        // Silence gate check (-55 dBFS RMS)
        double rmsSq = 0.0;
        for (uint32_t i = 0; i < windowSamples; ++i) {
            const float s = mono[pos + i];
            rmsSq += static_cast<double>(s) * s;
        }
        const float rms = static_cast<float>(std::sqrt(rmsSq / static_cast<double>(windowSamples)));

        PitchFrame pf;
        pf.samplePos = static_cast<int64_t>(pos);

        if (rms < 0.0018f || maxTau <= minTau + 2) {
            result.frames.push_back(pf);
            continue;
        }

        // Step 1 & 2: Difference function & cumulative mean normalized difference (CMNDF)
        yin[0] = 1.0f;
        double runningSum = 0.0;
        for (uint32_t tau = 1; tau <= maxTau + 1 && tau < halfWin; ++tau) {
            double diff = 0.0;
            for (uint32_t j = 0; j < halfWin; ++j) {
                const double d = static_cast<double>(mono[pos + j]) - static_cast<double>(mono[pos + j + tau]);
                diff += d * d;
            }
            runningSum += diff;
            yin[tau] = (runningSum > 1e-12) ? static_cast<float>(diff * static_cast<double>(tau) / runningSum) : 1.0f;
        }

        // Step 3: Absolute threshold (0.18) first dip
        constexpr float kYinThresh = 0.18f;
        uint32_t bestTau = 0;
        float bestVal = 1.0f;
        for (uint32_t tau = minTau; tau <= maxTau; ++tau) {
            if (yin[tau] < kYinThresh) {
                while (tau + 1 <= maxTau && yin[tau + 1] < yin[tau]) {
                    tau++;
                }
                bestTau = tau;
                bestVal = yin[tau];
                break;
            }
        }

        if (bestTau == 0) {
            // Fallback: check global minimum for confidence reporting, mark unvoiced if > 0.35
            for (uint32_t tau = minTau; tau <= maxTau; ++tau) {
                if (yin[tau] < bestVal) {
                    bestVal = yin[tau];
                    bestTau = tau;
                }
            }
        }

        const float confidence = std::clamp(1.0f - bestVal, 0.0f, 1.0f);
        if (bestTau > 0 && bestVal < 0.30f) {
            // Parabolic interpolation around bestTau
            float refinedTau = static_cast<float>(bestTau);
            if (bestTau > minTau && bestTau < maxTau) {
                const float s0 = yin[bestTau - 1];
                const float s1 = yin[bestTau];
                const float s2 = yin[bestTau + 1];
                const float denom = 2.0f * (2.0f * s1 - s2 - s0);
                if (std::abs(denom) > 1e-6f) {
                    refinedTau += (s0 - s2) / denom;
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

    // Segment voiced frames into coherent sung notes
    uint32_t nextNoteId = 1;
    size_t i = 0;
    const size_t minNoteFrames = std::max<size_t>(3, (result.sampleRate / 25) / result.hopSamples); // ~40 ms min note
    while (i < result.frames.size()) {
        if (!result.frames[i].voiced) {
            i++;
            continue;
        }

        size_t j = i + 1;
        float anchorMidi = result.frames[i].midiNote;
        while (j < result.frames.size() && result.frames[j].voiced) {
            if (std::abs(result.frames[j].midiNote - anchorMidi) > 1.35f) {
                break; // Note pitch jump -> new note
            }
            j++;
        }

        if (j - i >= minNoteFrames) {
            double sumMidi = 0.0;
            double sumConf = 0.0;
            for (size_t k = i; k < j; ++k) {
                sumMidi += result.frames[k].midiNote;
                sumConf += result.frames[k].confidence;
            }
            const float meanMidi = static_cast<float>(sumMidi / static_cast<double>(j - i));

            // Estimate vibrato depth (std dev in cents) and zero-crossing vibrato rate
            double sqCents = 0.0;
            int crossings = 0;
            float prevDiff = result.frames[i].midiNote - meanMidi;
            for (size_t k = i; k < j; ++k) {
                const float diff = result.frames[k].midiNote - meanMidi;
                const float cents = diff * 100.0f;
                sqCents += static_cast<double>(cents) * cents;
                if ((prevDiff < 0.0f && diff >= 0.0f) || (prevDiff > 0.0f && diff <= 0.0f)) {
                    crossings++;
                }
                prevDiff = diff;
            }
            const float noteDurSec = static_cast<float>((j - i) * result.hopSamples) / static_cast<float>(result.sampleRate);
            const float vibratoRate = noteDurSec > 0.1f ? (static_cast<float>(crossings) * 0.5f) / noteDurSec : 0.0f;
            const float vibratoDepth = static_cast<float>(std::sqrt(sqCents / static_cast<double>(j - i)) * 1.414);

            const float startMidi = result.frames[i].midiNote;
            const float endMidi = result.frames[j - 1].midiNote;

            DetectedNote note;
            note.id = nextNoteId++;
            note.startSample = result.frames[i].samplePos;
            note.endSample = result.frames[j - 1].samplePos + static_cast<int64_t>(result.hopSamples);
            note.meanMidiNote = meanMidi;
            note.pitchDriftCents = (endMidi - startMidi) * 100.0f;
            note.vibratoRateHz = (vibratoDepth > 12.0f && vibratoRate >= 3.0f && vibratoRate <= 9.5f) ? vibratoRate : 0.0f;
            note.vibratoDepthCents = vibratoDepth;
            note.confidence = static_cast<float>(sumConf / static_cast<double>(j - i));
            result.notes.push_back(note);
        }
        i = j;
    }

    // Krumhansl-Schmuckler key estimation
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

    return result;
}

} // namespace vb
