#include "vb/io/CrashSafeRecorder.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#ifdef _WIN32
#include <share.h>
#endif

namespace vb {

namespace {

void writeU16(std::FILE* fp, uint16_t v) {
    uint8_t b[2] = { static_cast<uint8_t>(v & 0xFFu), static_cast<uint8_t>((v >> 8) & 0xFFu) };
    std::fwrite(b, 1, 2, fp);
}

void writeU32(std::FILE* fp, uint32_t v) {
    uint8_t b[4] = {
        static_cast<uint8_t>(v & 0xFFu),
        static_cast<uint8_t>((v >> 8) & 0xFFu),
        static_cast<uint8_t>((v >> 16) & 0xFFu),
        static_cast<uint8_t>((v >> 24) & 0xFFu)
    };
    std::fwrite(b, 1, 4, fp);
}

} // namespace

CrashSafeRecorder::~CrashSafeRecorder() {
    if (active_.load(std::memory_order_acquire) || writerThread_.joinable()) {
        stop();
    }
}

bool CrashSafeRecorder::start(
    const std::string& outputWavPath,
    uint32_t sampleRate,
    uint32_t channels,
    BitDepth bitDepth
) {
    if (active_.load(std::memory_order_acquire)) {
        lastError_ = "Recorder is already active.";
        return false;
    }
    if (channels == 0 || sampleRate == 0) {
        lastError_ = "Invalid sampleRate or channel count.";
        return false;
    }

#ifdef _WIN32
    std::FILE* fp = _fsopen(outputWavPath.c_str(), "wb", _SH_DENYNO);
#else
    std::FILE* fp = std::fopen(outputWavPath.c_str(), "wb");
#endif
    if (!fp) {
        lastError_ = "Failed to open recording file: " + outputWavPath;
        return false;
    }

    outputPath_ = outputWavPath;
    sampleRate_ = sampleRate;
    channels_ = channels;
    bitDepth_ = bitDepth;
    framesWritten_.store(0, std::memory_order_release);
    droppedFrames_.store(0, std::memory_order_release);
    stopRequested_.store(false, std::memory_order_release);

    // Reserve >= 6 seconds of ring buffer capacity
    const size_t minSamples = static_cast<size_t>(sampleRate) * channels * 6;
    ring_ = std::make_unique<SpscRingBuffer<float>>(minSamples);

    const uint16_t bits = static_cast<uint16_t>(bitDepth_);
    const uint16_t fmtTag = (bitDepth_ == BitDepth::Float32) ? 3u : 1u;
    const uint16_t blockAlign = static_cast<uint16_t>(channels_ * (bits / 8u));
    const uint32_t byteRate = sampleRate_ * blockAlign;

    std::fwrite("RIFF", 1, 4, fp);
    writeU32(fp, 36u);
    std::fwrite("WAVE", 1, 4, fp);
    std::fwrite("fmt ", 1, 4, fp);
    writeU32(fp, 16u);
    writeU16(fp, fmtTag);
    writeU16(fp, static_cast<uint16_t>(channels_));
    writeU32(fp, sampleRate_);
    writeU32(fp, byteRate);
    writeU16(fp, blockAlign);
    writeU16(fp, bits);
    std::fwrite("data", 1, 4, fp);
    writeU32(fp, 0u);
    std::fflush(fp);

    file_ = fp;
    active_.store(true, std::memory_order_release);
    writerThread_ = std::thread(&CrashSafeRecorder::writerLoop, this);
    return true;
}

void CrashSafeRecorder::pushSamplesFromRtThread(const float* interleavedSamples, size_t frameCount) noexcept {
    if (!active_.load(std::memory_order_acquire) || !ring_ || frameCount == 0) {
        return;
    }
    const size_t samplesToPush = frameCount * channels_;
    const size_t pushed = ring_->push(interleavedSamples, samplesToPush);
    if (pushed < samplesToPush) {
        const size_t dropped = (samplesToPush - pushed) / channels_;
        droppedFrames_.fetch_add(dropped, std::memory_order_relaxed);
    }
}

void CrashSafeRecorder::updateWavHeader(std::FILE* fp, uint64_t dataBytes) {
    if (!fp) return;
    std::fflush(fp);
    const uint32_t clampedData = static_cast<uint32_t>(std::min<uint64_t>(dataBytes, 0xFFFFFF00ull));
    const uint32_t riffSize = 36u + clampedData;

    const long currentPos = std::ftell(fp);
    std::fseek(fp, 4, SEEK_SET);
    writeU32(fp, riffSize);
    std::fseek(fp, 40, SEEK_SET);
    writeU32(fp, clampedData);
    std::fseek(fp, currentPos, SEEK_SET);
    std::fflush(fp);
}

void CrashSafeRecorder::writerLoop() {
    constexpr size_t kChunkFrames = 2048;
    std::vector<float> scratch(kChunkFrames * channels_);
    std::vector<uint8_t> packedBytes;
    const size_t bytesPerSample = static_cast<size_t>(bitDepth_) / 8u;
    uint64_t totalDataBytes = 0;
    auto lastFlush = std::chrono::steady_clock::now();

    auto writeChunk = [&](size_t sampleCount) {
        if (sampleCount == 0 || !file_) return;
        if (bitDepth_ == BitDepth::Float32) {
            for (size_t i = 0; i < sampleCount; ++i) {
                scratch[i] = sanitizeSample(scratch[i]);
            }
            std::fwrite(scratch.data(), sizeof(float), sampleCount, file_);
        } else if (bitDepth_ == BitDepth::Int16) {
            packedBytes.resize(sampleCount * 2);
            for (size_t i = 0; i < sampleCount; ++i) {
                const float s = std::clamp(sanitizeSample(scratch[i]), -1.0f, 1.0f);
                const int16_t v = static_cast<int16_t>(std::clamp(std::lround(s * 32767.0f), -32768L, 32767L));
                packedBytes[i * 2 + 0] = static_cast<uint8_t>(v & 0xFF);
                packedBytes[i * 2 + 1] = static_cast<uint8_t>((v >> 8) & 0xFF);
            }
            std::fwrite(packedBytes.data(), 1, packedBytes.size(), file_);
        } else {
            packedBytes.resize(sampleCount * 3);
            for (size_t i = 0; i < sampleCount; ++i) {
                const double s = std::clamp(static_cast<double>(sanitizeSample(scratch[i])), -1.0, 1.0);
                int32_t v = static_cast<int32_t>(std::llround(s * 8388607.0));
                v = std::clamp(v, -8388608, 8388607);
                packedBytes[i * 3 + 0] = static_cast<uint8_t>(v & 0xFF);
                packedBytes[i * 3 + 1] = static_cast<uint8_t>((v >> 8) & 0xFF);
                packedBytes[i * 3 + 2] = static_cast<uint8_t>((v >> 16) & 0xFF);
            }
            std::fwrite(packedBytes.data(), 1, packedBytes.size(), file_);
        }

        const uint64_t frames = sampleCount / channels_;
        totalDataBytes += sampleCount * bytesPerSample;
        framesWritten_.fetch_add(frames, std::memory_order_release);
    };

    while (true) {
        const size_t avail = ring_->availableToRead();
        const size_t completeFrames = avail / channels_;
        if (completeFrames > 0) {
            const size_t framesToRead = std::min(completeFrames, kChunkFrames);
            const size_t popped = ring_->pop(scratch.data(), framesToRead * channels_);
            writeChunk(popped);
        } else if (stopRequested_.load(std::memory_order_acquire)) {
            break;
        } else {
            std::this_thread::sleep_for(std::chrono::milliseconds(8));
        }

        const auto now = std::chrono::steady_clock::now();
        if (std::chrono::duration_cast<std::chrono::milliseconds>(now - lastFlush).count() >= 400) {
            updateWavHeader(file_, totalDataBytes);
            lastFlush = now;
        }
    }

    // Drain any final samples
    while (ring_->availableToRead() >= channels_) {
        const size_t availFrames = ring_->availableToRead() / channels_;
        const size_t framesToRead = std::min(availFrames, kChunkFrames);
        const size_t popped = ring_->pop(scratch.data(), framesToRead * channels_);
        writeChunk(popped);
    }

    updateWavHeader(file_, totalDataBytes);
    if (file_) {
        std::fclose(file_);
        file_ = nullptr;
    }
}

RecordingStopResult CrashSafeRecorder::stop() {
    RecordingStopResult res;
    res.filePath = outputPath_;

    if (!active_.load(std::memory_order_acquire)) {
        res.ok = true;
        res.framesWritten = framesWritten_.load(std::memory_order_acquire);
        res.droppedFrames = droppedFrames_.load(std::memory_order_acquire);
        return res;
    }

    active_.store(false, std::memory_order_release);
    stopRequested_.store(true, std::memory_order_release);
    if (writerThread_.joinable()) {
        writerThread_.join();
    }

    res.ok = true;
    res.framesWritten = framesWritten_.load(std::memory_order_acquire);
    res.droppedFrames = droppedFrames_.load(std::memory_order_acquire);
    return res;
}

} // namespace vb
