#include "vb/pitch/VocalHarmonyEngine.h"
#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>
#include <vector>

namespace vb {

namespace {

float stepDiatonicMidi(float midiNote, int semitoneOffset, int keyRoot, uint16_t scaleMask) noexcept {
    // Map approximate semitone offset to nearest scale degree when scaleAware is enabled
    const float rawTarget = midiNote + static_cast<float>(semitoneOffset);
    return VocalPitchProcessor::snapMidiToScale(rawTarget, keyRoot, scaleMask);
}

void mixIntoStereo(
    AudioBuffer& dest,
    const AudioBuffer& src,
    float gainDb,
    float pan,
    float timingOffsetMs
) {
    if (src.empty() || dest.frameCount == 0) return;
    const float linGain = dbToLinear(gainDb);
    float panL = 1.0f, panR = 1.0f;
    equalPowerPan(pan, panL, panR);

    const int64_t offsetSamples = static_cast<int64_t>(
        std::llround((timingOffsetMs * 0.001f) * static_cast<float>(dest.sampleRate))
    );

    for (size_t f = 0; f < dest.frameCount; ++f) {
        const int64_t srcIdx = static_cast<int64_t>(f) - offsetSamples;
        if (srcIdx < 0 || static_cast<size_t>(srcIdx) >= src.frameCount) continue;

        const float inL = src.samples[static_cast<size_t>(srcIdx) * src.channels + 0];
        const float inR = (src.channels > 1)
            ? src.samples[static_cast<size_t>(srcIdx) * src.channels + 1]
            : inL;
        const float mono = 0.5f * (inL + inR);

        dest.samples[f * 2 + 0] = sanitizeSample(dest.samples[f * 2 + 0] + mono * linGain * panL);
        dest.samples[f * 2 + 1] = sanitizeSample(dest.samples[f * 2 + 1] + mono * linGain * panR);
    }
}

} // namespace

AudioBuffer VocalHarmonyEngine::generateHarmonyVoice(
    const AudioBuffer& lead,
    const PitchAnalysisResult& analysis,
    const HarmonyVoiceConfig& cfg
) {
    if (lead.empty()) return lead;

    constexpr size_t kHop = 256;
    const size_t numHops = (lead.frameCount + kHop - 1) / kHop + 4;
    std::vector<float> pitchRatios(numHops, std::pow(2.0f, (static_cast<float>(cfg.intervalSemitones) + cfg.detuneCents * 0.01f) / 12.0f));
    std::vector<float> formantRatios(numHops, std::pow(2.0f, cfg.formantShiftSemitones / 12.0f));

    if (!analysis.frames.empty()) {
        for (size_t h = 0; h < numHops; ++h) {
            const int64_t pos = static_cast<int64_t>(h * kHop);
            const size_t fIdx = std::min(
                analysis.frames.size() - 1,
                static_cast<size_t>(pos / std::max<uint32_t>(1, analysis.hopSamples))
            );
            const PitchFrame& pf = analysis.frames[fIdx];
            if (!pf.voiced) {
                pitchRatios[h] = 1.0f;
                continue;
            }
            const float targetMidi = cfg.scaleAware
                ? stepDiatonicMidi(pf.midiNote, cfg.intervalSemitones, cfg.keyRoot, cfg.scaleMask)
                : (pf.midiNote + static_cast<float>(cfg.intervalSemitones));
            const float shift = (targetMidi - pf.midiNote) + cfg.detuneCents * 0.01f;
            pitchRatios[h] = std::pow(2.0f, shift / 12.0f);
        }
    }

    const AudioBuffer shifted = VocalPitchProcessor::renderWithRatioCurves(lead, pitchRatios, formantRatios, kHop, 2048);

    AudioBuffer out;
    out.sampleRate = lead.sampleRate;
    out.channels = 2;
    out.frameCount = lead.frameCount;
    out.samples.assign(lead.frameCount * 2, 0.0f);
    mixIntoStereo(out, shifted, cfg.gainDb, cfg.pan, cfg.timingOffsetMs);
    return out;
}

AudioBuffer VocalHarmonyEngine::generateMultiHarmonyMix(
    const AudioBuffer& lead,
    const PitchAnalysisResult& analysis,
    const std::vector<HarmonyVoiceConfig>& voices
) {
    AudioBuffer mix;
    mix.sampleRate = lead.sampleRate;
    mix.channels = 2;
    mix.frameCount = lead.frameCount;
    mix.samples.assign(lead.frameCount * 2, 0.0f);
    if (lead.empty() || voices.empty()) return mix;

    for (const auto& v : voices) {
        const AudioBuffer rendered = generateHarmonyVoice(lead, analysis, v);
        for (size_t i = 0; i < mix.samples.size(); ++i) {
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
    const float sp = std::clamp(spread, 0.0f, 1.0f);
    const float hu = std::clamp(humanize, 0.0f, 1.0f);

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
    const float sp = std::clamp(spread, 0.0f, 1.0f);
    std::vector<HarmonyVoiceConfig> voices;
    voices.reserve(static_cast<size_t>(n));

    for (int i = 0; i < n; ++i) {
        const float normPos = (n > 1) ? (static_cast<float>(i) / static_cast<float>(n - 1)) * 2.0f - 1.0f : 0.0f;
        const int interval = (i == 0) ? -12 : (i == n - 1) ? 12 : 0;
        const float detune = ((i % 2 == 0) ? 1.0f : -1.0f) * (5.0f + static_cast<float>(i) * 2.5f);
        const float formant = ((i % 2 == 0) ? 0.3f : -0.3f) + normPos * 0.25f;
        voices.push_back(HarmonyVoiceConfig{
            .intervalSemitones = interval,
            .scaleAware = false,
            .keyRoot = analysis.detectedKeyRoot,
            .scaleMask = analysis.detectedIsMinor ? scale_masks::kNaturalMinor : scale_masks::kMajor,
            .gainDb = -6.0f - 2.0f * std::log2(static_cast<float>(n)),
            .pan = normPos * sp,
            .timingOffsetMs = 8.0f + static_cast<float>(i) * 5.5f,
            .detuneCents = detune,
            .formantShiftSemitones = formant
        });
    }

    return generateMultiHarmonyMix(lead, analysis, voices);
}

} // namespace vb
