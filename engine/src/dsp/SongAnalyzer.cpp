#include "vb/dsp/SongAnalyzer.h"

#include "vb/core/Types.h"
#include "vb/dsp/BiquadFilter.h"
#include "vb/dsp/MasteringChain.h"
#include "vb/pitch/PitchDetector.h"

#include <algorithm>
#include <cmath>
#include <vector>

namespace vb {

namespace {

/**
 * Hann-windowed single-sided Goertzel tone power (scaled so A*sin(w*n) yields A^2 / 2, matching mean-square).
 */
double goertzelPower(const float* samples, size_t n, uint32_t sr, double targetHz) noexcept {
    if (!samples || n < 4 || sr == 0 || targetHz <= 0.0 || targetHz >= static_cast<double>(sr) * 0.49) {
        return 0.0;
    }
    const double nd = static_cast<double>(n);
    const double omega = (2.0 * kPiD * targetHz) / static_cast<double>(sr);
    const double coeff = 2.0 * std::cos(omega);
    const double winStep = 2.0 * kPiD / nd;
    double s0 = 0.0, s1 = 0.0, s2 = 0.0;
    for (size_t i = 0; i < n; ++i) {
        const double w = 0.5 * (1.0 - std::cos(winStep * static_cast<double>(i)));
        s0 = static_cast<double>(sanitizeSample(samples[i])) * w + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
    }
    const double real = s1 - s2 * std::cos(omega);
    const double imag = s2 * std::sin(omega);
    // Single-sided factor 2.0 divided by Hann coherent-gain^2 (0.5^2 = 0.25) => factor 8.0 / (n * n).
    return (8.0 * (real * real + imag * imag)) / (nd * nd);
}

double estimateTempoAutocorr(const std::vector<float>& sig, uint32_t sr) {
    const size_t hop = std::max<size_t>(1, sr / 100); // ~10 ms onset envelope
    if (sig.size() < hop * 40) return 120.0;

    std::vector<float> env;
    env.reserve(sig.size() / hop);
    for (size_t i = 0; i + hop <= sig.size(); i += hop) {
        double sq = 0.0;
        for (size_t k = 0; k < hop; ++k) {
            const double v = static_cast<double>(sanitizeSample(sig[i + k]));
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

    const double frameRate = static_cast<double>(sr) / static_cast<double>(hop);
    const size_t minLag = std::max<size_t>(2, static_cast<size_t>(std::floor((60.0 * frameRate) / 185.0)));
    const size_t maxLag = std::min<size_t>(
        static_cast<size_t>(std::ceil((60.0 * frameRate) / 60.0)),
        onset.size() / 2
    );
    if (maxLag <= minLag + 1) return 120.0;

    std::vector<double> scores(maxLag + 1, 0.0);
    double bestScore = 0.0;
    size_t bestLag = 0;
    for (size_t lag = minLag; lag <= maxLag; ++lag) {
        const size_t count = onset.size() - lag;
        double dot = 0.0;
        for (size_t i = 0; i < count; ++i) {
            dot += static_cast<double>(onset[i]) * static_cast<double>(onset[i + lag]);
        }
        // Unbiased mean product eliminates short-clip fast-BPM bias.
        const double sc = dot / static_cast<double>(count);
        scores[lag] = sc;
        if (sc > bestScore) {
            bestScore = sc;
            bestLag = lag;
        }
    }
    if (bestLag == 0 || bestScore <= 1e-12) return 120.0;

    // Parabolic refinement around bestLag reduces high-BPM quantization (~5.3 BPM -> < 0.2 BPM).
    double refinedLag = static_cast<double>(bestLag);
    if (bestLag > minLag && bestLag < maxLag) {
        const double y0 = scores[bestLag - 1];
        const double y1 = scores[bestLag];
        const double y2 = scores[bestLag + 1];
        const double denom = 2.0 * (y0 - 2.0 * y1 + y2);
        if (denom < -1e-12) {
            refinedLag += std::clamp((y0 - y2) / denom, -0.5, 0.5);
        }
    }
    const double rawBpm = std::clamp((60.0 * frameRate) / std::max(1.0, refinedLag), 40.0, 240.0);
    return std::round(rawBpm * 10.0) / 10.0;
}

} // namespace

SongAnalysisResult SongAnalyzer::analyze(const AudioBuffer& buf) {
    SongAnalysisResult res;
    if (!buf.isValid()) {
        res.warnings.push_back("Empty audio buffer.");
        return res;
    }

    const size_t nFrames = buf.validFrameCount();
    const uint32_t sr = clampSampleRate(buf.sampleRate);
    MasteringChain::analyzeBufferLoudness(
        buf,
        res.integratedLufs,
        res.maxShortTermLufs,
        res.truePeakDb,
        res.crestFactorDb
    );

    // Key detection via YIN + Krumhansl-Schmuckler analyzer
    const PitchAnalysisResult pitchRes = PitchDetector::analyzePitch(buf, 512, 2048);
    res.detectedKeyRoot = pitchRes.detectedKeyRoot;
    res.detectedIsMinor = pitchRes.detectedIsMinor;

    std::vector<float> mono(nFrames, 0.0f);
    std::vector<float> leftChan(nFrames, 0.0f);
    double sumLR = 0.0, sumLL = 0.0, sumRR = 0.0;

    // Band-limited stereo filters so anti-phase stereo still measures accurate band energy,
    // Sub excludes DC (< 20 Hz), and Air excludes ultrasonic energy (> 16 kHz at 96/192 kHz).
    BiquadFilter fSubHp, fSubLp, fLowMidHp, fLowMidLp, fHighMidHp, fHighMidLp, fAirHp, fAirLp;
    fSubHp.prepare(sr); fSubHp.configure(BiquadType::HighPass, 20.0, 0.0, kInvSqrt2D);
    fSubLp.prepare(sr); fSubLp.configure(BiquadType::LowPass, 120.0, 0.0, kInvSqrt2D);
    fLowMidHp.prepare(sr); fLowMidHp.configure(BiquadType::HighPass, 120.0, 0.0, kInvSqrt2D);
    fLowMidLp.prepare(sr); fLowMidLp.configure(BiquadType::LowPass, 500.0, 0.0, kInvSqrt2D);
    fHighMidHp.prepare(sr); fHighMidHp.configure(BiquadType::HighPass, 500.0, 0.0, kInvSqrt2D);
    fHighMidLp.prepare(sr); fHighMidLp.configure(BiquadType::LowPass, 5000.0, 0.0, kInvSqrt2D);
    fAirHp.prepare(sr); fAirHp.configure(BiquadType::HighPass, 5000.0, 0.0, kInvSqrt2D);
    const bool applyAirLpf = (sr > 36000);
    if (applyAirLpf) {
        fAirLp.prepare(sr);
        fAirLp.configure(BiquadType::LowPass, 16000.0, 0.0, kInvSqrt2D);
    }

    double sqSub = 0.0, sqLowMid = 0.0, sqHighMid = 0.0, sqAir = 0.0, sqStereo = 0.0;

    for (size_t i = 0; i < nFrames; ++i) {
        const float l = sanitizeSample(buf.samples[i * buf.channels + 0]);
        const float r = (buf.channels > 1) ? sanitizeSample(buf.samples[i * buf.channels + 1]) : l;
        if (std::abs(l) >= 0.995f || std::abs(r) >= 0.995f) {
            ++res.clippingSamples;
        }
        const double dl = std::clamp(static_cast<double>(l), -1e6, 1e6);
        const double dr = std::clamp(static_cast<double>(r), -1e6, 1e6);
        sumLR += dl * dr;
        sumLL += dl * dl;
        sumRR += dr * dr;
        sqStereo += 0.5 * (dl * dl + dr * dr);

        mono[i] = 0.5f * (l + r);
        leftChan[i] = l;

        float s1L = l, s1R = r;
        fSubHp.processStereo(s1L, s1R);
        fSubLp.processStereo(s1L, s1R);
        sqSub += 0.5 * (static_cast<double>(s1L) * s1L + static_cast<double>(s1R) * s1R);

        float s2L = l, s2R = r;
        fLowMidHp.processStereo(s2L, s2R);
        fLowMidLp.processStereo(s2L, s2R);
        sqLowMid += 0.5 * (static_cast<double>(s2L) * s2L + static_cast<double>(s2R) * s2R);

        float s3L = l, s3R = r;
        fHighMidHp.processStereo(s3L, s3R);
        fHighMidLp.processStereo(s3L, s3R);
        sqHighMid += 0.5 * (static_cast<double>(s3L) * s3L + static_cast<double>(s3R) * s3R);

        float s4L = l, s4R = r;
        fAirHp.processStereo(s4L, s4R);
        if (applyAirLpf) fAirLp.processStereo(s4L, s4R);
        sqAir += 0.5 * (static_cast<double>(s4L) * s4L + static_cast<double>(s4R) * s4R);
    }

    const double corrDen = std::sqrt(sumLL * sumRR);
    res.stereoCorrelation = (std::isfinite(corrDen) && corrDen > 1e-12)
        ? clampFinite(static_cast<float>(sumLR / corrDen), -1.0f, 1.0f, 1.0f)
        : 1.0f;

    auto toDb = [&](double sq) {
        const double mean = sq / static_cast<double>(nFrames);
        return (std::isfinite(mean) && mean > 1e-12) ? static_cast<float>(10.0 * std::log10(mean)) : -90.0f;
    };
    res.bandSubDb = toDb(sqSub);
    res.bandLowMidDb = toDb(sqLowMid);
    res.bandHighMidDb = toDb(sqHighMid);
    res.bandAirDb = toDb(sqAir);

    const double meanTotal = std::max(1e-12, sqStereo / static_cast<double>(nFrames));
    const double meanAir = sqAir / static_cast<double>(nFrames);
    res.sibilanceRatioDb = static_cast<float>(10.0 * std::log10(std::max(1e-12, meanAir / meanTotal)));

    // 50 Hz / 60 Hz electrical hum diagnostic: pick first active 2s window (so silent pre-rolls don't hide hum)
    // and compute baseline power over the EXACT same window.
    const std::vector<float>& humSig = (res.stereoCorrelation < 0.25f) ? leftChan : mono;
    const size_t humFrames = std::min<size_t>(humSig.size(), static_cast<size_t>(sr) * 2);
    size_t bestWinStart = 0;
    double bestWinSq = 0.0;
    const size_t step = std::max<size_t>(1, static_cast<size_t>(sr));
    for (size_t off = 0; off + humFrames <= humSig.size(); off += step) {
        double wSq = 0.0;
        for (size_t i = 0; i < humFrames; ++i) {
            const double v = static_cast<double>(humSig[off + i]);
            wSq += v * v;
        }
        if (wSq > bestWinSq) {
            bestWinSq = wSq;
            bestWinStart = off;
            if (wSq / static_cast<double>(humFrames) > 1e-6) {
                break; // First clearly active segment
            }
        }
    }
    const float* humPtr = humSig.data() + bestWinStart;
    const double humBaseline = std::max(1e-12, bestWinSq / static_cast<double>(std::max<size_t>(1, humFrames)));
    const double p50 = goertzelPower(humPtr, humFrames, sr, 50.0);
    const double p60 = goertzelPower(humPtr, humFrames, sr, 60.0);
    const double pRef = std::max(1e-12, 0.5 * (
        goertzelPower(humPtr, humFrames, sr, 75.0) +
        goertzelPower(humPtr, humFrames, sr, 95.0)
    ));
    const double peakHum = std::max(p50, p60);
    res.hum5060RatioDb = static_cast<float>(10.0 * std::log10(std::max(1e-12, peakHum / std::max(pRef, humBaseline * 0.01))));

    res.estimatedBpm = estimateTempoAutocorr(humSig, sr);

    // Diagnostic warnings based strictly on measurable values
    if (res.clippingSamples > 0) {
        res.warnings.push_back("Digital clipping detected (" + std::to_string(res.clippingSamples) + " samples near 0 dBFS). Reduce preamp/clip gain.");
    }
    if (bestWinSq > 1e-10 && res.hum5060RatioDb > 6.0f && (peakHum / humBaseline) > 0.08) {
        res.warnings.push_back("Strong 50/60 Hz electrical hum detected; enable an 80 Hz HPF or 60 Hz notch.");
    }
    if (res.stereoCorrelation < 0.0f) {
        res.warnings.push_back("Negative stereo phase correlation (" + std::to_string(res.stereoCorrelation).substr(0, 5) + "); mix may cancel in mono.");
    }
    if (res.integratedLufs > -68.0f && res.sibilanceRatioDb > -4.5f) {
        res.warnings.push_back("Elevated 5-16 kHz high-frequency energy / sibilance; consider a de-esser or gentler air shelf.");
    }
    if (res.integratedLufs > -8.5f) {
        res.warnings.push_back("Mix loudness is very hot (> -8.5 LUFS); leave headroom for streaming normalization (-14 LUFS).");
    } else if (res.integratedLufs < -24.0f && res.integratedLufs > -68.0f) {
        res.warnings.push_back("Program loudness is quiet (< -24 LUFS); consider gentle multiband mastering lift.");
    }

    // Suggest mastering preset deterministically from spectral & loudness measurements (avoid club_loud on silence!)
    if (res.integratedLufs <= -68.0f) {
        res.suggestedMasterPreset = "streaming_balanced";
    } else if (res.bandAirDb < res.bandLowMidDb - 14.0f) {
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
