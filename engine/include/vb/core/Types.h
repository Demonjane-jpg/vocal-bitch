#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace vb {

constexpr float kPi = 3.14159265358979323846f;
constexpr double kPiD = 3.14159265358979323846;
constexpr double kInvSqrt2D = 0.70710678118654752440;
constexpr float kMinGainDb = -96.0f;
constexpr float kMaxGainDb = 60.0f;
constexpr uint32_t kMinSampleRate = 8000;
constexpr uint32_t kMaxSampleRate = 384000;

enum class ClipFadeCurve : uint8_t {
    Linear = 0,
    EqualPower = 1
};

enum class AudioApi : uint8_t {
    WasapiShared = 0,
    WasapiExclusive = 1,
    DirectSound = 2,
    Asio = 3
};

enum class BitDepth : uint8_t {
    Int16 = 16,
    Int24 = 24,
    Float32 = 32
};

inline float sanitizeSample(float x) noexcept {
    if (!std::isfinite(x)) return 0.0f;
    // Flush subnormals to zero to avoid denormal CPU spikes in DSP filters
    if (std::abs(x) < 1e-24f) return 0.0f;
    return x;
}

inline double sanitizeDouble(double x) noexcept {
    if (!std::isfinite(x)) return 0.0;
    if (std::abs(x) < 1e-30) return 0.0;
    return x;
}

inline float clampFinite(float v, float lo, float hi, float fallback) noexcept {
    if (!std::isfinite(v)) return fallback;
    return std::clamp(v, lo, hi);
}

inline double clampFiniteD(double v, double lo, double hi, double fallback) noexcept {
    if (!std::isfinite(v)) return fallback;
    return std::clamp(v, lo, hi);
}

inline uint32_t clampSampleRate(uint32_t sr) noexcept {
    if (sr == 0) return 48000u;
    return std::clamp(sr, kMinSampleRate, kMaxSampleRate);
}

inline float dbToLinear(float db) noexcept {
    if (!std::isfinite(db) || db <= kMinGainDb) return 0.0f;
    const float clamped = std::min(db, kMaxGainDb);
    return std::pow(10.0f, clamped / 20.0f);
}

inline float linearToDb(float lin) noexcept {
    if (!std::isfinite(lin) || lin <= 1e-6f) return -120.0f;
    return 20.0f * std::log10(lin);
}

inline float evalFade(float t, ClipFadeCurve curve) noexcept {
    if (!std::isfinite(t)) return 0.0f;
    t = std::clamp(t, 0.0f, 1.0f);
    if (curve == ClipFadeCurve::EqualPower) {
        return std::sin(t * (kPi * 0.5f));
    }
    return t;
}

inline void equalPowerPan(float pan, float& leftGain, float& rightGain) noexcept {
    const float clamped = clampFinite(pan, -1.0f, 1.0f, 0.0f);
    const float angle = (clamped + 1.0f) * (kPi * 0.25f);
    leftGain = std::cos(angle);
    rightGain = std::sin(angle);
}

} // namespace vb
