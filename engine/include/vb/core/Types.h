#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace vb {

constexpr float kPi = 3.14159265358979323846f;
constexpr float kMinGainDb = -96.0f;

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

inline float dbToLinear(float db) noexcept {
    if (db <= kMinGainDb) return 0.0f;
    return std::pow(10.0f, db / 20.0f);
}

inline float linearToDb(float lin) noexcept {
    if (lin <= 1e-6f) return -120.0f;
    return 20.0f * std::log10(lin);
}

inline float evalFade(float t, ClipFadeCurve curve) noexcept {
    t = std::clamp(t, 0.0f, 1.0f);
    if (curve == ClipFadeCurve::EqualPower) {
        return std::sin(t * (kPi * 0.5f));
    }
    return t;
}

inline void equalPowerPan(float pan, float& leftGain, float& rightGain) noexcept {
    const float clamped = std::clamp(pan, -1.0f, 1.0f);
    const float angle = (clamped + 1.0f) * (kPi * 0.25f);
    leftGain = std::cos(angle);
    rightGain = std::sin(angle);
}

} // namespace vb
