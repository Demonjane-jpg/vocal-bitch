#pragma once

#include "vb/core/Types.h"

#include <cmath>
#include <complex>
#include <cstddef>
#include <utility>
#include <vector>

namespace vb {

inline constexpr bool isPowerOfTwo(size_t n) noexcept {
    return n != 0 && (n & (n - 1)) == 0;
}

inline double wrapPhase(double p) noexcept {
    if (!std::isfinite(p)) return 0.0;
    const double twoPi = 2.0 * kPiD;
    double r = std::fmod(p + kPiD, twoPi);
    if (r < 0.0) r += twoPi;
    return r - kPiD;
}

/**
 * In-place double-precision radix-2 Cooley-Tukey FFT.
 * Returns false (no-op, no OOB access) if data.size() is not a power of two.
 */
inline bool fftRadix2(std::vector<std::complex<double>>& data, bool inverse) noexcept {
    const size_t n = data.size();
    if (!isPowerOfTwo(n)) return false;
    if (n <= 1) return true;

    for (size_t i = 1, j = 0; i < n; ++i) {
        size_t bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) std::swap(data[i], data[j]);
    }

    const double sign = inverse ? 2.0 : -2.0;
    for (size_t len = 2; len <= n; len <<= 1) {
        const size_t half = len >> 1;
        const double step = sign * kPiD / static_cast<double>(len);
        for (size_t i = 0; i < n; i += len) {
            for (size_t j = 0; j < half; ++j) {
                // Direct trig evaluation avoids recursive floating-point phase drift across large transforms.
                const double ang = step * static_cast<double>(j);
                const std::complex<double> w(std::cos(ang), std::sin(ang));
                const std::complex<double> u = data[i + j];
                const std::complex<double> v = data[i + j + half] * w;
                data[i + j] = u + v;
                data[i + j + half] = u - v;
            }
        }
    }

    if (inverse) {
        const double invN = 1.0 / static_cast<double>(n);
        for (auto& c : data) c *= invN;
    }
    return true;
}

} // namespace vb
