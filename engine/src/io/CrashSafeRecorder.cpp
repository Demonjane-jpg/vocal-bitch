#include "vb/io/CrashSafeRecorder.h"
#include "vb/core/Utf8Path.h"

#include <algorithm>
#include <cerrno>
#include <chrono>
#include <cmath>
#include <cstring>
#include <limits>

namespace vb {

namespace {

constexpr uint64_t kMaxRiffDataBytes = 0xFFFFFF00ull;

bool writeAll(std::FILE* fp, const void* ptr, size_t bytes) noexcept {
    if (!fp) return false;
    if (bytes == 0) return true;
    return std::fwrite(ptr, 1, bytes, fp) == bytes;
}

bool writeU16(std::FILE* fp, uint16_t v) noexcept {
    const uint8_t b[2] = { static_cast<uint8_t>(v & 0xFFu), static_cast<uint8_t>((v >> 8) & 0xFFu) };
    return writeAll(fp, b, 2);
}

bool writeU32(std::FILE* fp, uint32_t v) noexcept {
    const uint8_t b[4] = {
        static_cast<uint8_t>(v & 0xFFu),
        static_cast<uint8_t>((v >> 8) & 0xFFu),
        static_cast<uint8_t>((v >> 16) & 0xFFu),
        static_cast<uint8_t>((v >> 24) & 0xFFu)
    };
    return writeAll(fp, b, 4);
}

bool bytesPerSampleFor(BitDepth bd, uint16_t& bitsOut, uint16_t& fmtTagOut) noexcept {
    switch (bd) {
        case BitDepth::Int16:
            bitsOut = 16;
            fmtTagOut = 1;
            return true;
        case BitDepth::Int24:
            bitsOut = 24;
            fmtTagOut = 1;
            return true;
        case BitDepth::Float32:
            bitsOut = 32;
            fmtTagOut = 3;
            return true;
        default:
            return false;
    }
}

} // namespace

CrashSafeRecorder::~CrashSafeRecorder() {
    stop();
}

std::string CrashSafeRecorder::outputPath() const {
    std::lock_guard<std::mutex> lock(stateMutex_);
    return outputPath_;
}

std::string CrashSafeRecorder::lastError() const {
    std::lock_guard<std::mutex> lock(errorMutex_);
    return lastError_;
}

bool CrashSafeRecorder::start(
    const std::string& outputWavPath,
    uint32_t sampleRate,
    uint32_t channels,
    BitDepth bitDepth
) {
    std::lock_guard<std::mutex> lock(stateMutex_);

    auto setErr = [&](const std::string& msg) {
        std::lock_guard<std::mutex> el(errorMutex_);
        lastError_ = msg;
    };

    if (active_.load(std::memory_order_acquire) || writerThread_.joinable()) {
        setErr("Recorder is already active.");
        return false;
    }
    if (outputWavPath.empty()) {
        setErr("Recording output path is empty.");
        return false;
    }
    if (sampleRate < kMinSampleRate || sampleRate > kMaxSampleRate) {
        setErr("Invalid sampleRate (must be 8000-384000 Hz).");
        return false;
    }
    if (channels == 0 || channels > 65535u) {
        setErr("Invalid channel count (must be 1-65535).");
        return false;
    }

    uint16_t bits = 24;
    uint16_t fmtTag = 1;
    if (!bytesPerSampleFor(bitDepth, bits, fmtTag)) {
        setErr("Unsupported WAV bit depth.");
        return false;
    }

    const uint64_t bytesPerSamp = bits / 8u;
    const uint64_t blockAlign64 = static_cast<uint64_t>(channels) * bytesPerSamp;
    if (blockAlign64 == 0 || blockAlign64 > 65535ull) {
        setErr("WAV blockAlign exceeds 16-bit header limit.");
        return false;
    }
    const uint64_t byteRate64 = static_cast<uint64_t>(sampleRate) * blockAlign64;
    if (byteRate64 > std::numeric_limits<uint32_t>::max()) {
        setErr("WAV byteRate exceeds 32-bit header limit.");
        return false;
    }

    // Reserve >= 6 seconds of ring buffer capacity with overflow guard.
    const uint64_t minSamples64 = static_cast<uint64_t>(sampleRate) * static_cast<uint64_t>(channels) * 6ull;
    if (minSamples64 == 0 || minSamples64 > (size_t{1} << 29)) {
        setErr("Requested recording ring buffer exceeds memory limit.");
        return false;
    }

    UniqueFile fp(openFileUtf8(outputWavPath, "wb", true));
    if (!fp) {
        setErr("Failed to open recording file: " + outputWavPath);
        return false;
    }

    const uint16_t blockAlign = static_cast<uint16_t>(blockAlign64);
    const uint32_t byteRate = static_cast<uint32_t>(byteRate64);

    const bool hdrOk =
        writeAll(fp.get(), "RIFF", 4) &&
        writeU32(fp.get(), 36u) &&
        writeAll(fp.get(), "WAVE", 4) &&
        writeAll(fp.get(), "fmt ", 4) &&
        writeU32(fp.get(), 16u) &&
        writeU16(fp.get(), fmtTag) &&
        writeU16(fp.get(), static_cast<uint16_t>(channels)) &&
        writeU32(fp.get(), sampleRate) &&
        writeU32(fp.get(), byteRate) &&
        writeU16(fp.get(), blockAlign) &&
        writeU16(fp.get(), bits) &&
        writeAll(fp.get(), "data", 4) &&
        writeU32(fp.get(), 0u) &&
        (std::fflush(fp.get()) == 0);
    if (!hdrOk) {
        setErr("Failed to write initial WAV header: " + std::string(std::strerror(errno)));
        return false;
    }

    // Wait defensively for any stale RT writer count (always 0 here since active_ was false).
    while (rtWritersInFlight_.load(std::memory_order_acquire) != 0) {
        std::this_thread::yield();
    }

    try {
        ring_ = std::make_unique<SpscRingBuffer<float>>(static_cast<size_t>(minSamples64));
    } catch (const std::exception& e) {
        setErr(std::string("Failed to allocate recording ring buffer: ") + e.what());
        return false;
    }

    outputPath_ = outputWavPath;
    sampleRate_ = sampleRate;
    channels_ = channels;
    rtChannels_.store(channels, std::memory_order_release);
    bitDepth_ = bitDepth;
    framesWritten_.store(0, std::memory_order_release);
    droppedFrames_.store(0, std::memory_order_release);
    stopRequested_.store(false, std::memory_order_release);
    ioError_.store(false, std::memory_order_release);
    setErr("");

    file_ = fp.release();
    active_.store(true, std::memory_order_seq_cst);
    try {
        writerThread_ = std::thread(&CrashSafeRecorder::writerLoop, this);
    } catch (const std::exception& e) {
        active_.store(false, std::memory_order_seq_cst);
        while (rtWritersInFlight_.load(std::memory_order_acquire) != 0) {
            std::this_thread::yield();
        }
        if (file_) {
            std::fclose(file_);
            file_ = nullptr;
        }
        ring_.reset();
        setErr(std::string("Failed to launch recording writer thread: ") + e.what());
        return false;
    }
    return true;
}

void CrashSafeRecorder::pushSamplesFromRtThread(const float* interleavedSamples, size_t frameCount) noexcept {
    if (!interleavedSamples || frameCount == 0) return;

    // Announce in-flight writer BEFORE loading active_ so stop() never tears down ring_ underneath us.
    rtWritersInFlight_.fetch_add(1u, std::memory_order_seq_cst);
    if (active_.load(std::memory_order_seq_cst) && ring_) {
        const uint32_t ch = rtChannels_.load(std::memory_order_acquire);
        if (ch > 0 && frameCount <= (std::numeric_limits<size_t>::max() / ch)) {
            const size_t availSamples = ring_->availableToWrite();
            // Always push WHOLE frames so stereo L/R channels can never swap on buffer overrun!
            const size_t availWholeFrames = availSamples / ch;
            const size_t framesToPush = std::min(frameCount, availWholeFrames);
            size_t pushedFrames = 0;
            if (framesToPush > 0) {
                const size_t pushedSamples = ring_->push(interleavedSamples, framesToPush * ch);
                pushedFrames = pushedSamples / ch;
            }
            if (pushedFrames < frameCount) {
                droppedFrames_.fetch_add(frameCount - pushedFrames, std::memory_order_relaxed);
            }
        }
    }
    rtWritersInFlight_.fetch_sub(1u, std::memory_order_release);
}

bool CrashSafeRecorder::updateWavHeader(std::FILE* fp, uint64_t dataBytes, bool commitToDisk) {
    if (!fp) return false;
    if (std::fflush(fp) != 0) return false;

    const uint32_t clampedData = static_cast<uint32_t>(std::min<uint64_t>(dataBytes, kMaxRiffDataBytes));
    const uint32_t riffSize = 36u + clampedData;

    // Use 64-bit offsets so >2 GiB recordings never wrap 32-bit Windows long and overwrite byte 44!
    const bool ok =
        seekFile64(fp, 4, SEEK_SET) &&
        writeU32(fp, riffSize) &&
        seekFile64(fp, 40, SEEK_SET) &&
        writeU32(fp, clampedData) &&
        seekFile64(fp, 0, SEEK_END) &&
        (commitToDisk ? flushFileToDisk(fp) : (std::fflush(fp) == 0));
    return ok;
}

void CrashSafeRecorder::writerLoop() {
    constexpr size_t kChunkFrames = 2048;
    std::vector<float> scratch(kChunkFrames * channels_);
    std::vector<uint8_t> packedBytes;
    const size_t bytesPerSample = static_cast<size_t>(bitDepth_) / 8u;
    const size_t blockAlign = static_cast<size_t>(channels_) * bytesPerSample;
    uint64_t totalDataBytes = 0;
    auto lastFlush = std::chrono::steady_clock::now();

    auto latchError = [&](const std::string& msg) {
        if (!ioError_.exchange(true, std::memory_order_acq_rel)) {
            std::lock_guard<std::mutex> el(errorMutex_);
            lastError_ = msg;
        }
    };

    auto writeChunk = [&](size_t sampleCount) {
        if (sampleCount == 0 || !file_ || ioError_.load(std::memory_order_acquire)) return;

        // Enforce 4 GB standard RIFF data chunk limit cleanly (never append unreachable bytes).
        if (totalDataBytes >= kMaxRiffDataBytes) {
            latchError("Recording reached the 4 GB standard RIFF WAV file size limit.");
            return;
        }
        const uint64_t remainingBytes = kMaxRiffDataBytes - totalDataBytes;
        const size_t maxFramesLeft = static_cast<size_t>(remainingBytes / std::max<size_t>(1, blockAlign));
        const size_t reqFrames = sampleCount / channels_;
        const size_t framesToWrite = std::min(reqFrames, maxFramesLeft);
        if (framesToWrite == 0) {
            latchError("Recording reached the 4 GB standard RIFF WAV file size limit.");
            return;
        }
        const size_t samplesToWrite = framesToWrite * channels_;

        bool ok = false;
        if (bitDepth_ == BitDepth::Float32) {
            for (size_t i = 0; i < samplesToWrite; ++i) {
                scratch[i] = sanitizeSample(scratch[i]);
            }
            ok = writeAll(file_, scratch.data(), samplesToWrite * sizeof(float));
        } else if (bitDepth_ == BitDepth::Int16) {
            packedBytes.resize(samplesToWrite * 2);
            for (size_t i = 0; i < samplesToWrite; ++i) {
                const float s = std::clamp(sanitizeSample(scratch[i]), -1.0f, 1.0f);
                const int16_t v = static_cast<int16_t>(std::clamp(std::lround(s * 32767.0f), -32768L, 32767L));
                packedBytes[i * 2 + 0] = static_cast<uint8_t>(v & 0xFF);
                packedBytes[i * 2 + 1] = static_cast<uint8_t>((v >> 8) & 0xFF);
            }
            ok = writeAll(file_, packedBytes.data(), packedBytes.size());
        } else {
            packedBytes.resize(samplesToWrite * 3);
            for (size_t i = 0; i < samplesToWrite; ++i) {
                const double s = std::clamp(static_cast<double>(sanitizeSample(scratch[i])), -1.0, 1.0);
                int32_t v = static_cast<int32_t>(std::llround(s * 8388607.0));
                v = std::clamp(v, -8388608, 8388607);
                packedBytes[i * 3 + 0] = static_cast<uint8_t>(v & 0xFF);
                packedBytes[i * 3 + 1] = static_cast<uint8_t>((v >> 8) & 0xFF);
                packedBytes[i * 3 + 2] = static_cast<uint8_t>((v >> 16) & 0xFF);
            }
            ok = writeAll(file_, packedBytes.data(), packedBytes.size());
        }

        if (!ok) {
            latchError("Disk write error during recording: " + std::string(std::strerror(errno)));
            return;
        }

        totalDataBytes += static_cast<uint64_t>(framesToWrite) * blockAlign;
        framesWritten_.fetch_add(framesToWrite, std::memory_order_release);

        if (framesToWrite < reqFrames) {
            latchError("Recording reached the 4 GB standard RIFF WAV file size limit.");
        }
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
        if (!ioError_.load(std::memory_order_acquire) &&
            std::chrono::duration_cast<std::chrono::milliseconds>(now - lastFlush).count() >= 400) {
            if (!updateWavHeader(file_, totalDataBytes, true)) {
                latchError("Failed flushing crash-safe WAV header to disk.");
            }
            lastFlush = now;
        }
    }

    // Drain any final whole frames after all in-flight RT writers have exited.
    while (ring_->availableToRead() >= channels_ && !ioError_.load(std::memory_order_acquire)) {
        const size_t availFrames = ring_->availableToRead() / channels_;
        const size_t framesToRead = std::min(availFrames, kChunkFrames);
        const size_t popped = ring_->pop(scratch.data(), framesToRead * channels_);
        writeChunk(popped);
    }

    if (file_) {
        if (!updateWavHeader(file_, totalDataBytes, true)) {
            latchError("Failed updating final WAV header.");
        }
        if (std::fclose(file_) != 0) {
            latchError("Failed closing recorded WAV file cleanly.");
        }
        file_ = nullptr;
    }
}

RecordingStopResult CrashSafeRecorder::stop() {
    std::lock_guard<std::mutex> lock(stateMutex_);
    RecordingStopResult res;
    res.filePath = outputPath_;

    if (!active_.load(std::memory_order_acquire) && !writerThread_.joinable()) {
        res.ok = !ioError_.load(std::memory_order_acquire);
        res.framesWritten = framesWritten_.load(std::memory_order_acquire);
        res.droppedFrames = droppedFrames_.load(std::memory_order_acquire);
        if (!res.ok) {
            std::lock_guard<std::mutex> el(errorMutex_);
            res.errorMessage = lastError_;
        }
        return res;
    }

    // 1. Disallow new RT pushes and wait for any in-flight RT callback to exit pushSamplesFromRtThread().
    active_.store(false, std::memory_order_seq_cst);
    while (rtWritersInFlight_.load(std::memory_order_acquire) != 0) {
        std::this_thread::yield();
    }

    // 2. Signal writer thread to drain remaining samples and exit cleanly.
    stopRequested_.store(true, std::memory_order_release);
    if (writerThread_.joinable()) {
        writerThread_.join();
    }

    res.framesWritten = framesWritten_.load(std::memory_order_acquire);
    res.droppedFrames = droppedFrames_.load(std::memory_order_acquire);
    res.ok = !ioError_.load(std::memory_order_acquire);
    if (!res.ok) {
        std::lock_guard<std::mutex> el(errorMutex_);
        res.errorMessage = lastError_;
    }
    return res;
}

} // namespace vb
