#include "vb/dsp/BiquadFilter.h"
#include "vb/core/Types.h"

#include <algorithm>
#include <cmath>

namespace vb {

void BiquadFilter::prepare(uint32_t sampleRate) noexcept {
    sampleRate_ = sampleRate > 0 ? static_cast<double>(sampleRate) : 48000.0;
    reset();
}

void BiquadFilter::reset() noexcept {
    z1L_ = z2L_ = 0.0;
    z1R_ = z2R_ = 0.0;
}

void BiquadFilter::configure(BiquadType type, double freqHz, double gainDb, double q) noexcept {
    const double nyquist = sampleRate_ * 0.49;
    const double fc = std::clamp(freqHz, 12.0, std::max(100.0, nyquist));
    const double safeQ = std::clamp(q, 0.1, 24.0);
    const double w0 = 2.0 * static_cast<double>(kPi) * fc / sampleRate_;
    const double cosW0 = std::cos(w0);
    const double sinW0 = std::sin(w0);
    const double alpha = sinW0 / (2.0 * safeQ);
    const double A = std::pow(10.0, std::clamp(gainDb, -36.0, 36.0) / 40.0);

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

    if (std::abs(a0) < 1e-12) a0 = 1.0;
    b0_ = b0 / a0;
    b1_ = b1 / a0;
    b2_ = b2 / a0;
    a1_ = a1 / a0;
    a2_ = a2 / a0;
}

void BiquadFilter::processStereo(float& left, float& right) noexcept {
    const double xL = static_cast<double>(sanitizeSample(left));
    const double yL = b0_ * xL + z1L_;
    z1L_ = b1_ * xL - a1_ * yL + z2L_;
    z2L_ = b2_ * xL - a2_ * yL;

    const double xR = static_cast<double>(sanitizeSample(right));
    const double yR = b0_ * xR + z1R_;
    z1R_ = b1_ * xR - a1_ * yR + z2R_;
    z2R_ = b2_ * xR - a2_ * yR;

    left = sanitizeSample(static_cast<float>(yL));
    right = sanitizeSample(static_cast<float>(yR));
}

float BiquadFilter::processMono(float x) noexcept {
    const double xd = static_cast<double>(sanitizeSample(x));
    const double y = b0_ * xd + z1L_;
    z1L_ = b1_ * xd - a1_ * y + z2L_;
    z2L_ = b2_ * xd - a2_ * y;
    return sanitizeSample(static_cast<float>(y));
}

} // namespace vb
