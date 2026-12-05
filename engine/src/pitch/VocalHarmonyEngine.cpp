#include "vb/pitch/VocalHarmonyEngine.h"
#include "vb/core/Types.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

namespace vb {

namespace {

int semitonesToDiatonicSteps(int semitoneOffset, int scaleSize) noexcept {
    if (semitoneOffset == 0 || scaleSize <= 0) return 0;
    const int sign = (semitoneOffset < 0) ? -1 : 1;
    const int absSt = std::abs(semitoneOffset);
    const int octaves = absSt / 12;
    const int rem = absSt % 12;
    if (scaleSize == 7) {
        static constexpr std::array<int, 12> kHepta = { 0, 1, 1, 2, 2, 3, 3, 4, 5, 5, 6, 6 };
        return sign * (octaves * 7 + kHepta[static_cast<size_t>(rem)]);
    }
    const int remSteps = static_cast<int>(std::lround((static_cast<double>(rem) / 12.0) * static_cast<double>(scaleSize)));
    return sign * (octaves * scaleSize + remSteps);
}

/**
 * True diatonic scale-degree stepping preserving singer vibrato/pitch deviation relative to anchorMidi.
 * Eliminates the 200-cent trill on equidistant scale degrees when singer vibrato crosses +1 cent.
 */
float stepDiatonicMidi(
    float midiNote,
    float anchorMidi,
    int semitoneOffset,
    int keyRoot,
    uint16_t scaleMask
) noexcept {
    if (!std::isfinite(midiNote) || !std::isfinite(anchorMidi)) return 60.0f;
    const uint16_t mask = static_cast<uint16_t>(scaleMask & 0x0FFFu);
    if (mask == 0 || mask == 0x0FFFu) {
        return midiNote + static_cast<float>(semitoneOffset);
    }

    const int normRoot = ((keyRoot % 12) + 12) % 12;
    int degrees[12]{};
    int degCount = 0;
    for (int d = 0; d < 12; ++d) {
        if ((mask & (1u << d)) != 0) {
            degrees[degCount++] = d;
        }
    }
    if (degCount == 0) return midiNote + static_cast<float>(semitoneOffset);

    // Snap anchorMidi to nearest scale degree (octave + index)
    const int baseOct = static_cast<int>(std::floor((anchorMidi - static_cast<float>(normRoot)) / 12.0f));
    int bestGlobalIdx = 0;
    float bestDist = 999.0f;
    float snappedAnchor = anchorMidi;
    for (int oct = baseOct - 1; oct <= baseOct + 2; ++oct) {
        for (int idx = 0; idx < degCount; ++idx) {
            const float cand = static_cast<float>(oct * 12 + normRoot + degrees[idx]);
            const float dist = std::abs(cand - anchorMidi);
            if (dist < bestDist) {
                bestDist = dist;
                bestGlobalIdx = oct * degCount + idx;
                snappedAnchor = cand;
            }
        }
    }

    const int stepCount = semitonesToDiatonicSteps(semitoneOffset, degCount);
    const int targetGlobal = bestGlobalIdx + stepCount;
    int targetOct = targetGlobal / degCount;
    int targetIdx = targetGlobal % degCount;
    if (targetIdx < 0) {
        targetIdx += degCount;
        --targetOct;
    }
    const float targetCenter = static_cast<float>(targetOct * 12 + normRoot + degrees[targetIdx]);
    // Preserve natural vibrato & glides relative to snapped lead center.
    const float dev = midiNote - snappedAnchor;
    return targetCenter + dev;
}

AudioBuffer foldToMono(const AudioBuffer& src) {
    AudioBuffer mono;
    mono.sampleRate = clampSampleRate(src.sampleRate);
    mono.channels = 1;
    if (!src.isValid()) return mono;
    const size_t nFrames = src.validFrameCount();
    mono.frameCount = nFrames;
    mono.samples.resize(nFrames, 0.0f);
    if (src.channels == 1) {
        for (size_t f = 0; f < nFrames; ++f) {
            mono.samples[f] = sanitizeSample(src.samples[f]);
        }
    } else {
        const float invCh = 1.0f / static_cast<float>(src.channels);
        for (size_t f = 0; f < nFrames; ++f) {
            float sum = 0.0f;
            for (uint32_t c = 0; c < src.channels; ++c) {
                sum += sanitizeSample(src.samples[f * src.channels + c]);
            }
            mono.samples[f] = sum * invCh;
        }
    }
    return mono;
}

void mixMonoIntoStereo(
    AudioBuffer& dest,
    const AudioBuffer& srcMono,
    float gainDb,
    float pan,
    float timingOffsetMs
) {
    if (!srcMono.isValid() || dest.frameCount == 0 || dest.channels < 2) return;
    const float linGain = dbToLinear(clampFinite(gainDb, -96.0f, 24.0f, 0.0f));
    float panL = 1.0f, panR = 1.0f;
    equalPowerPan(pan, panL, panR);

    const float safeOffsetMs = clampFinite(timingOffsetMs, -200.0f, 200.0f, 0.0f);
    const int64_t offsetSamples = static_cast<int64_t>(
        std::llround((static_cast<double>(safeOffsetMs) * 0.001) * static_cast<double>(clampSampleRate(dest.sampleRate)))
    );
    const size_t srcFrames = srcMono.validFrameCount();
    // Apply gentle 5 ms tail fade-out when timingOffsetMs truncates the end of srcMono to prevent clicks.
    const size_t fadeLen = std::min<size_t>(
        static_cast<size_t>(0.005 * static_cast<double>(clampSampleRate(dest.sampleRate))),
        dest.frameCount / 4
    );
    const bool truncatedEnd = (offsetSamples > 0) && (static_cast<int64_t>(dest.frameCount) - offsetSamples < static_cast<int64_t>(srcFrames));

    for (size_t f = 0; f < dest.frameCount; ++f) {
        const int64_t srcIdx = static_cast<int64_t>(f) - offsetSamples;
        if (srcIdx < 0 || static_cast<size_t>(srcIdx) >= srcFrames) continue;

        float env = 1.0f;
        if (truncatedEnd && fadeLen > 1 && f >= dest.frameCount - fadeLen) {
            env = static_cast<float>(dest.frameCount - 1 - f) / static_cast<float>(fadeLen);
        }
        const float sample = sanitizeSample(srcMono.samples[static_cast<size_t>(srcIdx) * srcMono.channels]) * env;
        dest.samples[f * 2 + 0] = sanitizeSample(dest.samples[f * 2 + 0] + sample * linGain * panL);
        dest.samples[f * 2 + 1] = sanitizeSample(dest.samples[f * 2 + 1] + sample * linGain * panR);
    }
}

} // namespace

AudioBuffer VocalHarmonyEngine::generateHarmonyVoice(
    const AudioBuffer& lead,
    const PitchAnalysisResult& analysis,
    const HarmonyVoiceConfig& cfg
) {
    AudioBuffer out;
    out.sampleRate = clampSampleRate(lead.sampleRate);
    out.channels = 2;
    if (!lead.isValid()) return out;

    const size_t nFrames = lead.validFrameCount();
    const float safeDetune = clampFinite(cfg.detuneCents, -200.0f, 200.0f, 0.0f);
    const float safeFormantSt = clampFinite(cfg.formantShiftSemitones, -12.0f, 12.0f, 0.0f);
    const int safeInterval = std::clamp(cfg.intervalSemitones, -24, 24);

    constexpr size_t kHop = 256;
    const size_t numHops = (nFrames + kHop - 1) / kHop + 4;
    const float defaultShiftSt = static_cast<float>(safeInterval) + safeDetune * 0.01f;
    std::vector<float> pitchRatios(numHops, std::pow(2.0f, defaultShiftSt / 12.0f));
    std::vector<float> formantRatios(numHops, std::pow(2.0f, safeFormantSt / 12.0f));

    if (!analysis.frames.empty()) {
        const uint32_t analysisHop = std::max<uint32_t>(1u, analysis.hopSamples);
        float smoothedShiftSt = defaultShiftSt;
        float smoothedFormantSt = safeFormantSt;
        int unvoicedRun = 0;

        for (size_t h = 0; h < numHops; ++h) {
            const int64_t pos = static_cast<int64_t>(h * kHop);
            const size_t fIdx = std::min(
                analysis.frames.size() - 1,
                static_cast<size_t>(pos / analysisHop)
            );
            const PitchFrame& pf = analysis.frames[fIdx];
            if (!pf.voiced || !std::isfinite(pf.midiNote)) {
                ++unvoicedRun;
                // Hold last shift over short (< 20 ms) unvoiced dips; smoothly relax on sustained breath/silence.
                if (unvoicedRun > 3) {
                    smoothedShiftSt *= 0.78f;
                    smoothedFormantSt *= 0.78f;
                }
                pitchRatios[h] = std::pow(2.0f, smoothedShiftSt / 12.0f);
                formantRatios[h] = std::pow(2.0f, smoothedFormantSt / 12.0f);
                continue;
            }
            unvoicedRun = 0;

            float anchorMidi = pf.midiNote;
            for (const auto& n : analysis.notes) {
                if (pos >= n.startSample && pos < n.endSample) {
                    anchorMidi = n.meanMidiNote;
                    break;
                }
            }

            const float targetMidi = cfg.scaleAware
                ? stepDiatonicMidi(pf.midiNote, anchorMidi, safeInterval, cfg.keyRoot, cfg.scaleMask)
                : (pf.midiNote + static_cast<float>(safeInterval));
            const float desiredShiftSt = std::clamp((targetMidi - pf.midiNote) + safeDetune * 0.01f, -24.0f, 24.0f);
            smoothedShiftSt = smoothedShiftSt * 0.45f + desiredShiftSt * 0.55f;
            smoothedFormantSt = smoothedFormantSt * 0.45f + safeFormantSt * 0.55f;
            pitchRatios[h] = std::pow(2.0f, smoothedShiftSt / 12.0f);
            formantRatios[h] = std::pow(2.0f, smoothedFormantSt / 12.0f);
        }
    }

    // Fold stereo lead to mono BEFORE phase-vocoder pitch shifting (2x faster, zero wasted channel pass).
    const AudioBuffer leadMono = foldToMono(lead);
    const AudioBuffer shifted = VocalPitchProcessor::renderWithRatioCurves(leadMono, pitchRatios, formantRatios, kHop, 2048);

    out.frameCount = nFrames;
    out.samples.assign(nFrames * 2, 0.0f);
    mixMonoIntoStereo(out, shifted, cfg.gainDb, cfg.pan, cfg.timingOffsetMs);
    return out;
}

AudioBuffer VocalHarmonyEngine::generateMultiHarmonyMix(
    const AudioBuffer& lead,
    const PitchAnalysisResult& analysis,
    const std::vector<HarmonyVoiceConfig>& voices
) {
    AudioBuffer mix;
    mix.sampleRate = clampSampleRate(lead.sampleRate);
    mix.channels = 2;
    if (!lead.isValid()) return mix;
    const size_t nFrames = lead.validFrameCount();
    mix.frameCount = nFrames;
    mix.samples.assign(nFrames * 2, 0.0f);
    if (voices.empty()) return mix;

    const AudioBuffer leadMono = foldToMono(lead);
    for (const auto& v : voices) {
        const AudioBuffer rendered = generateHarmonyVoice(leadMono, analysis, v);
        const size_t count = std::min(mix.samples.size(), rendered.samples.size());
        for (size_t i = 0; i < count; ++i) {
            mix.samples[i] = sanitizeSample(mix.samples[i] + rendered.samples[i]);
        }
    }
    return mix;
}

AudioBuffer VocalHarmonyEngine::generateStereoDoubler(
    const AudioBuffer& lead,
    const PitchAnalysisResult& analysis,
    float spread,
    float humanize
) {
    const float sp = clampFinite(spread, 0.0f, 1.0f, 0.75f);
    const float hu = clampFinite(humanize, 0.0f, 1.0f, 0.5f);

    HarmonyVoiceConfig leftVoice{
        .intervalSemitones = 0,
        .scaleAware = false,
        .keyRoot = 0,
        .scaleMask = scale_masks::kChromatic,
        .gainDb = -3.0f,
        .pan = -sp,
        .timingOffsetMs = 11.0f + hu * 6.0f,
        .detuneCents = 7.0f * hu + 3.0f,
        .formantShiftSemitones = 0.35f * hu + 0.15f
    };

    HarmonyVoiceConfig rightVoice{
        .intervalSemitones = 0,
        .scaleAware = false,
        .keyRoot = 0,
        .scaleMask = scale_masks::kChromatic,
        .gainDb = -3.0f,
        .pan = sp,
        .timingOffsetMs = 19.0f + hu * 8.0f,
        .detuneCents = -(8.0f * hu + 3.0f),
        .formantShiftSemitones = -(0.35f * hu + 0.15f)
    };

    return generateMultiHarmonyMix(lead, analysis, { leftVoice, rightVoice });
}

AudioBuffer VocalHarmonyEngine::generateChoirEnsemble(
    const AudioBuffer& lead,
    const PitchAnalysisResult& analysis,
    int voiceCount,
    float spread
) {
    const int n = std::clamp(voiceCount, 2, 8);
    const float sp = clampFinite(spread, 0.0f, 1.0f, 0.8f);
    std::vector<HarmonyVoiceConfig> voices;
    voices.reserve(static_cast<size_t>(n));

    for (int i = 0; i < n; ++i) {
        const float normPos = (n > 1) ? (static_cast<float>(i) / static_cast<float>(n - 1)) * 2.0f - 1.0f : 0.0f;
        // Only add -12/+12 octaves when voiceCount >= 4, and seat them nearer center so stereo balance isn't lopsided.
        int interval = 0;
        float pan = normPos * sp;
        if (n >= 4 && i == n / 2 - 1) {
            interval = -12;
            pan = -0.2f * sp;
        } else if (n >= 4 && i == n / 2) {
            interval = 12;
            pan = 0.2f * sp;
        }
        const float detune = ((i % 2 == 0) ? 1.0f : -1.0f) * (5.0f + static_cast<float>(i) * 2.2f);
        const float formant = ((i % 2 == 0) ? 0.3f : -0.3f) + normPos * 0.22f;
        voices.push_back(HarmonyVoiceConfig{
            .intervalSemitones = interval,
            .scaleAware = false,
            .keyRoot = analysis.detectedKeyRoot,
            .scaleMask = analysis.detectedIsMinor ? scale_masks::kNaturalMinor : scale_masks::kMajor,
            .gainDb = -6.0f - 2.0f * std::log2(static_cast<float>(n)),
            .pan = pan,
            .timingOffsetMs = 8.0f + static_cast<float>(i) * 5.0f,
            .detuneCents = detune,
            .formantShiftSemitones = formant
        });
    }

    return generateMultiHarmonyMix(lead, analysis, voices);
}

} // namespace vb
