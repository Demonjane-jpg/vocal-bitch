#include "vb/dsp/SongAnalyzer.h"

#include "vb/core/Types.h"
#include "vb/dsp/BiquadFilter.h"
#include "vb/dsp/MasteringChain.h"
#include "vb/pitch/PitchDetector.h"

#include <algorithm>
#include <cmath>
#include <numeric>
#include <vector>

namespace vb {

namespace {

double goertzelPower(const float* samples, size_t n, uint32_t sr, double targetHz) noexcept {
    if (n == 0 || sr == 0 || targetHz <= 0.0 || targetHz >= static_cast<double>(sr) * 0.49) {
        return 0.0;
    }
    const double omega = (2.0 * static_cast<double>(kPi) * targetHz) / static_cast<double>(sr);
    const double coeff = 2.0 * std::cos(omega);
    double s0 = 0.0, s1 = 0.0, s2 = 0.0;
    for (size_t i = 0; i < n; ++i) {
        s0 = static_cast<double>(samples[i]) + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
    }
    const double real = s1 - s2 * std::cos(omega);
    const double imag = s2 * std::sin(omega);
    return (real * real + imag * imag) / static_cast<double>(n * n);
}

double estimateTempoAutocorr(const std::vector<float>& mono, uint32_t sr) {
    const size_t hop = std::max<size_t>(1, sr / 100); // 10 ms onset envelope
    if (mono.size() < hop * 40) return 120.0;

    std::vector<float> env;
    env.reserve(mono.size() / hop);
    for (size_t i = 0; i + hop <= mono.size(); i += hop) {
        double sq = 0.0;
        for (size_t k = 0; k < hop; ++k) {
            const double v = static_cast<double>(mono[i + k]);
            sq += v * v;
        }
        env.push_back(static_cast<float>(std::sqrt(sq / static_cast<double>(hop))));
    }

    // Half-wave rectified first-order difference onset flux
    std::vector<float> onset(env.size(), 0.0f);
    double mean = 0.0;
    for (size_t i = 1; i < env.size(); ++i) {
        const float d = std::max(0.0f, env[i] - env[i - 1]);
        onset[i] = d;
        mean += d;
    }
    if (mean <= 1e-7) return 120.0;
    mean /= static_cast<double>(onset.size());
    for (float& x : onset) x -= static_cast<float>(mean);

    // Search lag range for 60 BPM .. 180 BPM at 100 Hz onset frame rate
    const size_t minLag = 33;   // 181.8 BPM
    const size_t maxLag = std::min<size_t>(100, onset.size() / 2); // 60 BPM
    if (maxLag <= minLag) return 120.0;

    double bestScore = -1e18;
    size_t bestLag = 50; // 120 BPM fallback
    for (size_t lag = minLag; lag <= maxLag; ++lag) {
        double dot = 0.0;
        for (size_t i = 0; i + lag < onset.size(); ++i) {
            dot += static_cast<double>(onset[i]) * static_cast<double>(onset[i + lag]);
        }
        if (dot > bestScore) {
            bestScore = dot;
            bestLag = lag;
        }
    }
    const double rawBpm = 6000.0 / static_cast<double>(bestLag);
    return std::round(rawBpm * 10.0) / 10.0;
}

} // namespace

SongAnalysisResult SongAnalyzer::analyze(const AudioBuffer& buf) {
    SongAnalysisResult res;
    if (buf.empty()) {
        res.warnings.push_back("Empty audio buffer.");
        return res;
    }

    const uint32_t sr = buf.sampleRate > 0 ? buf.sampleRate : 48000;
    MasteringChain::analyzeBufferLoudness(
        buf,
        res.integratedLufs,
        res.maxShortTermLufs,
        res.truePeakDb,
        res.crestFactorDb
    );

    // Key detection via existing YIN + Krumhansl-Schmuckler analyzer
    const PitchAnalysisResult pitchRes = PitchDetector::analyzePitch(buf, 512, 2048);
    res.detectedKeyRoot = pitchRes.detectedKeyRoot;
    res.detectedIsMinor = pitchRes.detectedIsMinor;

    std::vector<float> mono(buf.frameCount, 0.0f);
    std::vector<float> leftChan(buf.frameCount, 0.0f);
    double sumLR = 0.0, sumLL = 0.0, sumRR = 0.0;
    BiquadFilter fSub, fLowMidLp, fLowMidHp, fHighMidLp, fHighMidHp, fAirHp;
    fSub.prepare(sr); fSub.configure(BiquadType::LowPass, 120.0, 0.0, 0.7071);
    fLowMidHp.prepare(sr); fLowMidHp.configure(BiquadType::HighPass, 120.0, 0.0, 0.7071);
    fLowMidLp.prepare(sr); fLowMidLp.configure(BiquadType::LowPass, 500.0, 0.0, 0.7071);
    fHighMidHp.prepare(sr); fHighMidHp.configure(BiquadType::HighPass, 500.0, 0.0, 0.7071);
    fHighMidLp.prepare(sr); fHighMidLp.configure(BiquadType::LowPass, 5000.0, 0.0, 0.7071);
    fAirHp.prepare(sr); fAirHp.configure(BiquadType::HighPass, 5000.0, 0.0, 0.7071);

    double sqSub = 0.0, sqLowMid = 0.0, sqHighMid = 0.0, sqAir = 0.0, sqTotal = 0.0;

    for (size_t i = 0; i < buf.frameCount; ++i) {
        const float l = buf.samples[i * buf.channels + 0];
        const float r = (buf.channels > 1) ? buf.samples[i * buf.channels + 1] : l;
        if (std::abs(l) >= 0.995f || std::abs(r) >= 0.995f) {
            ++res.clippingSamples;
        }
        sumLR += static_cast<double>(l) * r;
        sumLL += static_cast<double>(l) * l;
        sumRR += static_cast<double>(r) * r;

        const float m = 0.5f * (l + r);
        mono[i] = m;
        leftChan[i] = l;
        sqTotal += static_cast<double>(m) * m;

        const float s1 = fSub.processMono(m);
        const float s2 = fLowMidLp.processMono(fLowMidHp.processMono(m));
        const float s3 = fHighMidLp.processMono(fHighMidHp.processMono(m));
        const float s4 = fAirHp.processMono(m);

        sqSub += static_cast<double>(s1) * s1;
        sqLowMid += static_cast<double>(s2) * s2;
        sqHighMid += static_cast<double>(s3) * s3;
        sqAir += static_cast<double>(s4) * s4;
    }

    const double corrDen = std::sqrt(sumLL * sumRR);
    res.stereoCorrelation = (corrDen > 1e-12) ? static_cast<float>(sumLR / corrDen) : 1.0f;

    auto toDb = [&](double sq) {
        const double mean = sq / static_cast<double>(buf.frameCount);
        return (mean > 1e-12) ? static_cast<float>(10.0 * std::log10(mean)) : -90.0f;
    };
    res.bandSubDb = toDb(sqSub);
    res.bandLowMidDb = toDb(sqLowMid);
    res.bandHighMidDb = toDb(sqHighMid);
    res.bandAirDb = toDb(sqAir);

    const double meanTotal = std::max(1e-12, sqTotal / static_cast<double>(buf.frameCount));
    const double meanAir = sqAir / static_cast<double>(buf.frameCount);
    res.sibilanceRatioDb = static_cast<float>(10.0 * std::log10(std::max(1e-12, meanAir / meanTotal)));

    // 50 Hz / 60 Hz electrical hum diagnostic over up to first 2 seconds (use left channel if stereo out-of-phase)
    const size_t humFrames = std::min<size_t>(leftChan.size(), sr * 2);
    const std::vector<float>& humSig = (res.stereoCorrelation < 0.25f) ? leftChan : mono;
    const double leftMeanSq = std::max(1e-12, sumLL / static_cast<double>(buf.frameCount));
    const double p50 = goertzelPower(humSig.data(), humFrames, sr, 50.0);
    const double p60 = goertzelPower(humSig.data(), humFrames, sr, 60.0);
    const double pRef = std::max(1e-12, 0.5 * (
        goertzelPower(humSig.data(), humFrames, sr, 75.0) +
        goertzelPower(humSig.data(), humFrames, sr, 95.0)
    ));
    const double peakHum = std::max(p50, p60);
    const double humBaseline = (res.stereoCorrelation < 0.25f) ? leftMeanSq : meanTotal;
    // Compare hum tone vs adjacent bins / 1% broadband energy
    res.hum5060RatioDb = static_cast<float>(10.0 * std::log10(std::max(1e-12, peakHum / std::max(pRef, humBaseline * 0.01))));

    res.estimatedBpm = estimateTempoAutocorr(mono, sr);

    // Diagnostic warnings based strictly on measurable values
    if (res.clippingSamples > 0) {
        res.warnings.push_back("Digital clipping detected (" + std::to_string(res.clippingSamples) + " samples near 0 dBFS). Reduce preamp/clip gain.");
    }
    if (res.hum5060RatioDb > 6.0f && (peakHum / std::max(1e-12, humBaseline)) > 0.08) {
        res.warnings.push_back("Strong 50/60 Hz electrical hum detected; enable an 80 Hz HPF or 60 Hz notch.");
    }
    if (res.stereoCorrelation < 0.0f) {
        res.warnings.push_back("Negative stereo phase correlation (" + std::to_string(res.stereoCorrelation).substr(0, 5) + "); mix may cancel in mono.");
    }
    if (res.sibilanceRatioDb > -4.5f) {
        res.warnings.push_back("Elevated 5-16 kHz high-frequency energy / sibilance; consider a de-esser or gentler air shelf.");
    }
    if (res.integratedLufs > -8.5f) {
        res.warnings.push_back("Mix loudness is very hot (> -8.5 LUFS); leave headroom for streaming normalization (-14 LUFS).");
    } else if (res.integratedLufs < -24.0f && res.integratedLufs > -68.0f) {
        res.warnings.push_back("Program loudness is quiet (< -24 LUFS); consider gentle multiband mastering lift.");
    }

    // Suggest mastering preset deterministically from spectral & loudness measurements
    if (res.bandAirDb < res.bandLowMidDb - 14.0f) {
        res.suggestedMasterPreset = "warm_bright";
    } else if (res.bandSubDb > res.bandHighMidDb + 4.0f) {
        res.suggestedMasterPreset = "punchy_modern";
    } else if (res.integratedLufs < -20.0f) {
        res.suggestedMasterPreset = "club_loud";
    } else {
        res.suggestedMasterPreset = "streaming_balanced";
    }

    return res;
}

} // namespace vb
