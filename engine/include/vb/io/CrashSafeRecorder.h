#pragma once

#include "vb/core/SpscRingBuffer.h"
#include "vb/core/Types.h"

#include <atomic>
#include <cstdint>
#include <cstdio>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace vb {

struct RecordingStopResult {
    bool ok = false;
    std::string filePath;
    uint64_t framesWritten = 0;
    uint64_t droppedFrames = 0;
    std::string errorMessage;
};

/**
 * Crash-safe disk-streaming WAV recorder.
 * Real-time thread calls pushSamplesFromRtThread() (100% lock-free, whole-frame aligned, UAF-safe).
 * Background thread writes chunks to disk and flushes WAV header sizes periodically (64-bit offsets + OS commit)
 * so an unexpected power loss or crash preserves audio up to the last flush.
 */
class CrashSafeRecorder {
public:
    CrashSafeRecorder() = default;
    ~CrashSafeRecorder();

    CrashSafeRecorder(const CrashSafeRecorder&) = delete;
    CrashSafeRecorder& operator=(const CrashSafeRecorder&) = delete;

    bool start(
        const std::string& outputWavPath,
        uint32_t sampleRate,
        uint32_t channels,
        BitDepth bitDepth = BitDepth::Int24
    );

    // Real-time thread only: lock-free, whole-frame atomic push
    void pushSamplesFromRtThread(const float* interleavedSamples, size_t frameCount) noexcept;

    // Control thread: waits for in-flight RT writers, drains ring buffer, updates final header, closes file
    RecordingStopResult stop();

    bool isRecording() const noexcept { return active_.load(std::memory_order_acquire); }
    uint64_t framesWritten() const noexcept { return framesWritten_.load(std::memory_order_acquire); }
    uint64_t droppedFrames() const noexcept { return droppedFrames_.load(std::memory_order_acquire); }
    std::string outputPath() const;
    std::string lastError() const;

private:
    void writerLoop();
    bool updateWavHeader(std::FILE* fp, uint64_t dataBytes, bool commitToDisk);

    mutable std::mutex stateMutex_;
    std::string outputPath_;
    uint32_t sampleRate_ = 48000;
    uint32_t channels_ = 2;
    std::atomic<uint32_t> rtChannels_{2};
    BitDepth bitDepth_ = BitDepth::Int24;

    std::unique_ptr<SpscRingBuffer<float>> ring_;
    std::thread writerThread_;
    std::atomic<bool> active_{false};
    std::atomic<uint32_t> rtWritersInFlight_{0};
    std::atomic<bool> stopRequested_{false};
    std::atomic<uint64_t> framesWritten_{0};
    std::atomic<uint64_t> droppedFrames_{0};
    std::atomic<bool> ioError_{false};
    std::FILE* file_ = nullptr;
    mutable std::mutex errorMutex_;
    std::string lastError_;
};

} // namespace vb
