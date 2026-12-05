#pragma once

#include <cstdint>

namespace vb {

enum class BiquadType : uint8_t {
    HighPass = 0,
    LowPass = 1,
    LowShelf = 2,
    HighShelf = 3,
    Peak = 4,
    Notch = 5,
    BandPass = 6,
    AllPass = 7
};

/**
 * 64-bit internal Direct Form II Transposed stereo biquad filter (RBJ Audio EQ Cookbook).
 * Allocation-free and lock-free during process().
 */
class BiquadFilter {
public:
    void prepare(uint32_t sampleRate) noexcept;
    void reset() noexcept;
    void configure(BiquadType type, double freqHz, double gainDb, double q) noexcept;

    void processStereo(float& left, float& right) noexcept;
    float processMono(float x) noexcept;

private:
    double sampleRate_ = 48000.0;
    double b0_ = 1.0, b1_ = 0.0, b2_ = 0.0;
    double a1_ = 0.0, a2_ = 0.0;
    double z1L_ = 0.0, z2L_ = 0.0;
    double z1R_ = 0.0, z2R_ = 0.0;
};

} // namespace vb
