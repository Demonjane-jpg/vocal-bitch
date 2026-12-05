#include "vb/dsp/BiquadFilter.h"
#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>

namespace vb {

void BiquadFilter::prepare(uint32_t sampleRate) noexcept {
    sampleRate_ = static_cast<double>(clampSampleRate(sampleRate));
    reset();
}

void BiquadFilter::reset() noexcept {
    z1L_ = z2L_ = 0.0;
    z1R_ = z2R_ = 0.0;
}

void BiquadFilter::configure(BiquadType type, double freqHz, double gainDb, double q) noexcept {
    const double sr = (std::isfinite(sampleRate_) && sampleRate_ >= 1000.0) ? sampleRate_ : 48000.0;
    const double maxFc = sr * 0.49;
    const double minFc = std::min(12.0, maxFc * 0.5);
    const double fc = clampFiniteD(freqHz, minFc, maxFc, std::min(1000.0, maxFc * 0.5));
    const double safeQ = clampFiniteD(q, 0.1, 24.0, kInvSqrt2D);
    const double safeGain = clampFiniteD(gainDb, -36.0, 36.0, 0.0);

    const double w0 = 2.0 * kPiD * fc / sr;
    const double cosW0 = std::cos(w0);
    const double sinW0 = std::sin(w0);
    const double alpha = sinW0 / (2.0 * safeQ);
    const double A = std::pow(10.0, safeGain / 40.0);

    double b0 = 1.0, b1 = 0.0, b2 = 0.0;
    double a0 = 1.0, a1 = 0.0, a2 = 0.0;

    switch (type) {
        case BiquadType::HighPass:
            b0 = (1.0 + cosW0) * 0.5;
            b1 = -(1.0 + cosW0);
            b2 = (1.0 + cosW0) * 0.5;
            a0 = 1.0 + alpha;
            a1 = -2.0 * cosW0;
            a2 = 1.0 - alpha;
            break;
        case BiquadType::LowPass:
            b0 = (1.0 - cosW0) * 0.5;
            b1 = 1.0 - cosW0;
            b2 = (1.0 - cosW0) * 0.5;
            a0 = 1.0 + alpha;
            a1 = -2.0 * cosW0;
            a2 = 1.0 - alpha;
            break;
        case BiquadType::Peak:
            b0 = 1.0 + alpha * A;
            b1 = -2.0 * cosW0;
            b2 = 1.0 - alpha * A;
            a0 = 1.0 + alpha / A;
            a1 = -2.0 * cosW0;
            a2 = 1.0 - alpha / A;
            break;
        case BiquadType::Notch:
            b0 = 1.0;
            b1 = -2.0 * cosW0;
            b2 = 1.0;
            a0 = 1.0 + alpha;
            a1 = -2.0 * cosW0;
            a2 = 1.0 - alpha;
            break;
        case BiquadType::BandPass:
            // Constant 0 dB peak gain RBJ bandpass
            b0 = alpha;
            b1 = 0.0;
            b2 = -alpha;
            a0 = 1.0 + alpha;
            a1 = -2.0 * cosW0;
            a2 = 1.0 - alpha;
            break;
        case BiquadType::AllPass:
            b0 = 1.0 - alpha;
            b1 = -2.0 * cosW0;
            b2 = 1.0 + alpha;
            a0 = 1.0 + alpha;
            a1 = -2.0 * cosW0;
            a2 = 1.0 - alpha;
            break;
        case BiquadType::LowShelf: {
            const double twoSqrtAAlpha = 2.0 * std::sqrt(A) * alpha;
            b0 = A * ((A + 1.0) - (A - 1.0) * cosW0 + twoSqrtAAlpha);
            b1 = 2.0 * A * ((A - 1.0) - (A + 1.0) * cosW0);
            b2 = A * ((A + 1.0) - (A - 1.0) * cosW0 - twoSqrtAAlpha);
            a0 = (A + 1.0) + (A - 1.0) * cosW0 + twoSqrtAAlpha;
            a1 = -2.0 * ((A - 1.0) + (A + 1.0) * cosW0);
            a2 = (A + 1.0) + (A - 1.0) * cosW0 - twoSqrtAAlpha;
            break;
        }
        case BiquadType::HighShelf: {
            const double twoSqrtAAlpha = 2.0 * std::sqrt(A) * alpha;
            b0 = A * ((A + 1.0) + (A - 1.0) * cosW0 + twoSqrtAAlpha);
            b1 = -2.0 * A * ((A - 1.0) + (A + 1.0) * cosW0);
            b2 = A * ((A + 1.0) + (A - 1.0) * cosW0 - twoSqrtAAlpha);
            a0 = (A + 1.0) - (A - 1.0) * cosW0 + twoSqrtAAlpha;
            a1 = 2.0 * ((A - 1.0) - (A + 1.0) * cosW0);
            a2 = (A + 1.0) - (A - 1.0) * cosW0 - twoSqrtAAlpha;
            break;
        }
    }

    if (!std::isfinite(a0) || std::abs(a0) < 1e-12 ||
        !std::isfinite(b0) || !std::isfinite(b1) || !std::isfinite(b2) ||
        !std::isfinite(a1) || !std::isfinite(a2)) {
        b0_ = 1.0;
        b1_ = b2_ = a1_ = a2_ = 0.0;
        return;
    }

    b0_ = b0 / a0;
    b1_ = b1 / a0;
    b2_ = b2 / a0;
    a1_ = a1 / a0;
    a2_ = a2 / a0;
}

void BiquadFilter::processStereo(float& left, float& right) noexcept {
    const double xL = static_cast<double>(sanitizeSample(left));
    const double yL = sanitizeDouble(b0_ * xL + z1L_);
    z1L_ = sanitizeDouble(b1_ * xL - a1_ * yL + z2L_);
    z2L_ = sanitizeDouble(b2_ * xL - a2_ * yL);

    const double xR = static_cast<double>(sanitizeSample(right));
    const double yR = sanitizeDouble(b0_ * xR + z1R_);
    z1R_ = sanitizeDouble(b1_ * xR - a1_ * yR + z2R_);
    z2R_ = sanitizeDouble(b2_ * xR - a2_ * yR);

    left = sanitizeSample(static_cast<float>(yL));
    right = sanitizeSample(static_cast<float>(yR));
}

float BiquadFilter::processMono(float x) noexcept {
    const double xd = static_cast<double>(sanitizeSample(x));
    const double y = sanitizeDouble(b0_ * xd + z1L_);
    z1L_ = sanitizeDouble(b1_ * xd - a1_ * y + z2L_);
    z2L_ = sanitizeDouble(b2_ * xd - a2_ * y);
    return sanitizeSample(static_cast<float>(y));
}

} // namespace vb
