#include "vb/dsp/VocalEnhancer.h"
#include "vb/core/Types.h"
#include "vb/dsp/BiquadFilter.h"
#include "vb/dsp/Compressor.h"
#include "vb/dsp/DeEsser.h"
#include "vb/dsp/ParametricEQ.h"
#include "vb/dsp/SpectralNoiseReducer.h"

#include <algorithm>
#include <cmath>
#include <vector>

namespace vb {

VocalEnhanceResult VocalEnhancer::enhance(const AudioBuffer& input, const VocalEnhanceConfig& cfg) {
    VocalEnhanceResult res;
    if (!input.isValid()) return res;

    const uint32_t sr = clampSampleRate(input.sampleRate);
    const size_t nFrames = input.validFrameCount();
    const float strength = clampFinite(cfg.strength, 0.0f, 1.0f, 0.72f);
    const float cleanStrength = clampFinite(cfg.cleanStrength, 0.0f, 1.0f, 0.55f);
    const float targetRmsDb = clampFinite(cfg.targetActiveRmsDb, -30.0f, -8.0f, -18.0f);
    const float ceilingDb = clampFinite(cfg.ceilingDb, -6.0f, -0.2f, -1.5f);

    // 1. Analyze input objectively before any processing.
    const ClipAnalysisMetrics pre = SpectralNoiseReducer::analyzeMetrics(input);
    res.inputPeakDb = pre.peakDb;
    res.inputRmsDb = pre.rmsDb;
    res.inputActiveRmsDb = pre.activeRmsDb;
    res.detectedBandwidthHz = pre.detectedBandwidthHz;
    res.inputMudRatio = pre.mudEnergyRatio;
    res.inputAirRatio = pre.airEnergyRatio;

    // Normalize internal working copy to interleaved stereo float32 (matching studio DSP blocks).
    AudioBuffer work;
    work.sampleRate = sr;
    work.channels = 2;
    work.frameCount = nFrames;
    work.samples.resize(nFrames * 2, 0.0f);
    if (input.channels == 1) {
        for (size_t i = 0; i < nFrames; ++i) {
            const float s = sanitizeSample(input.samples[i]);
            work.samples[i * 2 + 0] = s;
            work.samples[i * 2 + 1] = s;
        }
    } else {
        for (size_t i = 0; i < nFrames; ++i) {
            work.samples[i * 2 + 0] = sanitizeSample(input.samples[i * input.channels + 0]);
            work.samples[i * 2 + 1] = sanitizeSample(input.samples[i * input.channels + 1]);
        }
    }

    // 2. Remove DC offset before gain staging / denoising.
    double sumL = 0.0;
    double sumR = 0.0;
    for (size_t i = 0; i < nFrames; ++i) {
        sumL += static_cast<double>(work.samples[i * 2 + 0]);
        sumR += static_cast<double>(work.samples[i * 2 + 1]);
    }
    const float dcL = static_cast<float>(sumL / static_cast<double>(nFrames));
    const float dcR = static_cast<float>(sumR / static_cast<double>(nFrames));
    for (size_t i = 0; i < nFrames; ++i) {
        work.samples[i * 2 + 0] = sanitizeSample(work.samples[i * 2 + 0] - dcL);
        work.samples[i * 2 + 1] = sanitizeSample(work.samples[i * 2 + 1] - dcR);
    }

    // 3. Adaptive auto-profile MMSE spectral denoising (only if measurable floor exists & signal is non-silent).
    if (cleanStrength > 0.01f && pre.peakDb > -80.0f && pre.estimatedNoiseFloorDb > -72.0f) {
        const float snrGapDb = std::max(0.0f, pre.activeRmsDb - pre.estimatedNoiseFloorDb);
        // If quietest segment is very close to active voice (continuous speech), keep denoise gentle.
        const float adaptiveClean = (snrGapDb < 10.0f)
            ? cleanStrength * 0.45f
            : cleanStrength * 0.72f;
        const float floorDb = -14.0f - 14.0f * cleanStrength;
        const NoiseProfile prof = SpectralNoiseReducer::autoCaptureNoiseProfile(work, 2048);
        DenoiseResult dn = SpectralNoiseReducer::reduceNoise(work, prof, adaptiveClean, floorDb, true);
        if (dn.ok && dn.cleanedBuffer.frameCount == nFrames) {
            work = std::move(dn.cleanedBuffer);
            res.snrImprovementDb = dn.estimatedSnrImprovementDb;
        }
    } else {
        // Still apply clean 75 Hz HPF against mic rumble / handling thumps.
        BiquadFilter hpf;
        hpf.prepare(sr);
        hpf.configure(BiquadType::HighPass, 75.0, 0.0, kInvSqrt2D);
        for (size_t i = 0; i < nFrames; ++i) {
            hpf.processStereo(work.samples[i * 2 + 0], work.samples[i * 2 + 1]);
        }
    }

    // 4. Auto-level gain staging BEFORE EQ/compression so dynamics always hit the vocal sweet spot!
    const ClipAnalysisMetrics postClean = SpectralNoiseReducer::analyzeMetrics(work);
    float gainDb = 0.0f;
    if (cfg.autoLevel && postClean.activeRmsDb > -85.0f && postClean.peakDb > -80.0f) {
        const float rawGainDb = targetRmsDb - postClean.activeRmsDb;
        // Clamp between -12 dB and +32 dB (rescues -48 dBFS headset mics cleanly).
        gainDb = std::clamp(rawGainDb, -12.0f, 32.0f);
        // Leave reasonable transient headroom before compressor/limiter catches peaks.
        const float maxPeakGain = (ceilingDb + 6.5f) - postClean.peakDb;
        gainDb = std::min(gainDb, std::max(0.0f, maxPeakGain));
        const float gainLin = dbToLinear(gainDb);
        for (float& s : work.samples) {
            s = sanitizeSample(s * gainLin);
        }
    }
    res.appliedGainDb = gainDb;

    // 5. Adaptive Corrective Vocal EQ (targets real mud/presence/air ratios!).
    const bool isNarrowbandMic = (pre.detectedBandwidthHz > 500.0f && pre.detectedBandwidthHz <= 10500.0f);
    float mudCutDb = 0.0f;
    if (cfg.deMud && postClean.mudEnergyRatio > 0.28f) {
        // Linearly scale cut from 0 dB @ 28% mud up to -8.0 dB @ 75%+ mud (e.g. close headset boom).
        const float excess = std::clamp((postClean.mudEnergyRatio - 0.28f) / 0.45f, 0.0f, 1.0f);
        mudCutDb = -excess * 8.0f * strength;
    }
    float presBoostDb = 0.0f;
    if (strength > 0.02f) {
        // Deficit in 2.5-7 kHz clarity gets gentle studio presence lift (+1.8 to +5.0 dB).
        const float presDeficit = std::clamp((0.18f - postClean.presenceEnergyRatio) / 0.16f, 0.0f, 1.0f);
        presBoostDb = (1.6f + 3.4f * presDeficit) * strength;
        if (isNarrowbandMic) {
            presBoostDb = std::min(5.5f, presBoostDb + 1.0f * strength);
        }
    }
    res.appliedMudCutDb = mudCutDb;
    res.appliedPresenceBoostDb = presBoostDb;

    if (strength > 0.01f) {
        ParametricEQ eq;
        eq.prepare(sr);
        ParametricEqParams eqp;
        eqp.enabled = true;
        eqp.hpf = { true, isNarrowbandMic ? 95.0 : 82.0, 0.0, kInvSqrt2D };
        // Gentle low-shelf tightness when mic has extreme proximity effect (>55% mud).
        const double lowShelfCut = (cfg.deMud && postClean.mudEnergyRatio > 0.50f)
            ? -std::clamp((postClean.mudEnergyRatio - 0.50) * 10.0, 0.0, 3.5) * strength
            : 0.0;
        eqp.lowShelf = { std::abs(lowShelfCut) > 0.1, 140.0, lowShelfCut, 0.707 };
        eqp.mid1 = { std::abs(mudCutDb) > 0.1, 215.0, static_cast<double>(mudCutDb), 0.95 };
        eqp.mid2 = { presBoostDb > 0.1, isNarrowbandMic ? 3400.0 : 3100.0, static_cast<double>(presBoostDb), 1.05 };
        const double airShelfFreq = isNarrowbandMic ? 6200.0 : 9800.0;
        const double airShelfBoost = (isNarrowbandMic ? 3.2 : 2.6) * strength;
        eqp.highShelf = { true, airShelfFreq, airShelfBoost, 0.707 };
        eq.setParams(eqp);
        eq.processBlock(work.samples.data(), nFrames);

        // Additional gentle boxy-nasal cleanup at 460 Hz if low-mids dominate heavily.
        if (cfg.deMud && postClean.mudEnergyRatio > 0.50f) {
            BiquadFilter boxCut;
            boxCut.prepare(sr);
            boxCut.configure(BiquadType::Peak, 460.0, -2.0 * static_cast<double>(strength), 1.35);
            for (size_t i = 0; i < nFrames; ++i) {
                boxCut.processStereo(work.samples[i * 2 + 0], work.samples[i * 2 + 1]);
            }
        }
    }

    // 6. Voice-Correlated High-Frequency Harmonic Exciter (restores natural sparkle/air above 8 kHz
    //    even on narrowband 16 kHz wireless headset mics where an EQ shelf alone boosts dead silence!).
    if (cfg.restoreAir && strength > 0.05f && sr >= 32000) {
        BiquadFilter srcHp, srcLp, harmHp, harmLp, harmDc;
        srcHp.prepare(sr);
        srcLp.prepare(sr);
        harmHp.prepare(sr);
        harmLp.prepare(sr);
        harmDc.prepare(sr);

        // Extract upper vocal harmonics (2.0-6.8 kHz) as exciter driver.
        srcHp.configure(BiquadType::HighPass, isNarrowbandMic ? 1750.0 : 2400.0, 0.0, 0.75);
        srcLp.configure(BiquadType::LowPass, isNarrowbandMic ? 6400.0 : 9000.0, 0.0, 0.75);
        // Isolate ONLY newly synthesized upper harmonics (2nd & 3rd order -> 4.5-16.5 kHz).
        harmHp.configure(BiquadType::HighPass, isNarrowbandMic ? 5200.0 : 7200.0, 0.0, 0.80);
        harmLp.configure(BiquadType::LowPass, std::min(16500.0, static_cast<double>(sr) * 0.42), 0.0, 0.707);
        harmDc.configure(BiquadType::HighPass, 200.0, 0.0, 0.707);

        const float airDeficit = std::clamp((0.025f - pre.airEnergyRatio) / 0.025f, 0.0f, 1.0f);
        const float drive = isNarrowbandMic ? (2.8f + 1.8f * strength) : (1.8f + 1.2f * strength);
        const float blend = (isNarrowbandMic ? 0.34f : 0.14f) * (0.45f + 0.55f * airDeficit) * strength;

        for (size_t i = 0; i < nFrames; ++i) {
            float dL = work.samples[i * 2 + 0];
            float dR = work.samples[i * 2 + 1];
            srcHp.processStereo(dL, dR);
            srcLp.processStereo(dL, dR);

            // Asymmetric tube/aphex-style waveshaper produces rich even (2f) + crisp odd (3f) harmonics.
            auto shape = [drive](float x) noexcept -> float {
                const float dx = x * drive;
                const float asym = dx + 0.42f * dx * dx;
                const float s = std::tanh(asym) - 0.55f * dx;
                // Second mild stage creates airy 3rd/4th-order shimmer above 8 kHz for 16 kHz mics.
                return std::tanh(s * 1.45f);
            };
            float hL = shape(dL);
            float hR = shape(dR);
            harmDc.processStereo(hL, hR);
            harmHp.processStereo(hL, hR);
            harmLp.processStereo(hL, hR);

            work.samples[i * 2 + 0] = sanitizeSample(work.samples[i * 2 + 0] + hL * blend);
            work.samples[i * 2 + 1] = sanitizeSample(work.samples[i * 2 + 1] + hR * blend);
        }
    }

    // 7. Re-center level gently after corrective EQ cuts (removing heavy mud lowers RMS slightly).
    if (cfg.autoLevel && postClean.activeRmsDb > -85.0f) {
        const ClipAnalysisMetrics postEq = SpectralNoiseReducer::analyzeMetrics(work);
        if (postEq.activeRmsDb > -85.0f) {
            const float makeupEqDb = std::clamp(targetRmsDb - postEq.activeRmsDb, -6.0f, 10.0f);
            const float makeupLin = dbToLinear(makeupEqDb);
            for (float& s : work.samples) {
                s = sanitizeSample(s * makeupLin);
            }
            res.appliedGainDb += makeupEqDb;
        }
    }

    // 8. Studio Vocal De-Esser & Smooth Parallel Compression.
    if (cfg.compress && strength > 0.02f) {
        DeEsser de;
        de.prepare(sr);
        de.setParams(DeEsserParams{
            .enabled = true,
            .freqHz = isNarrowbandMic ? 5800.0f : 6800.0f,
            .q = 2.0f,
            .thresholdDb = targetRmsDb - 2.0f,
            .maxReductionDb = 4.5f * strength
        });
        de.processBlock(work.samples.data(), nFrames);

        Compressor comp;
        comp.prepare(sr);
        comp.setParams(CompressorParams{
            .enabled = true,
            .thresholdDb = targetRmsDb - 3.5f,
            .ratio = 2.2f + 1.4f * strength,
            .attackMs = 11.0f,
            .releaseMs = 95.0f,
            .kneeDb = 6.0f,
            .makeupGainDb = 2.2f * strength,
            .wetDryMix = 0.78f
        });
        comp.processBlock(work.samples.data(), nFrames);
    }

    // 9. Transparent Peak-Safe Soft Limiter (guarantees zero digital clipping!).
    const float ceilLin = dbToLinear(ceilingDb);
    const float relCoeff = std::exp(-1.0f / std::max(1.0f, 0.065f * static_cast<float>(sr)));
    const float atkCoeff = std::exp(-1.0f / std::max(1.0f, 0.0008f * static_cast<float>(sr)));
    float limGain = 1.0f;
    for (size_t i = 0; i < nFrames; ++i) {
        const float l = sanitizeSample(work.samples[i * 2 + 0]);
        const float r = sanitizeSample(work.samples[i * 2 + 1]);
        const float pk = std::max(std::abs(l), std::abs(r));
        const float needed = (pk > ceilLin) ? (ceilLin / pk) : 1.0f;
        const float c = (needed < limGain) ? atkCoeff : relCoeff;
        limGain = c * limGain + (1.0f - c) * needed;

        float outL = l * limGain;
        float outR = r * limGain;
        // Soft safety tanh knee only above 95% of ceiling to protect single-sample overshoots.
        const float knee = ceilLin * 0.95f;
        const float span = std::max(1e-4f, ceilLin - knee);
        auto softClip = [knee, span](float x) noexcept -> float {
            const float ax = std::abs(x);
            if (ax <= knee) return x;
            return std::copysign(knee + span * std::tanh((ax - knee) / span), x);
        };
        work.samples[i * 2 + 0] = sanitizeSample(softClip(outL));
        work.samples[i * 2 + 1] = sanitizeSample(softClip(outR));
    }

    // 10. Measure output metrics & compute calibrated live FX thresholds for this vocal.
    const ClipAnalysisMetrics post = SpectralNoiseReducer::analyzeMetrics(work);
    res.outputPeakDb = post.peakDb;
    res.outputRmsDb = post.rmsDb;
    res.outputActiveRmsDb = post.activeRmsDb;
    res.outputBandwidthHz = post.detectedBandwidthHz;
    res.outputMudRatio = post.mudEnergyRatio;
    res.outputAirRatio = post.airEnergyRatio;

    res.suggestedGateThresholdDb = std::clamp(post.estimatedNoiseFloorDb + 6.0f, -68.0f, -34.0f);
    res.suggestedCompThresholdDb = std::clamp(post.activeRmsDb - 3.0f, -36.0f, -10.0f);
    res.suggestedDeEsserThresholdDb = std::clamp(post.activeRmsDb - 2.0f, -36.0f, -12.0f);
    res.enhancedBuffer = std::move(work);
    res.ok = true;
    return res;
}

} // namespace vb
