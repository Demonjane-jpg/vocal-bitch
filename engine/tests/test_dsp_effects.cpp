#include <catch2/catch_test_macros.hpp>

#include "vb/core/Types.h"
#include "vb/dsp/AlgorithmicReverb.h"
#include "vb/dsp/BiquadFilter.h"
#include "vb/dsp/Compressor.h"
#include "vb/dsp/DeEsser.h"
#include "vb/dsp/NoiseGate.h"
#include "vb/dsp/ParametricEQ.h"
#include "vb/dsp/Saturation.h"
#include "vb/dsp/SpectralNoiseReducer.h"
#include "vb/dsp/StereoDelay.h"
#include "vb/dsp/VocalEnhancer.h"

#include <cmath>
#include <random>
#include <vector>

namespace {

std::vector<float> makeStereoSine(uint32_t sr, size_t frames, float freqHz, float amp) {
    std::vector<float> buf(frames * 2);
    for (size_t i = 0; i < frames; ++i) {
        const float s = amp * std::sin(2.0f * vb::kPi * freqHz * static_cast<float>(i) / static_cast<float>(sr));
        buf[i * 2 + 0] = s;
        buf[i * 2 + 1] = s;
    }
    return buf;
}

float measureRmsDbTail(const std::vector<float>& buf, size_t startFrame) {
    double sq = 0.0;
    size_t count = 0;
    for (size_t i = startFrame; i < buf.size() / 2; ++i) {
        const float l = buf[i * 2];
        sq += static_cast<double>(l) * l;
        count++;
    }
    const float rms = count > 0 ? static_cast<float>(std::sqrt(sq / static_cast<double>(count))) : 0.0f;
    return vb::linearToDb(rms);
}

} // namespace

TEST_CASE("ParametricEQ boosts target bell frequency and cuts sub-rumble", "[dsp_fx]") {
    constexpr uint32_t kRate = 48000;
    vb::ParametricEQ eq;
    eq.prepare(kRate);

    vb::ParametricEqParams p;
    p.enabled = true;
    p.hpf = { true, 120.0, 0.0, 0.707 };
    p.lowShelf.enabled = false;
    p.mid1 = { true, 1000.0, 6.0, 1.4 };
    p.mid2.enabled = false;
    p.highShelf.enabled = false;
    eq.setParams(p);

    // 1 kHz sine should be boosted by ~6 dB
    auto s1k = makeStereoSine(kRate, 12000, 1000.0f, 0.25f);
    const float inDb = measureRmsDbTail(s1k, 4000);
    eq.processBlock(s1k.data(), 12000);
    const float outDb = measureRmsDbTail(s1k, 4000);
    REQUIRE(std::abs((outDb - inDb) - 6.0f) < 0.4f);

    // 30 Hz rumble should be attenuated >= 18 dB by 120 Hz HPF
    eq.reset();
    auto s30 = makeStereoSine(kRate, 12000, 30.0f, 0.5f);
    const float rumbleIn = measureRmsDbTail(s30, 4000);
    eq.processBlock(s30.data(), 12000);
    const float rumbleOut = measureRmsDbTail(s30, 4000);
    REQUIRE((rumbleIn - rumbleOut) >= 18.0f);
}

TEST_CASE("Compressor reduces dynamic peaks according to threshold and ratio", "[dsp_fx]") {
    constexpr uint32_t kRate = 48000;
    vb::Compressor comp;
    comp.prepare(kRate);
    comp.setParams(vb::CompressorParams{
        .enabled = true,
        .thresholdDb = -18.0f,
        .ratio = 4.0f,
        .attackMs = 2.0f,
        .releaseMs = 80.0f,
        .kneeDb = 0.0f,
        .makeupGainDb = 0.0f,
        .wetDryMix = 1.0f
    });

    const float ampMinus6 = vb::dbToLinear(-6.0f);
    auto sig = makeStereoSine(kRate, 24000, 440.0f, ampMinus6);
    const float inDb = measureRmsDbTail(sig, 12000);
    comp.processBlock(sig.data(), 24000);
    const float outDb = measureRmsDbTail(sig, 12000);

    // -6 dBFS is 12 dB over -18 dB threshold; at 4:1 output should be -15 dBFS (~9 dB reduction)
    const float red = inDb - outDb;
    REQUIRE(red > 8.0f);
    REQUIRE(red < 10.0f);
    REQUIRE(comp.lastGainReductionDb() > 7.5f);
}

TEST_CASE("NoiseGate attenuates low noise floor while passing voice", "[dsp_fx]") {
    constexpr uint32_t kRate = 48000;
    vb::NoiseGate gate;
    gate.prepare(kRate);
    gate.setParams(vb::NoiseGateParams{
        .enabled = true,
        .thresholdDb = -30.0f,
        .attackMs = 1.0f,
        .holdMs = 10.0f,
        .releaseMs = 20.0f,
        .rangeDb = -36.0f
    });

    auto quiet = makeStereoSine(kRate, 16000, 300.0f, vb::dbToLinear(-50.0f));
    const float quietIn = measureRmsDbTail(quiet, 8000);
    gate.processBlock(quiet.data(), 16000);
    const float quietOut = measureRmsDbTail(quiet, 8000);
    REQUIRE((quietIn - quietOut) >= 20.0f);

    gate.reset();
    auto loud = makeStereoSine(kRate, 16000, 300.0f, vb::dbToLinear(-6.0f));
    const float loudIn = measureRmsDbTail(loud, 8000);
    gate.processBlock(loud.data(), 16000);
    const float loudOut = measureRmsDbTail(loud, 8000);
    REQUIRE(std::abs(loudIn - loudOut) < 0.3f);
}

TEST_CASE("DeEsser tames 7kHz sibilance while preserving 400Hz fundamental", "[dsp_fx]") {
    constexpr uint32_t kRate = 48000;
    vb::DeEsser de;
    de.prepare(kRate);
    de.setParams(vb::DeEsserParams{
        .enabled = true,
        .freqHz = 6500.0f,
        .q = 2.0f,
        .thresholdDb = -20.0f,
        .maxReductionDb = 8.0f
    });

    auto sib = makeStereoSine(kRate, 16000, 7000.0f, vb::dbToLinear(-6.0f));
    const float sibIn = measureRmsDbTail(sib, 8000);
    de.processBlock(sib.data(), 16000);
    const float sibOut = measureRmsDbTail(sib, 8000);
    REQUIRE((sibIn - sibOut) >= 4.0f);

    de.reset();
    auto fund = makeStereoSine(kRate, 16000, 400.0f, vb::dbToLinear(-6.0f));
    const float fundIn = measureRmsDbTail(fund, 8000);
    de.processBlock(fund.data(), 16000);
    const float fundOut = measureRmsDbTail(fund, 8000);
    REQUIRE(std::abs(fundIn - fundOut) < 1.0f);
}

TEST_CASE("Saturation, StereoDelay and AlgorithmicReverb produce stable non-NaN tails", "[dsp_fx]") {
    constexpr uint32_t kRate = 48000;
    vb::Saturation sat;
    sat.prepare(kRate);
    sat.setParams({ true, 6.0f, 0.4f, 12000.0f, 0.6f });

    vb::StereoDelay delay;
    delay.prepare(kRate);
    delay.setParams({ true, 100.0f, 150.0f, true, 0.3f, 200.0f, 6000.0f, 0.5f });

    vb::AlgorithmicReverb rev;
    rev.prepare(kRate);
    rev.setParams({ true, 0.6f, 0.4f, 10.0f, 150.0f, 0.9f, 0.4f });

    std::vector<float> impulse(kRate * 2, 0.0f); // 1 second stereo
    impulse[0] = 0.8f;
    impulse[1] = 0.8f;

    sat.processBlock(impulse.data(), kRate);
    delay.processBlock(impulse.data(), kRate);
    rev.processBlock(impulse.data(), kRate);

    bool allFinite = true;
    float maxTail = 0.0f;
    for (size_t i = 2000; i < impulse.size(); ++i) {
        if (!std::isfinite(impulse[i])) allFinite = false;
        maxTail = std::max(maxTail, std::abs(impulse[i]));
    }
    REQUIRE(allFinite);
    REQUIRE(maxTail > 0.01f);
    REQUIRE(maxTail < 2.0f);
}

TEST_CASE("SpectralNoiseReducer improves SNR of noisy vocal signal", "[dsp_fx]") {
    constexpr uint32_t kRate = 48000;
    constexpr size_t kFrames = 48000 * 2; // 2s: first 1s noise only, second 1s tone + noise
    vb::AudioBuffer buf;
    buf.sampleRate = kRate;
    buf.channels = 2;
    buf.frameCount = kFrames;
    buf.samples.resize(kFrames * 2);

    std::mt19937 rng(42);
    std::normal_distribution<float> noise(0.0f, 0.04f); // ~ -28 dBFS noise
    for (size_t i = 0; i < kFrames; ++i) {
        const float n = noise(rng);
        const float tone = (i >= kRate)
            ? 0.45f * std::sin(2.0f * vb::kPi * 440.0f * static_cast<float>(i) / static_cast<float>(kRate))
            : 0.0f;
        buf.samples[i * 2 + 0] = n + tone;
        buf.samples[i * 2 + 1] = n + tone;
    }

    const auto prof = vb::SpectralNoiseReducer::captureNoiseProfile(buf, 0, kRate - 1024, 1024);
    const auto res = vb::SpectralNoiseReducer::reduceNoise(buf, prof, 0.85f, -30.0f, true);
    REQUIRE(res.ok);
    REQUIRE(res.estimatedSnrImprovementDb >= 5.0f);

    const auto metrics = vb::SpectralNoiseReducer::analyzeMetrics(res.cleanedBuffer, kRate, kFrames);
    REQUIRE(metrics.rmsDb > -14.0f);
    REQUIRE(metrics.clippingSamples == 0);
}

TEST_CASE("SpectralNoiseReducer autoCaptureNoiseProfile finds room noise without eating initial vocal", "[dsp_fx]") {
    constexpr uint32_t kRate = 48000;
    constexpr size_t kFrames = 48000 * 2; // First 1s VOICE + noise, second 1s noise only (opposite of blind 0..0.5s!)
    vb::AudioBuffer buf;
    buf.sampleRate = kRate;
    buf.channels = 2;
    buf.frameCount = kFrames;
    buf.samples.resize(kFrames * 2);

    std::mt19937 rng(123);
    std::normal_distribution<float> noise(0.0f, 0.025f);
    for (size_t i = 0; i < kFrames; ++i) {
        const float n = noise(rng);
        const float voice = (i < kRate)
            ? 0.35f * std::sin(2.0f * vb::kPi * 320.0f * static_cast<float>(i) / static_cast<float>(kRate))
            : 0.0f;
        buf.samples[i * 2 + 0] = n + voice;
        buf.samples[i * 2 + 1] = n + voice;
    }

    const auto autoProf = vb::SpectralNoiseReducer::autoCaptureNoiseProfile(buf, 2048);
    const auto res = vb::SpectralNoiseReducer::reduceNoise(buf, autoProf, 0.8f, -28.0f, true);
    REQUIRE(res.ok);
    REQUIRE(res.estimatedSnrImprovementDb >= 4.0f);
    // Voice in the first 1s MUST be preserved (NOT hollowed out!)
    const auto voiceMetrics = vb::SpectralNoiseReducer::analyzeMetrics(res.cleanedBuffer, 4096, kRate - 4096);
    REQUIRE(voiceMetrics.rmsDb > -15.0f);
}

TEST_CASE("VocalEnhancer rescues quiet muddy band-limited headset vocal without clipping", "[dsp_fx]") {
    constexpr uint32_t kRate = 48000;
    constexpr size_t kFrames = 48000 * 2;
    vb::AudioBuffer buf;
    buf.sampleRate = kRate;
    buf.channels = 2;
    buf.frameCount = kFrames;
    buf.samples.resize(kFrames * 2);

    // Simulate quiet (-38 dBFS), boomy (180 Hz dominant), 16 kHz brickwall-band-limited headset recording
    std::mt19937 rng(99);
    std::normal_distribution<float> noise(0.0f, 0.0012f);
    vb::BiquadFilter lp1, lp2, lp3, lp4;
    for (auto* f : { &lp1, &lp2, &lp3, &lp4 }) {
        f->prepare(kRate);
        f->configure(vb::BiquadType::LowPass, 5500.0, 0.0, 0.707);
    }
    for (size_t i = 0; i < kFrames; ++i) {
        const float t = static_cast<float>(i) / static_cast<float>(kRate);
        const float env = (t > 0.3f && t < 1.7f) ? 1.0f : 0.0f;
        const float mud = 0.020f * std::sin(2.0f * vb::kPi * 180.0f * t);
        const float body = 0.006f * std::sin(2.0f * vb::kPi * 620.0f * t);
        const float upper = 0.003f * std::sin(2.0f * vb::kPi * 3100.0f * t)
                          + 0.002f * std::sin(2.0f * vb::kPi * 4400.0f * t);
        float n = noise(rng);
        n = lp4.processMono(lp3.processMono(lp2.processMono(lp1.processMono(n))));
        const float s = env * (mud + body + upper) + n;
        buf.samples[i * 2 + 0] = s;
        buf.samples[i * 2 + 1] = s;
    }

    vb::VocalEnhanceConfig cfg;
    cfg.strength = 0.78f;
    cfg.cleanStrength = 0.55f;
    const auto out = vb::VocalEnhancer::enhance(buf, cfg);
    REQUIRE(out.ok);
    REQUIRE(out.inputMudRatio > 0.65f);
    REQUIRE(out.detectedBandwidthHz < 8500.0f);
    REQUIRE(out.outputActiveRmsDb > out.inputActiveRmsDb + 12.0f);
    REQUIRE(out.outputMudRatio < out.inputMudRatio);
    REQUIRE(out.outputAirRatio > out.inputAirRatio);
    REQUIRE(out.outputPeakDb <= -1.2f);
    const auto postM = vb::SpectralNoiseReducer::analyzeMetrics(out.enhancedBuffer);
    REQUIRE(postM.clippingSamples == 0);
}
