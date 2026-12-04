#include <catch2/catch_test_macros.hpp>
#include <catch2/matchers/catch_matchers_floating_point.hpp>

#include "vb/io/CrashSafeRecorder.h"
#include "vb/io/WavIO.h"
#include "vb/io/WaveformCache.h"
#include "vb/timeline/OfflineRenderer.h"

#include <cmath>
#include <filesystem>
#include <thread>
#include <vector>

namespace fs = std::filesystem;

namespace {

vb::AudioBuffer makeTestTone(uint32_t rate, size_t frames, float freqHz) {
    vb::AudioBuffer buf;
    buf.sampleRate = rate;
    buf.channels = 2;
    buf.frameCount = frames;
    buf.samples.resize(frames * 2);
    for (size_t i = 0; i < frames; ++i) {
        const float s = 0.5f * std::sin(2.0f * vb::kPi * freqHz * static_cast<float>(i) / static_cast<float>(rate));
        buf.samples[i * 2 + 0] = s;
        buf.samples[i * 2 + 1] = -s; // inverted R for stereo distinction
    }
    return buf;
}

} // namespace

TEST_CASE("WavIO 16/24/32f round-trip and resampling", "[io]") {
    const fs::path tmpDir = fs::temp_directory_path() / "vb_test_wav";
    fs::create_directories(tmpDir);

    const auto src = makeTestTone(48000, 24000, 1000.0f);

    for (auto depth : { vb::BitDepth::Int16, vb::BitDepth::Int24, vb::BitDepth::Float32 }) {
        const fs::path p = tmpDir / ("tone_" + std::to_string(static_cast<int>(depth)) + ".wav");
        const auto wr = vb::writeWavFile(p.string(), src, depth, true);
        REQUIRE(wr.ok);

        const auto rd = vb::readWavFile(p.string(), 48000);
        REQUIRE(rd.ok);
        REQUIRE(rd.buffer.frameCount == src.frameCount);
        REQUIRE(rd.buffer.sampleRate == 48000);

        double maxErr = 0.0;
        for (size_t i = 0; i < src.samples.size(); ++i) {
            maxErr = std::max<double>(maxErr, std::abs(src.samples[i] - rd.buffer.samples[i]));
        }
        const double tol = (depth == vb::BitDepth::Int16) ? 1e-3 : 1e-5;
        REQUIRE(maxErr < tol);
    }

    // Resample 48 kHz -> 44.1 kHz
    const fs::path p24 = tmpDir / "tone_24.wav";
    const auto resampled = vb::readWavFile(p24.string(), 44100);
    REQUIRE(resampled.ok);
    REQUIRE(resampled.buffer.sampleRate == 44100);
    // 0.5s at 44100 Hz ~= 22050 frames
    REQUIRE(std::abs(static_cast<long>(resampled.buffer.frameCount) - 22050L) <= 16);

    fs::remove_all(tmpDir);
}

TEST_CASE("CrashSafeRecorder flushes playable WAV during active recording", "[recorder]") {
    const fs::path tmpDir = fs::temp_directory_path() / "vb_test_rec";
    fs::create_directories(tmpDir);
    const fs::path recPath = tmpDir / "take1.wav";

    vb::CrashSafeRecorder recorder;
    REQUIRE(recorder.start(recPath.string(), 48000, 2, vb::BitDepth::Int24));

    const auto tone = makeTestTone(48000, 48000, 440.0f); // 1 second
    for (size_t off = 0; off < tone.frameCount; off += 256) {
        const size_t n = std::min<size_t>(256, tone.frameCount - off);
        recorder.pushSamplesFromRtThread(tone.samples.data() + off * 2, n);
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }

    // Allow background periodic flush
    std::this_thread::sleep_for(std::chrono::milliseconds(500));
    // Verify file already has valid flushed WAV data before stop()
    const auto midRead = vb::readWavFile(recPath.string(), 48000);
    REQUIRE(midRead.ok);
    REQUIRE(midRead.buffer.frameCount > 0);

    const auto stopRes = recorder.stop();
    REQUIRE(stopRes.ok);
    REQUIRE(stopRes.framesWritten == 48000);
    REQUIRE(stopRes.droppedFrames == 0);

    const auto finalRead = vb::readWavFile(recPath.string(), 48000);
    REQUIRE(finalRead.ok);
    REQUIRE(finalRead.buffer.frameCount == 48000);

    fs::remove_all(tmpDir);
}

TEST_CASE("WaveformCache multi-resolution peaks match raw audio", "[peaks]") {
    const auto tone = makeTestTone(48000, 16384, 220.0f);
    const auto cache = vb::WaveformCache::buildFromBuffer(tone);
    const auto peaks = cache.queryPeaks(0, 16384, 64);
    REQUIRE(peaks.size() == 64);
    // L = +sin, R = -sin => mono fold is 0; let's test mono-identical buffer
    vb::AudioBuffer monoTone = tone;
    for (size_t i = 0; i < monoTone.frameCount; ++i) {
        monoTone.samples[i * 2 + 1] = monoTone.samples[i * 2 + 0];
    }
    const auto cache2 = vb::WaveformCache::buildFromBuffer(monoTone);
    const auto peaks2 = cache2.queryPeaks(0, 16384, 64);
    REQUIRE(peaks2.size() == 64);
    REQUIRE(peaks2[10].max > 0.45f);
    REQUIRE(peaks2[10].min < -0.45f);
}
