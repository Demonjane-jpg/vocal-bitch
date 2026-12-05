#pragma once

#include <algorithm>
#include <atomic>
#include <cstddef>
#include <limits>
#include <stdexcept>
#include <vector>

namespace vb {

/**
 * Lock-free single-producer / single-consumer ring buffer for real-time audio.
 * Usable capacity() is always >= minCapacity (rounded up to a power-of-two internal array + 1 sentinel slot).
 * No allocations or locks occur during push() or pop().
 */
#ifdef _MSC_VER
#pragma warning(push)
#pragma warning(disable : 4324) // Intentional cache-line alignment padding to prevent false sharing
#endif
template <typename T>
class SpscRingBuffer {
public:
    explicit SpscRingBuffer(size_t minCapacity)
        : capacity_(nextPowerOfTwoForUsable(minCapacity))
        , mask_(capacity_ - 1)
        , buffer_(capacity_) {}

    size_t capacity() const noexcept { return capacity_ - 1; }

    size_t availableToRead() const noexcept {
        const size_t w = writeIndex_.load(std::memory_order_acquire);
        const size_t r = readIndex_.load(std::memory_order_relaxed);
        return (w - r) & mask_;
    }

    size_t availableToWrite() const noexcept {
        const size_t r = readIndex_.load(std::memory_order_acquire);
        const size_t w = writeIndex_.load(std::memory_order_relaxed);
        return (r - w - 1) & mask_;
    }

    size_t push(const T* data, size_t count) noexcept {
        if (!data || count == 0) return 0;
        const size_t r = readIndex_.load(std::memory_order_acquire);
        const size_t w = writeIndex_.load(std::memory_order_relaxed);
        const size_t freeSpace = (r - w - 1) & mask_;
        const size_t toWrite = count < freeSpace ? count : freeSpace;
        if (toWrite == 0) return 0;

        const size_t firstChunk = std::min(toWrite, capacity_ - w);
        for (size_t i = 0; i < firstChunk; ++i) {
            buffer_[w + i] = data[i];
        }
        const size_t secondChunk = toWrite - firstChunk;
        for (size_t i = 0; i < secondChunk; ++i) {
            buffer_[i] = data[firstChunk + i];
        }

        writeIndex_.store((w + toWrite) & mask_, std::memory_order_release);
        return toWrite;
    }

    size_t pop(T* dest, size_t count) noexcept {
        if (!dest || count == 0) return 0;
        const size_t w = writeIndex_.load(std::memory_order_acquire);
        const size_t r = readIndex_.load(std::memory_order_relaxed);
        const size_t avail = (w - r) & mask_;
        const size_t toRead = count < avail ? count : avail;
        if (toRead == 0) return 0;

        const size_t firstChunk = std::min(toRead, capacity_ - r);
        for (size_t i = 0; i < firstChunk; ++i) {
            dest[i] = buffer_[r + i];
        }
        const size_t secondChunk = toRead - firstChunk;
        for (size_t i = 0; i < secondChunk; ++i) {
            dest[firstChunk + i] = buffer_[i];
        }

        readIndex_.store((r + toRead) & mask_, std::memory_order_release);
        return toRead;
    }

    /**
     * Quiescent-only reset: must ONLY be called when both producer and consumer threads are stopped.
     */
    void reset() noexcept {
        readIndex_.store(0, std::memory_order_release);
        writeIndex_.store(0, std::memory_order_release);
    }

private:
    static size_t nextPowerOfTwoForUsable(size_t minUsable) {
        constexpr size_t kMaxPow2 = size_t{1} << (std::numeric_limits<size_t>::digits - 1);
        if (minUsable >= kMaxPow2) {
            throw std::length_error("SpscRingBuffer capacity overflow");
        }
        const size_t needed = (minUsable < 1 ? 1 : minUsable) + 1;
        size_t p = 2;
        while (p < needed) {
            p <<= 1;
        }
        return p;
    }

    const size_t capacity_;
    const size_t mask_;
    std::vector<T> buffer_;
    alignas(64) std::atomic<size_t> writeIndex_{0};
    alignas(64) std::atomic<size_t> readIndex_{0};
};
#ifdef _MSC_VER
#pragma warning(pop)
#endif

} // namespace vb
