#include "vb/timeline/TimelineRenderer.h"

#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace vb {

namespace {

float evalAutomationLane(
    const std::vector<AutomationLane>& lanes,
    const char* paramName,
    int64_t samplePos,
    float defaultVal
) noexcept {
    for (const auto& lane : lanes) {
        if (lane.param != paramName || lane.points.empty()) continue;
        const auto& pts = lane.points;
        if (samplePos <= pts.front().samplePos) return pts.front().value;
        if (samplePos >= pts.back().samplePos) return pts.back().value;
        for (size_t i = 1; i < pts.size(); ++i) {
            if (samplePos <= pts[i].samplePos) {
                const int64_t span = pts[i].samplePos - pts[i - 1].samplePos;
                if (span <= 0) return pts[i].value;
                const float frac = static_cast<float>(samplePos - pts[i - 1].samplePos) / static_cast<float>(span);
                return pts[i - 1].value + frac * (pts[i].value - pts[i - 1].value);
            }
        }
        return pts.back().value;
    }
    return defaultVal;
}

} // namespace

TimelineRenderer::TimelineRenderer() {
    accumL_.resize(kMaxBlockFrames, 0.0);
    accumR_.resize(kMaxBlockFrames, 0.0);
    trackBuf_.resize(kMaxBlockFrames * 2, 0.0f);
    auxReverbBuf_.resize(kMaxBlockFrames * 2, 0.0f);
    auxDelayBuf_.resize(kMaxBlockFrames * 2, 0.0f);
    masterBlock_.resize(kMaxBlockFrames * 2, 0.0f);
    for (auto& slot : chainSlots_) {
        slot.chain.prepare(preparedSampleRate_);
    }
    auxReverb_.prepare(preparedSampleRate_);
    AlgorithmicReverbParams arp;
    arp.enabled = true;
    arp.roomSize = 0.62f;
    arp.damping = 0.42f;
    arp.preDelayMs = 24.0f;
    arp.lowCutHz = 200.0f;
    arp.width = 0.9f;
    arp.wetDryMix = 1.0f; // 100% wet aux bus
    auxReverb_.setParams(arp);

    auxDelay_.prepare(preparedSampleRate_);
    StereoDelayParams sdp;
    sdp.enabled = true;
    sdp.delayMsL = 250.0f;
    sdp.delayMsR = 375.0f;
    sdp.pingPong = true;
    sdp.feedback = 0.28f;
    sdp.lowCutHz = 300.0f;
    sdp.highCutHz = 5200.0f;
    sdp.wetDryMix = 1.0f; // 100% wet aux bus
    auxDelay_.setParams(sdp);

    masteringChain_.prepare(preparedSampleRate_);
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
        if (track.isReference) continue;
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
        auxReverb_.prepare(preparedSampleRate_);
        auxDelay_.prepare(preparedSampleRate_);
        masteringChain_.prepare(preparedSampleRate_);
    }

    const size_t nFrames = std::min(frameCount, kMaxBlockFrames);
    std::fill_n(accumL_.data(), nFrames, 0.0);
    std::fill_n(accumR_.data(), nFrames, 0.0);
    std::fill_n(auxReverbBuf_.data(), nFrames * 2, 0.0f);
    std::fill_n(auxDelayBuf_.data(), nFrames * 2, 0.0f);

    bool anySolo = false;
    for (const auto& t : snapshot.tracks) {
        if (!t.isReference && t.solo) {
            anySolo = true;
            break;
        }
    }

    statsOut.masterPeakL = 0.0f;
    statsOut.masterPeakR = 0.0f;
    statsOut.masterRmsL = 0.0f;
    statsOut.masterRmsR = 0.0f;
    statsOut.masterMomentaryLufs = -70.0f;
    statsOut.masterShortTermLufs = -70.0f;
    statsOut.masterTruePeakDb = -90.0f;
    statsOut.masterLimiterGrDb = 0.0f;
    statsOut.masterClipping = false;
    statsOut.trackCount = static_cast<uint32_t>(std::min(snapshot.tracks.size(), kMaxTelemetryTracks));

    const int64_t blockStart = playheadSamples;
    const int64_t blockEnd = playheadSamples + static_cast<int64_t>(nFrames);
    const int64_t blockMid = blockStart + static_cast<int64_t>(nFrames / 2);

    bool anyAuxReverbSend = false;
    bool anyAuxDelaySend = false;

    for (size_t ti = 0; ti < snapshot.tracks.size(); ++ti) {
        const TrackState& track = snapshot.tracks[ti];

        bool audible = false;
        if (snapshot.referenceAuditionActive) {
            audible = track.isReference && !track.mute;
        } else {
            audible = !track.isReference && !track.mute && (!anySolo || track.solo);
        }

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

            if (!track.isReference) {
                if (TrackEffectsChain* chain = acquireTrackChain(track.id)) {
                    chain->setParams(track.effects);
                    chain->processBlock(trackBuf_.data(), nFrames, gainReductionDb);
                }
            }

            const float autoVolDb = evalAutomationLane(track.automation, "volumeDb", blockMid, track.volumeDb);
            const float autoPan = std::clamp(evalAutomationLane(track.automation, "pan", blockMid, track.pan), -1.0f, 1.0f);
            const float autoRevSend = std::clamp(evalAutomationLane(track.automation, "sendReverb", blockMid, track.sendReverb), 0.0f, 1.0f);
            const float autoDlySend = std::clamp(evalAutomationLane(track.automation, "sendDelay", blockMid, track.sendDelay), 0.0f, 1.0f);

            const float trackGain = dbToLinear(autoVolDb);
            float panL = 1.0f;
            float panR = 1.0f;
            equalPowerPan(autoPan, panL, panR);
            const double gainL = static_cast<double>(trackGain * panL);
            const double gainR = static_cast<double>(trackGain * panR);

            if (!track.isReference && autoRevSend > 1e-4f) anyAuxReverbSend = true;
            if (!track.isReference && autoDlySend > 1e-4f) anyAuxDelaySend = true;

            for (size_t i = 0; i < nFrames; ++i) {
                const double sL = static_cast<double>(trackBuf_[i * 2 + 0]) * gainL;
                const double sR = static_cast<double>(trackBuf_[i * 2 + 1]) * gainR;
                accumL_[i] += sL;
                accumR_[i] += sR;

                if (!track.isReference && autoRevSend > 1e-4f) {
                    auxReverbBuf_[i * 2 + 0] += static_cast<float>(sL) * autoRevSend;
                    auxReverbBuf_[i * 2 + 1] += static_cast<float>(sR) * autoRevSend;
                }
                if (!track.isReference && autoDlySend > 1e-4f) {
                    auxDelayBuf_[i * 2 + 0] += static_cast<float>(sL) * autoDlySend;
                    auxDelayBuf_[i * 2 + 1] += static_cast<float>(sR) * autoDlySend;
                }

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

    if (!snapshot.referenceAuditionActive) {
        if (anyAuxReverbSend) {
            auxReverb_.processBlock(auxReverbBuf_.data(), nFrames);
            for (size_t i = 0; i < nFrames; ++i) {
                accumL_[i] += static_cast<double>(auxReverbBuf_[i * 2 + 0]);
                accumR_[i] += static_cast<double>(auxReverbBuf_[i * 2 + 1]);
            }
        }
        if (anyAuxDelaySend) {
            auxDelay_.processBlock(auxDelayBuf_.data(), nFrames);
            for (size_t i = 0; i < nFrames; ++i) {
                accumL_[i] += static_cast<double>(auxDelayBuf_[i * 2 + 0]);
                accumR_[i] += static_cast<double>(auxDelayBuf_[i * 2 + 1]);
            }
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
    for (size_t i = 0; i < nFrames; ++i) {
        masterBlock_[i * 2 + 0] = sanitizeSample(static_cast<float>(accumL_[i] * masterGain));
        masterBlock_[i * 2 + 1] = sanitizeSample(static_cast<float>(accumR_[i] * masterGain));
    }

    // Apply Mastering Chain (automatically bypassed during uncolored Reference A/B audition)
    MasteringParams effMaster = snapshot.mastering;
    if (snapshot.referenceAuditionActive) {
        effMaster.bypassAll = true;
    }
    masteringChain_.setParams(effMaster);
    masteringChain_.processBlock(
        masterBlock_.data(),
        nFrames,
        statsOut.masterLimiterGrDb,
        statsOut.masterTruePeakDb,
        statsOut.masterMomentaryLufs,
        statsOut.masterShortTermLufs
    );

    double masterSqL = 0.0;
    double masterSqR = 0.0;
    for (size_t i = 0; i < nFrames; ++i) {
        const float outL = sanitizeSample(masterBlock_[i * 2 + 0]);
        const float outR = sanitizeSample(masterBlock_[i * 2 + 1]);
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
