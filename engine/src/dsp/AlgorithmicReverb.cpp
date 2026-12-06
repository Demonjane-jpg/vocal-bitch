#include "vb/dsp/AlgorithmicReverb.h"
#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>

namespace vb {

namespace {
// Prime-weighted comb spacings scaled around 44.1 kHz to reduce modal overlap.
constexpr std::array<size_t, AlgorithmicReverb::kNumCombs> kCombTunings44k = {
    1117, 1193, 1279, 1361, 1427, 1493, 1559, 1621
};
constexpr std::array<size_t, AlgorithmicReverb::kNumAllpass> kAllpassTunings44k = {
    557, 443, 347, 227
};
constexpr std::array<float, AlgorithmicReverb::kNumCombs> kLfoRatesHz = {
    0.37f, 0.47f, 0.59f, 0.67f, 0.73f, 0.83f, 0.91f, 1.03f
};
constexpr std::array<float, AlgorithmicReverb::kNumEarlyTaps> kErTimesMsL = {
    6.7f, 11.9f, 17.3f, 23.8f, 30.9f, 38.4f
};
constexpr std::array<float, AlgorithmicReverb::kNumEarlyTaps> kErTimesMsR = {
    8.1f, 13.7f, 19.6f, 26.2f, 33.5f, 41.1f
};
constexpr std::array<float, AlgorithmicReverb::kNumEarlyTaps> kErGains = {
    0.42f, -0.34f, 0.28f, -0.22f, 0.18f, -0.14f
};
constexpr size_t kStereoSpread = 29;
constexpr size_t kModHeadroom = 24;

inline float readInterpolatedComb(const std::vector<float>& buf, size_t writeIdx, float delaySamples) noexcept {
    const size_t n = buf.size();
    const float maxDelay = static_cast<float>(n - 2);
    const float d = std::clamp(delaySamples, 1.0f, maxDelay);
    const size_t dInt = static_cast<size_t>(d);
    const float frac = d - static_cast<float>(dInt);
    const size_t i0 = (writeIdx + n - dInt) % n;
    const size_t i1 = (i0 + n - 1) % n;
    return buf[i0] + (buf[i1] - buf[i0]) * frac;
}
} // namespace

void AlgorithmicReverb::prepare(uint32_t sampleRate) {
    sampleRate_ = clampSampleRate(sampleRate);
    const double scale = static_cast<double>(sampleRate_) / 44100.0;
    const float srF = static_cast<float>(sampleRate_);

    const size_t maxPreDelay = static_cast<size_t>(sampleRate_ * 0.12) + 8;
    preDelayL_.assign(maxPreDelay, 0.0f);
    preDelayR_.assign(maxPreDelay, 0.0f);
    preDelayIdx_ = 0;

    const size_t erLen = static_cast<size_t>(sampleRate_ * 0.055) + 16;
    erBufL_.assign(erLen, 0.0f);
    erBufR_.assign(erLen, 0.0f);
    erIdx_ = 0;
    for (size_t t = 0; t < kNumEarlyTaps; ++t) {
        erTapsL_[t] = std::clamp<size_t>(static_cast<size_t>(kErTimesMsL[t] * 0.001 * sampleRate_), 1, erLen - 2);
        erTapsR_[t] = std::clamp<size_t>(static_cast<size_t>(kErTimesMsR[t] * 0.001 * sampleRate_), 1, erLen - 2);
    }

    const size_t pad = std::max<size_t>(8, static_cast<size_t>(kModHeadroom * scale));
    const float modDepth = static_cast<float>(std::clamp(5.5 * scale, 1.5, static_cast<double>(pad - 2)));

    for (size_t c = 0; c < kNumCombs; ++c) {
        const size_t baseL = std::max<size_t>(32, static_cast<size_t>(kCombTunings44k[c] * scale));
        const size_t baseR = std::max<size_t>(32, static_cast<size_t>((kCombTunings44k[c] + kStereoSpread) * scale));
        combsL_[c].buf.assign(baseL + pad * 2, 0.0f);
        combsL_[c].baseDelay = baseL;
        combsL_[c].idx = 0;
        combsL_[c].filterStore = 0.0f;
        combsL_[c].lfoPhase = static_cast<float>(c) * 0.78539816f;
        combsL_[c].lfoInc = (2.0f * kPi * kLfoRatesHz[c]) / srF;
        combsL_[c].modDepthSamples = modDepth * (0.75f + 0.05f * static_cast<float>(c));

        combsR_[c].buf.assign(baseR + pad * 2, 0.0f);
        combsR_[c].baseDelay = baseR;
        combsR_[c].idx = 0;
        combsR_[c].filterStore = 0.0f;
        // Quadrature offset between L and R gives wide, lush, phase-rich vocal plate stereo image.
        combsR_[c].lfoPhase = static_cast<float>(c) * 0.78539816f + 1.57079633f;
        combsR_[c].lfoInc = (2.0f * kPi * (kLfoRatesHz[c] * 1.07f)) / srF;
        combsR_[c].modDepthSamples = modDepth * (0.75f + 0.05f * static_cast<float>(c));
    }

    for (size_t a = 0; a < kNumAllpass; ++a) {
        const size_t lenL = std::max<size_t>(16, static_cast<size_t>(kAllpassTunings44k[a] * scale));
        const size_t lenR = std::max<size_t>(16, static_cast<size_t>((kAllpassTunings44k[a] + kStereoSpread) * scale));
        allpassL_[a].buf.assign(lenL, 0.0f);
        allpassL_[a].idx = 0;
        allpassR_[a].buf.assign(lenR, 0.0f);
        allpassR_[a].idx = 0;
    }

    inputLowCut_.prepare(sampleRate_);
    tailHighCut_.prepare(sampleRate_);
    setParams(params_);
}

void AlgorithmicReverb::reset() noexcept {
    std::fill(preDelayL_.begin(), preDelayL_.end(), 0.0f);
    std::fill(preDelayR_.begin(), preDelayR_.end(), 0.0f);
    preDelayIdx_ = 0;
    std::fill(erBufL_.begin(), erBufL_.end(), 0.0f);
    std::fill(erBufR_.begin(), erBufR_.end(), 0.0f);
    erIdx_ = 0;
    for (size_t c = 0; c < kNumCombs; ++c) {
        std::fill(combsL_[c].buf.begin(), combsL_[c].buf.end(), 0.0f);
        combsL_[c].idx = 0;
        combsL_[c].filterStore = 0.0f;
        combsL_[c].lfoPhase = static_cast<float>(c) * 0.78539816f;
        std::fill(combsR_[c].buf.begin(), combsR_[c].buf.end(), 0.0f);
        combsR_[c].idx = 0;
        combsR_[c].filterStore = 0.0f;
        combsR_[c].lfoPhase = static_cast<float>(c) * 0.78539816f + 1.57079633f;
    }
    for (auto& a : allpassL_) {
        std::fill(a.buf.begin(), a.buf.end(), 0.0f);
        a.idx = 0;
    }
    for (auto& a : allpassR_) {
        std::fill(a.buf.begin(), a.buf.end(), 0.0f);
        a.idx = 0;
    }
    inputLowCut_.reset();
    tailHighCut_.reset();
}

void AlgorithmicReverb::setParams(const AlgorithmicReverbParams& params) noexcept {
    const bool reEnabled = !params_.enabled && params.enabled;
    params_ = params;
    if (reEnabled) {
        reset();
    }
    const double lowCut = clampFiniteD(static_cast<double>(params_.lowCutHz), 20.0, 2000.0, 220.0);
    inputLowCut_.configure(BiquadType::HighPass, lowCut, 0.0, kInvSqrt2D);
    // Gentle silky high-frequency rolloff in the wet path keeps sibilants out of the tail.
    const double damp = clampFiniteD(static_cast<double>(params_.damping), 0.0, 1.0, 0.45);
    const double tailCutoff = std::clamp(11500.0 - damp * 6500.0, 3200.0, 14000.0);
    tailHighCut_.configure(BiquadType::LowPass, tailCutoff, 0.0, 0.65);
}

void AlgorithmicReverb::processBlock(float* interleavedStereo, size_t frameCount) noexcept {
    if (!params_.enabled || !interleavedStereo || frameCount == 0 || preDelayL_.size() < 4 || erBufL_.size() < 4) return;

    const float sr = static_cast<float>(sampleRate_);
    const float room = clampFinite(params_.roomSize, 0.0f, 1.0f, 0.55f);
    const float feedback = 0.68f + room * 0.285f;
    // Sample-rate-independent damping coefficient calibrated against 44.1 kHz reference.
    const float damp44 = clampFinite(params_.damping, 0.0f, 1.0f, 0.45f) * 0.55f;
    const float damp1 = (damp44 > 1e-6f) ? std::pow(damp44, 44100.0f / sr) : 0.0f;
    const float damp2 = 1.0f - damp1;
    const float width = clampFinite(params_.width, 0.0f, 1.0f, 0.85f);
    const float wet = clampFinite(params_.wetDryMix, 0.0f, 1.0f, 0.20f);
    const float dryGain = 1.0f - wet; // True 100% wet at wetDryMix == 1.0 (zero dry leak on aux sends).
    const float wetScale = 0.095f;
    const float wet1 = wet * (0.5f + width * 0.5f) * wetScale;
    const float wet2 = wet * (0.5f - width * 0.5f) * wetScale;
    const float erWet = wet * 0.16f;

    const size_t preBufLen = preDelayL_.size();
    const size_t erLen = erBufL_.size();
    const float safePreMs = clampFinite(params_.preDelayMs, 0.0f, 120.0f, 22.0f);
    const size_t preSamples = std::min<size_t>(
        static_cast<size_t>(safePreMs * 0.001f * sr),
        preBufLen - 2
    );

    constexpr float kTwoPi = 2.0f * kPi;

    for (size_t i = 0; i < frameCount; ++i) {
        const float dryL = sanitizeSample(interleavedStereo[i * 2 + 0]);
        const float dryR = sanitizeSample(interleavedStereo[i * 2 + 1]);

        float inL = dryL;
        float inR = dryR;
        inputLowCut_.processStereo(inL, inR);

        // Preserve stereo imaging across pre-delay with gentle cross-feed for dense tails.
        preDelayL_[preDelayIdx_] = sanitizeSample(inL * 0.72f + inR * 0.28f);
        preDelayR_[preDelayIdx_] = sanitizeSample(inR * 0.72f + inL * 0.28f);
        const size_t preRead = (preDelayIdx_ + preBufLen - preSamples) % preBufLen;
        const float delayedInL = preDelayL_[preRead];
        const float delayedInR = preDelayR_[preRead];
        preDelayIdx_ = (preDelayIdx_ + 1) % preBufLen;

        // Early reflections add warm natural studio space before the late diffuse tail blooms.
        erBufL_[erIdx_] = delayedInL;
        erBufR_[erIdx_] = delayedInR;
        float earlyL = 0.0f;
        float earlyR = 0.0f;
        for (size_t t = 0; t < kNumEarlyTaps; ++t) {
            const float g = kErGains[t];
            const float tapL = erBufL_[(erIdx_ + erLen - erTapsL_[t]) % erLen];
            const float tapR = erBufR_[(erIdx_ + erLen - erTapsR_[t]) % erLen];
            earlyL += (tapL * 0.78f + tapR * 0.22f) * g;
            earlyR += (tapR * 0.78f + tapL * 0.22f) * g;
        }
        erIdx_ = (erIdx_ + 1) % erLen;

        const float feedL = sanitizeSample(delayedInL + earlyR * 0.18f);
        const float feedR = sanitizeSample(delayedInR + earlyL * 0.18f);

        float outL = 0.0f;
        float outR = 0.0f;

        for (size_t c = 0; c < kNumCombs; ++c) {
            auto& cl = combsL_[c];
            const float modL = std::sin(cl.lfoPhase) * cl.modDepthSamples;
            cl.lfoPhase += cl.lfoInc;
            if (cl.lfoPhase >= kTwoPi) cl.lfoPhase -= kTwoPi;
            const float yL = readInterpolatedComb(cl.buf, cl.idx, static_cast<float>(cl.baseDelay) + modL);
            cl.filterStore = sanitizeSample(yL * damp2 + cl.filterStore * damp1);
            cl.buf[cl.idx] = sanitizeSample(feedL + cl.filterStore * feedback);
            cl.idx = (cl.idx + 1) % cl.buf.size();
            outL += yL;

            auto& cr = combsR_[c];
            const float modR = std::sin(cr.lfoPhase) * cr.modDepthSamples;
            cr.lfoPhase += cr.lfoInc;
            if (cr.lfoPhase >= kTwoPi) cr.lfoPhase -= kTwoPi;
            const float yR = readInterpolatedComb(cr.buf, cr.idx, static_cast<float>(cr.baseDelay) + modR);
            cr.filterStore = sanitizeSample(yR * damp2 + cr.filterStore * damp1);
            cr.buf[cr.idx] = sanitizeSample(feedR + cr.filterStore * feedback);
            cr.idx = (cr.idx + 1) % cr.buf.size();
            outR += yR;
        }

        // True unity-gain Schroeder allpass diffusers (H(z) = (z^-M - g)/(1 - g*z^-M)).
        constexpr float kApGain = 0.52f;
        for (size_t a = 0; a < kNumAllpass; ++a) {
            auto& al = allpassL_[a];
            const float bufOutL = al.buf[al.idx];
            const float newBufL = sanitizeSample(outL + bufOutL * kApGain);
            al.buf[al.idx] = newBufL;
            al.idx = (al.idx + 1) % al.buf.size();
            outL = bufOutL - newBufL * kApGain;

            auto& ar = allpassR_[a];
            const float bufOutR = ar.buf[ar.idx];
            const float newBufR = sanitizeSample(outR + bufOutR * kApGain);
            ar.buf[ar.idx] = newBufR;
            ar.idx = (ar.idx + 1) % ar.buf.size();
            outR = bufOutR - newBufR * kApGain;
        }

        float lateL = outL * wet1 + outR * wet2 + earlyL * erWet;
        float lateR = outR * wet1 + outL * wet2 + earlyR * erWet;
        tailHighCut_.processStereo(lateL, lateR);

        interleavedStereo[i * 2 + 0] = sanitizeSample(dryL * dryGain + lateL);
        interleavedStereo[i * 2 + 1] = sanitizeSample(dryR * dryGain + lateR);
    }
}

} // namespace vb
