#include "vb/timeline/TimelineRenderer.h"

#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace vb {

TimelineRenderer::TimelineRenderer() {
    accumL_.resize(kMaxBlockFrames, 0.0);
    accumR_.resize(kMaxBlockFrames, 0.0);
    trackBuf_.resize(kMaxBlockFrames * 2, 0.0f);
    for (auto& slot : chainSlots_) {
        slot.chain.prepare(preparedSampleRate_);
    }
}

TrackEffectsChain* TimelineRenderer::acquireTrackChain(uint64_t trackId) noexcept {
    TrackChainSlot* firstFree = nullptr;
    for (auto& slot : chainSlots_) {
        if (slot.inUse && slot.trackId == trackId) return &slot.chain;
        if (!slot.inUse && !firstFree) firstFree = &slot;
    }
    if (firstFree) {
        firstFree->inUse = true;
        firstFree->trackId = trackId;
        firstFree->chain.reset();
        return &firstFree->chain;
    }
    return nullptr;
}

int64_t TimelineRenderer::computeProjectEndSample(const EngineSnapshot& snapshot) noexcept {
    int64_t maxEnd = 0;
    for (const auto& track : snapshot.tracks) {
        for (const auto& clip : track.clips) {
            if (clip.muted || clip.durationSamples <= 0) continue;
            const int64_t clipEnd = clip.timelineStartSamples + clip.durationSamples;
            if (clipEnd > maxEnd) maxEnd = clipEnd;
        }
    }
    return maxEnd;
}

void TimelineRenderer::renderBlock(
    const EngineSnapshot& snapshot,
    int64_t playheadSamples,
    float* outInterleavedStereo,
    size_t frameCount,
    RenderBlockStats& statsOut,
    MetronomeState& metroState,
    bool includeMetronome
) noexcept {
    if (frameCount == 0 || !outInterleavedStereo) return;

    if (snapshot.sampleRate > 0 && snapshot.sampleRate != preparedSampleRate_) {
        preparedSampleRate_ = snapshot.sampleRate;
        for (auto& slot : chainSlots_) {
            slot.chain.prepare(preparedSampleRate_);
        }
    }

    const size_t nFrames = std::min(frameCount, kMaxBlockFrames);
    std::fill_n(accumL_.data(), nFrames, 0.0);
    std::fill_n(accumR_.data(), nFrames, 0.0);

    bool anySolo = false;
    for (const auto& t : snapshot.tracks) {
        if (t.solo) {
            anySolo = true;
            break;
        }
    }

    statsOut.masterPeakL = 0.0f;
    statsOut.masterPeakR = 0.0f;
    statsOut.masterRmsL = 0.0f;
    statsOut.masterRmsR = 0.0f;
    statsOut.masterClipping = false;
    statsOut.trackCount = static_cast<uint32_t>(std::min(snapshot.tracks.size(), kMaxTelemetryTracks));

    const int64_t blockStart = playheadSamples;
    const int64_t blockEnd = playheadSamples + static_cast<int64_t>(nFrames);

    for (size_t ti = 0; ti < snapshot.tracks.size(); ++ti) {
        const TrackState& track = snapshot.tracks[ti];
        const bool audible = !track.mute && (!anySolo || track.solo);

        float trackPeakL = 0.0f;
        float trackPeakR = 0.0f;
        double trackSqL = 0.0;
        double trackSqR = 0.0;
        float gainReductionDb = 0.0f;

        if (audible) {
            std::fill_n(trackBuf_.data(), nFrames * 2, 0.0f);

            for (const auto& clip : track.clips) {
                if (clip.muted || clip.durationSamples <= 0) continue;
                const int64_t clipStart = clip.timelineStartSamples;
                const int64_t clipEnd = clip.timelineStartSamples + clip.durationSamples;
                if (clipEnd <= blockStart || clipStart >= blockEnd) continue;

                const auto srcIt = snapshot.sources.find(clip.sourceId);
                if (srcIt == snapshot.sources.end() || !srcIt->second || srcIt->second->empty()) continue;
                const AudioBuffer& buf = *srcIt->second;

                const int64_t overlapStart = std::max(blockStart, clipStart);
                const int64_t overlapEnd = std::min(blockEnd, clipEnd);
                const float clipLinGain = dbToLinear(clip.gainDb);

                for (int64_t tlPos = overlapStart; tlPos < overlapEnd; ++tlPos) {
                    const int64_t relInClip = tlPos - clipStart;
                    const int64_t srcIdx = clip.sourceOffsetSamples + relInClip;
                    if (srcIdx < 0 || static_cast<size_t>(srcIdx) >= buf.frameCount) continue;

                    float env = clipLinGain;
                    if (clip.fadeInSamples > 0 && relInClip < clip.fadeInSamples) {
                        const float t = static_cast<float>(relInClip) / static_cast<float>(clip.fadeInSamples);
                        env *= evalFade(t, clip.fadeCurve);
                    }
                    if (clip.fadeOutSamples > 0) {
                        const int64_t distFromEnd = clip.durationSamples - 1 - relInClip;
                        if (distFromEnd < clip.fadeOutSamples) {
                            const float t = static_cast<float>(distFromEnd) / static_cast<float>(clip.fadeOutSamples);
                            env *= evalFade(t, clip.fadeCurve);
                        }
                    }

                    const size_t outIdx = static_cast<size_t>(tlPos - blockStart);
                    const float inL = buf.samples[static_cast<size_t>(srcIdx) * buf.channels + 0];
                    const float inR = (buf.channels > 1)
                        ? buf.samples[static_cast<size_t>(srcIdx) * buf.channels + 1]
                        : inL;

                    trackBuf_[outIdx * 2 + 0] += inL * env;
                    trackBuf_[outIdx * 2 + 1] += inR * env;
                }
            }

            if (TrackEffectsChain* chain = acquireTrackChain(track.id)) {
                chain->setParams(track.effects);
                chain->processBlock(trackBuf_.data(), nFrames, gainReductionDb);
            }

            const float trackGain = dbToLinear(track.volumeDb);
            float panL = 1.0f;
            float panR = 1.0f;
            equalPowerPan(track.pan, panL, panR);
            const double gainL = static_cast<double>(trackGain * panL);
            const double gainR = static_cast<double>(trackGain * panR);

            for (size_t i = 0; i < nFrames; ++i) {
                const double sL = static_cast<double>(trackBuf_[i * 2 + 0]) * gainL;
                const double sR = static_cast<double>(trackBuf_[i * 2 + 1]) * gainR;
                accumL_[i] += sL;
                accumR_[i] += sR;

                const float fL = static_cast<float>(sL);
                const float fR = static_cast<float>(sR);
                trackPeakL = std::max(trackPeakL, std::abs(fL));
                trackPeakR = std::max(trackPeakR, std::abs(fR));
                trackSqL += sL * sL;
                trackSqR += sR * sR;
            }
        }

        if (ti < kMaxTelemetryTracks) {
            statsOut.trackMeters[ti].trackId = track.id;
            statsOut.trackMeters[ti].peakL = trackPeakL;
            statsOut.trackMeters[ti].peakR = trackPeakR;
            statsOut.trackMeters[ti].rmsL = static_cast<float>(std::sqrt(trackSqL / static_cast<double>(nFrames)));
            statsOut.trackMeters[ti].rmsR = static_cast<float>(std::sqrt(trackSqR / static_cast<double>(nFrames)));
            statsOut.trackMeters[ti].gainReductionDb = gainReductionDb;
        }
    }

    if (includeMetronome && snapshot.metronomeEnabled && snapshot.tempoBpm > 1.0 && snapshot.sampleRate > 0) {
        const double samplesPerBeat = (60.0 / snapshot.tempoBpm) * static_cast<double>(snapshot.sampleRate);
        const float clickAmp = dbToLinear(snapshot.metronomeVolumeDb) * 0.5f;
        for (size_t i = 0; i < nFrames; ++i) {
            const int64_t pos = blockStart + static_cast<int64_t>(i);
            const int64_t beatIdx = static_cast<int64_t>(std::floor(static_cast<double>(pos) / samplesPerBeat));
            if (beatIdx != metroState.lastBeatIndex && pos >= 0) {
                metroState.lastBeatIndex = beatIdx;
                metroState.samplesRemaining = static_cast<int32_t>(snapshot.sampleRate / 40);
                const float freq = (beatIdx % 4 == 0) ? 1200.0f : 800.0f;
                metroState.phase = 0.0f;
                metroState.phaseInc = (2.0f * kPi * freq) / static_cast<float>(snapshot.sampleRate);
                metroState.env = 1.0f;
            }
            if (metroState.samplesRemaining > 0) {
                const float clickSample = std::sin(metroState.phase) * metroState.env * clickAmp;
                accumL_[i] += static_cast<double>(clickSample);
                accumR_[i] += static_cast<double>(clickSample);
                metroState.phase += metroState.phaseInc;
                if (metroState.phase > 2.0f * kPi) metroState.phase -= 2.0f * kPi;
                metroState.env *= 0.994f;
                metroState.samplesRemaining--;
            }
        }
    }

    const double masterGain = static_cast<double>(dbToLinear(snapshot.masterVolumeDb));
    double masterSqL = 0.0;
    double masterSqR = 0.0;

    for (size_t i = 0; i < nFrames; ++i) {
        const float outL = sanitizeSample(static_cast<float>(accumL_[i] * masterGain));
        const float outR = sanitizeSample(static_cast<float>(accumR_[i] * masterGain));
        outInterleavedStereo[i * 2 + 0] = outL;
        outInterleavedStereo[i * 2 + 1] = outR;

        const float absL = std::abs(outL);
        const float absR = std::abs(outR);
        statsOut.masterPeakL = std::max(statsOut.masterPeakL, absL);
        statsOut.masterPeakR = std::max(statsOut.masterPeakR, absR);
        if (absL > 1.0f || absR > 1.0f) {
            statsOut.masterClipping = true;
        }
        masterSqL += static_cast<double>(outL) * static_cast<double>(outL);
        masterSqR += static_cast<double>(outR) * static_cast<double>(outR);
    }

    statsOut.masterRmsL = static_cast<float>(std::sqrt(masterSqL / static_cast<double>(nFrames)));
    statsOut.masterRmsR = static_cast<float>(std::sqrt(masterSqR / static_cast<double>(nFrames)));
}

} // namespace vb
