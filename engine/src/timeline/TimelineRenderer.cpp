#include "vb/timeline/TimelineRenderer.h"

#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>
#include <limits>

namespace vb {

namespace {

bool hasAutomationLane(const std::vector<AutomationLane>& lanes, const char* paramName) noexcept {
    for (const auto& lane : lanes) {
        if (lane.param == paramName && !lane.points.empty()) return true;
    }
    return false;
}

float evalAutomationLane(
    const std::vector<AutomationLane>& lanes,
    const char* paramName,
    int64_t samplePos,
    float defaultVal
) noexcept {
    for (const auto& lane : lanes) {
        if (lane.param != paramName || lane.points.empty()) continue;
        const auto& pts = lane.points;
        if (samplePos <= pts.front().samplePos) {
            return std::isfinite(pts.front().value) ? pts.front().value : defaultVal;
        }
        if (samplePos >= pts.back().samplePos) {
            return std::isfinite(pts.back().value) ? pts.back().value : defaultVal;
        }
        // Binary search on sorted automation points
        auto it = std::lower_bound(
            pts.begin(),
            pts.end(),
            samplePos,
            [](const AutomationPoint& p, int64_t target) noexcept {
                return p.samplePos < target;
            }
        );
        if (it == pts.begin()) {
            return std::isfinite(it->value) ? it->value : defaultVal;
        }
        if (it == pts.end()) {
            return std::isfinite(pts.back().value) ? pts.back().value : defaultVal;
        }
        const auto prev = it - 1;
        const double span = static_cast<double>(it->samplePos) - static_cast<double>(prev->samplePos);
        const float v0 = std::isfinite(prev->value) ? prev->value : defaultVal;
        const float v1 = std::isfinite(it->value) ? it->value : defaultVal;
        if (span <= 0.0) return v1;
        const double frac = std::clamp(
            (static_cast<double>(samplePos) - static_cast<double>(prev->samplePos)) / span,
            0.0,
            1.0
        );
        return static_cast<float>(static_cast<double>(v0) + frac * (static_cast<double>(v1) - static_cast<double>(v0)));
    }
    return defaultVal;
}

int64_t safeAddInt64(int64_t a, int64_t b) noexcept {
    if (b > 0 && a > std::numeric_limits<int64_t>::max() - b) {
        return std::numeric_limits<int64_t>::max();
    }
    if (b < 0 && a < std::numeric_limits<int64_t>::min() - b) {
        return std::numeric_limits<int64_t>::min();
    }
    return a + b;
}

} // namespace

TimelineRenderer::TimelineRenderer(uint32_t sampleRate) {
    accumL_.resize(kMaxBlockFrames, 0.0);
    accumR_.resize(kMaxBlockFrames, 0.0);
    trackBuf_.resize(kMaxBlockFrames * 2, 0.0f);
    auxReverbBuf_.resize(kMaxBlockFrames * 2, 0.0f);
    auxDelayBuf_.resize(kMaxBlockFrames * 2, 0.0f);
    masterBlock_.resize(kMaxBlockFrames * 2, 0.0f);
    prepare(sampleRate);
}

void TimelineRenderer::prepare(uint32_t sampleRate) {
    preparedSampleRate_ = clampSampleRate(sampleRate);
    lastSnapshotVersion_ = 0;
    auxReverbActive_ = false;
    auxDelayActive_ = false;
    auxReverbQuietFrames_ = 0;
    auxDelayQuietFrames_ = 0;

    for (auto& slot : chainSlots_) {
        slot.inUse = false;
        slot.wasAudible = false;
        slot.trackId = 0;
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

void TimelineRenderer::releaseOrphanedTrackChains(const EngineSnapshot& snapshot) noexcept {
    for (auto& slot : chainSlots_) {
        if (!slot.inUse) continue;
        bool found = false;
        for (const auto& tr : snapshot.tracks) {
            if (!tr.isReference && tr.id == slot.trackId) {
                found = true;
                break;
            }
        }
        if (!found) {
            slot.inUse = false;
            slot.wasAudible = false;
            slot.trackId = 0;
            slot.chain.reset();
        }
    }
}

TimelineRenderer::TrackChainSlot* TimelineRenderer::findTrackSlot(uint64_t trackId) noexcept {
    for (auto& slot : chainSlots_) {
        if (slot.inUse && slot.trackId == trackId) return &slot;
    }
    return nullptr;
}

TimelineRenderer::TrackChainSlot* TimelineRenderer::acquireTrackSlot(uint64_t trackId) noexcept {
    TrackChainSlot* firstFree = nullptr;
    for (auto& slot : chainSlots_) {
        if (slot.inUse && slot.trackId == trackId) return &slot;
        if (!slot.inUse && !firstFree) firstFree = &slot;
    }
    if (firstFree) {
        firstFree->inUse = true;
        firstFree->wasAudible = false;
        firstFree->trackId = trackId;
        firstFree->chain.reset();
        return firstFree;
    }
    return nullptr;
}

int64_t TimelineRenderer::computeProjectEndSample(const EngineSnapshot& snapshot) noexcept {
    int64_t maxEnd = 0;
    for (const auto& track : snapshot.tracks) {
        if (track.isReference) continue;
        for (const auto& clip : track.clips) {
            if (clip.muted || clip.durationSamples <= 0) continue;
            const int64_t clipEnd = safeAddInt64(clip.timelineStartSamples, clip.durationSamples);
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
    statsOut = RenderBlockStats{};
    if (frameCount == 0 || !outInterleavedStereo) return;

    if (frameCount <= kMaxBlockFrames) {
        renderSingleChunk(snapshot, playheadSamples, outInterleavedStereo, frameCount, statsOut, metroState, includeMetronome);
        return;
    }

    // Handle arbitrarily large frameCount without RT allocation or truncation
    double accumMasterSqL = 0.0;
    double accumMasterSqR = 0.0;
    std::array<double, kMaxTelemetryTracks> trackSqL{};
    std::array<double, kMaxTelemetryTracks> trackSqR{};
    const double totalFramesD = static_cast<double>(frameCount);

    size_t offset = 0;
    int64_t pos = playheadSamples;
    while (offset < frameCount) {
        const size_t n = std::min(kMaxBlockFrames, frameCount - offset);
        RenderBlockStats chunkStats{};
        renderSingleChunk(
            snapshot,
            pos,
            outInterleavedStereo + offset * 2,
            n,
            chunkStats,
            metroState,
            includeMetronome
        );
        const double nD = static_cast<double>(n);
        statsOut.masterPeakL = std::max(statsOut.masterPeakL, chunkStats.masterPeakL);
        statsOut.masterPeakR = std::max(statsOut.masterPeakR, chunkStats.masterPeakR);
        accumMasterSqL += static_cast<double>(chunkStats.masterRmsL) * static_cast<double>(chunkStats.masterRmsL) * nD;
        accumMasterSqR += static_cast<double>(chunkStats.masterRmsR) * static_cast<double>(chunkStats.masterRmsR) * nD;
        statsOut.masterMomentaryLufs = chunkStats.masterMomentaryLufs;
        statsOut.masterShortTermLufs = chunkStats.masterShortTermLufs;
        statsOut.masterTruePeakDb = std::max(statsOut.masterTruePeakDb, chunkStats.masterTruePeakDb);
        statsOut.masterLimiterGrDb = std::max(statsOut.masterLimiterGrDb, chunkStats.masterLimiterGrDb);
        statsOut.masterClipping = statsOut.masterClipping || chunkStats.masterClipping;
        statsOut.trackCount = chunkStats.trackCount;
        for (uint32_t ti = 0; ti < chunkStats.trackCount && ti < kMaxTelemetryTracks; ++ti) {
            auto& dst = statsOut.trackMeters[ti];
            const auto& src = chunkStats.trackMeters[ti];
            dst.trackId = src.trackId;
            dst.peakL = std::max(dst.peakL, src.peakL);
            dst.peakR = std::max(dst.peakR, src.peakR);
            dst.gainReductionDb = std::max(dst.gainReductionDb, src.gainReductionDb);
            trackSqL[ti] += static_cast<double>(src.rmsL) * static_cast<double>(src.rmsL) * nD;
            trackSqR[ti] += static_cast<double>(src.rmsR) * static_cast<double>(src.rmsR) * nD;
        }
        pos = safeAddInt64(pos, static_cast<int64_t>(n));
        offset += n;
    }

    statsOut.masterRmsL = static_cast<float>(std::sqrt(accumMasterSqL / totalFramesD));
    statsOut.masterRmsR = static_cast<float>(std::sqrt(accumMasterSqR / totalFramesD));
    for (uint32_t ti = 0; ti < statsOut.trackCount && ti < kMaxTelemetryTracks; ++ti) {
        statsOut.trackMeters[ti].rmsL = static_cast<float>(std::sqrt(trackSqL[ti] / totalFramesD));
        statsOut.trackMeters[ti].rmsR = static_cast<float>(std::sqrt(trackSqR[ti] / totalFramesD));
    }
}

void TimelineRenderer::renderSingleChunk(
    const EngineSnapshot& snapshot,
    int64_t playheadSamples,
    float* outInterleavedStereo,
    size_t nFrames,
    RenderBlockStats& statsOut,
    MetronomeState& metroState,
    bool includeMetronome
) noexcept {
    // Reclaim insert FX slots whenever tracks are removed in a new snapshot (zero RT allocation).
    if (snapshot.version != lastSnapshotVersion_) {
        lastSnapshotVersion_ = snapshot.version;
        releaseOrphanedTrackChains(snapshot);
    }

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
    const int64_t blockEnd = safeAddInt64(playheadSamples, static_cast<int64_t>(nFrames));
    const int64_t blockLast = (nFrames > 1) ? safeAddInt64(playheadSamples, static_cast<int64_t>(nFrames - 1)) : blockStart;
    const double invRamp = (nFrames > 1) ? (1.0 / static_cast<double>(nFrames - 1)) : 0.0;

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

        if (!audible) {
            if (!track.isReference) {
                if (TrackChainSlot* slot = findTrackSlot(track.id)) {
                    if (slot->wasAudible) {
                        slot->chain.reset();
                        slot->wasAudible = false;
                    }
                }
            }
        } else {
            std::fill_n(trackBuf_.data(), nFrames * 2, 0.0f);

            for (const auto& clip : track.clips) {
                if (clip.muted || clip.durationSamples <= 0) continue;
                const int64_t clipStart = clip.timelineStartSamples;
                const int64_t clipEnd = safeAddInt64(clip.timelineStartSamples, clip.durationSamples);
                if (clipEnd <= blockStart || clipStart >= blockEnd) continue;

                const auto srcIt = snapshot.sources.find(clip.sourceId);
                if (srcIt == snapshot.sources.end() || !srcIt->second || !srcIt->second->isValid()) continue;
                const AudioBuffer& buf = *srcIt->second;
                const size_t validFrames = buf.validFrameCount();
                if (validFrames == 0) continue;

                const int64_t overlapStart = std::max(blockStart, clipStart);
                const int64_t overlapEnd = std::min(blockEnd, clipEnd);
                const float clipLinGain = dbToLinear(clip.gainDb);

                for (int64_t tlPos = overlapStart; tlPos < overlapEnd; ++tlPos) {
                    const int64_t relInClip = tlPos - clipStart;
                    if (relInClip < 0) continue;
                    if (clip.sourceOffsetSamples > std::numeric_limits<int64_t>::max() - relInClip) continue;
                    const int64_t srcIdx = clip.sourceOffsetSamples + relInClip;
                    if (srcIdx < 0 || static_cast<size_t>(srcIdx) >= validFrames) continue;

                    float env = clipLinGain;
                    if (clip.fadeInSamples > 0 && relInClip < clip.fadeInSamples) {
                        const float t = static_cast<float>(static_cast<double>(relInClip) / static_cast<double>(clip.fadeInSamples));
                        env *= evalFade(t, clip.fadeCurve);
                    }
                    if (clip.fadeOutSamples > 0) {
                        const int64_t distFromEnd = clip.durationSamples - 1 - relInClip;
                        if (distFromEnd >= 0 && distFromEnd < clip.fadeOutSamples) {
                            const float t = static_cast<float>(static_cast<double>(distFromEnd) / static_cast<double>(clip.fadeOutSamples));
                            env *= evalFade(t, clip.fadeCurve);
                        }
                    }

                    const size_t outIdx = static_cast<size_t>(tlPos - blockStart);
                    const size_t sampleBase = static_cast<size_t>(srcIdx) * buf.channels;
                    const float inL = sanitizeSample(buf.samples[sampleBase + 0]);
                    const float inR = (buf.channels > 1)
                        ? sanitizeSample(buf.samples[sampleBase + 1])
                        : inL;

                    trackBuf_[outIdx * 2 + 0] += inL * env;
                    trackBuf_[outIdx * 2 + 1] += inR * env;
                }
            }

            if (!track.isReference) {
                if (TrackChainSlot* slot = acquireTrackSlot(track.id)) {
                    slot->wasAudible = true;
                    slot->chain.setParams(track.effects);
                    slot->chain.processBlock(trackBuf_.data(), nFrames, gainReductionDb);
                }
            }

            const float baseVolDb = clampFinite(track.volumeDb, kMinGainDb, kMaxGainDb, 0.0f);
            const float basePan = clampFinite(track.pan, -1.0f, 1.0f, 0.0f);
            const float baseRev = clampFinite(track.sendReverb, 0.0f, 1.0f, 0.0f);
            const float baseDly = clampFinite(track.sendDelay, 0.0f, 1.0f, 0.0f);

            const bool animVol = hasAutomationLane(track.automation, "volumeDb");
            const bool animPan = hasAutomationLane(track.automation, "pan");
            const bool animRev = hasAutomationLane(track.automation, "sendReverb");
            const bool animDly = hasAutomationLane(track.automation, "sendDelay");

            const float vol0 = animVol ? clampFinite(evalAutomationLane(track.automation, "volumeDb", blockStart, baseVolDb), kMinGainDb, kMaxGainDb, baseVolDb) : baseVolDb;
            const float vol1 = animVol ? clampFinite(evalAutomationLane(track.automation, "volumeDb", blockLast, baseVolDb), kMinGainDb, kMaxGainDb, baseVolDb) : vol0;
            const float pan0 = animPan ? clampFinite(evalAutomationLane(track.automation, "pan", blockStart, basePan), -1.0f, 1.0f, basePan) : basePan;
            const float pan1 = animPan ? clampFinite(evalAutomationLane(track.automation, "pan", blockLast, basePan), -1.0f, 1.0f, basePan) : pan0;
            const float rev0 = animRev ? clampFinite(evalAutomationLane(track.automation, "sendReverb", blockStart, baseRev), 0.0f, 1.0f, baseRev) : baseRev;
            const float rev1 = animRev ? clampFinite(evalAutomationLane(track.automation, "sendReverb", blockLast, baseRev), 0.0f, 1.0f, baseRev) : rev0;
            const float dly0 = animDly ? clampFinite(evalAutomationLane(track.automation, "sendDelay", blockStart, baseDly), 0.0f, 1.0f, baseDly) : baseDly;
            const float dly1 = animDly ? clampFinite(evalAutomationLane(track.automation, "sendDelay", blockLast, baseDly), 0.0f, 1.0f, baseDly) : dly0;

            float panL0 = 1.0f, panR0 = 1.0f;
            float panL1 = 1.0f, panR1 = 1.0f;
            equalPowerPan(pan0, panL0, panR0);
            equalPowerPan(pan1, panL1, panR1);

            const double gainL0 = static_cast<double>(dbToLinear(vol0) * panL0);
            const double gainR0 = static_cast<double>(dbToLinear(vol0) * panR0);
            const double gainL1 = static_cast<double>(dbToLinear(vol1) * panL1);
            const double gainR1 = static_cast<double>(dbToLinear(vol1) * panR1);
            const double dGainL = (gainL1 - gainL0) * invRamp;
            const double dGainR = (gainR1 - gainR0) * invRamp;
            const double dRev = (static_cast<double>(rev1) - static_cast<double>(rev0)) * invRamp;
            const double dDly = (static_cast<double>(dly1) - static_cast<double>(dly0)) * invRamp;

            const bool sendRevThisTrack = !track.isReference && (rev0 > 1e-4f || rev1 > 1e-4f);
            const bool sendDlyThisTrack = !track.isReference && (dly0 > 1e-4f || dly1 > 1e-4f);
            if (sendRevThisTrack) anyAuxReverbSend = true;
            if (sendDlyThisTrack) anyAuxDelaySend = true;

            double gL = gainL0;
            double gR = gainR0;
            double rS = static_cast<double>(rev0);
            double dS = static_cast<double>(dly0);

            for (size_t i = 0; i < nFrames; ++i) {
                const double sL = static_cast<double>(sanitizeSample(trackBuf_[i * 2 + 0])) * gL;
                const double sR = static_cast<double>(sanitizeSample(trackBuf_[i * 2 + 1])) * gR;
                accumL_[i] += sL;
                accumR_[i] += sR;

                if (sendRevThisTrack) {
                    const float rsF = static_cast<float>(rS);
                    auxReverbBuf_[i * 2 + 0] += static_cast<float>(sL) * rsF;
                    auxReverbBuf_[i * 2 + 1] += static_cast<float>(sR) * rsF;
                }
                if (sendDlyThisTrack) {
                    const float dsF = static_cast<float>(dS);
                    auxDelayBuf_[i * 2 + 0] += static_cast<float>(sL) * dsF;
                    auxDelayBuf_[i * 2 + 1] += static_cast<float>(sR) * dsF;
                }

                const float fL = static_cast<float>(sL);
                const float fR = static_cast<float>(sR);
                trackPeakL = std::max(trackPeakL, std::abs(fL));
                trackPeakR = std::max(trackPeakR, std::abs(fR));
                trackSqL += sL * sL;
                trackSqR += sR * sR;

                gL += dGainL;
                gR += dGainR;
                rS += dRev;
                dS += dDly;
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
            auxReverbActive_ = true;
            auxReverbQuietFrames_ = 0;
        }
        if (auxReverbActive_) {
            auxReverb_.processBlock(auxReverbBuf_.data(), nFrames);
            float tailPeak = 0.0f;
            for (size_t i = 0; i < nFrames; ++i) {
                const float rL = sanitizeSample(auxReverbBuf_[i * 2 + 0]);
                const float rR = sanitizeSample(auxReverbBuf_[i * 2 + 1]);
                accumL_[i] += static_cast<double>(rL);
                accumR_[i] += static_cast<double>(rR);
                tailPeak = std::max(tailPeak, std::max(std::abs(rL), std::abs(rR)));
            }
            if (!anyAuxReverbSend && tailPeak < 1e-5f) {
                auxReverbQuietFrames_ += nFrames;
                if (auxReverbQuietFrames_ >= static_cast<size_t>(preparedSampleRate_ / 2)) {
                    auxReverb_.reset();
                    auxReverbActive_ = false;
                    auxReverbQuietFrames_ = 0;
                }
            } else {
                auxReverbQuietFrames_ = 0;
            }
        }

        if (anyAuxDelaySend) {
            auxDelayActive_ = true;
            auxDelayQuietFrames_ = 0;
        }
        if (auxDelayActive_) {
            auxDelay_.processBlock(auxDelayBuf_.data(), nFrames);
            float tailPeak = 0.0f;
            for (size_t i = 0; i < nFrames; ++i) {
                const float dL = sanitizeSample(auxDelayBuf_[i * 2 + 0]);
                const float dR = sanitizeSample(auxDelayBuf_[i * 2 + 1]);
                accumL_[i] += static_cast<double>(dL);
                accumR_[i] += static_cast<double>(dR);
                tailPeak = std::max(tailPeak, std::max(std::abs(dL), std::abs(dR)));
            }
            if (!anyAuxDelaySend && tailPeak < 1e-5f) {
                auxDelayQuietFrames_ += nFrames;
                if (auxDelayQuietFrames_ >= static_cast<size_t>(preparedSampleRate_)) {
                    auxDelay_.reset();
                    auxDelayActive_ = false;
                    auxDelayQuietFrames_ = 0;
                }
            } else {
                auxDelayQuietFrames_ = 0;
            }
        }
    }

    if (includeMetronome && snapshot.metronomeEnabled) {
        const uint32_t sr = preparedSampleRate_;
        const double safeBpm = clampFiniteD(snapshot.tempoBpm, 20.0, 999.0, 120.0);
        const double samplesPerBeat = (60.0 / safeBpm) * static_cast<double>(sr);
        const float clickAmp = dbToLinear(snapshot.metronomeVolumeDb) * 0.5f;
        const float decay = std::exp(-288.0f / static_cast<float>(sr));
        for (size_t i = 0; i < nFrames; ++i) {
            const int64_t pos = safeAddInt64(blockStart, static_cast<int64_t>(i));
            if (pos >= 0 && samplesPerBeat > 1.0) {
                const int64_t beatIdx = static_cast<int64_t>(std::floor(static_cast<double>(pos) / samplesPerBeat));
                if (beatIdx != metroState.lastBeatIndex) {
                    metroState.lastBeatIndex = beatIdx;
                    metroState.samplesRemaining = std::max<int32_t>(1, static_cast<int32_t>(sr / 40));
                    const float freq = (beatIdx % 4 == 0) ? 1200.0f : 800.0f;
                    metroState.phase = 0.0f;
                    metroState.phaseInc = (2.0f * kPi * freq) / static_cast<float>(sr);
                    metroState.env = 1.0f;
                }
            }
            if (metroState.samplesRemaining > 0) {
                const float clickSample = std::sin(metroState.phase) * metroState.env * clickAmp;
                accumL_[i] += static_cast<double>(clickSample);
                accumR_[i] += static_cast<double>(clickSample);
                metroState.phase += metroState.phaseInc;
                if (metroState.phase > 2.0f * kPi) metroState.phase -= 2.0f * kPi;
                metroState.env *= decay;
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
