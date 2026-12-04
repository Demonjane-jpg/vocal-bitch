#pragma once

#include <atomic>
#include <cstddef>
#include <vector>

namespace vb {

/**
 * Lock-free single-producer / single-consumer ring buffer for real-time audio.
 * Capacity is rounded up to the next power of two at construction.
 * No allocations or locks occur during push() or pop().
 */
template <typename T>
class SpscRingBuffer {
public:
    explicit SpscRingBuffer(size_t minCapacity)
        : capacity_(nextPowerOfTwo(minCapacity < 2 ? 2 : minCapacity))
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

    void reset() noexcept {
        readIndex_.store(0, std::memory_order_release);
        writeIndex_.store(0, std::memory_order_release);
    }

private:
    static size_t nextPowerOfTwo(size_t v) noexcept {
        size_t p = 1;
        while (p < v) p <<= 1;
        return p;
    }

    const size_t capacity_;
    const size_t mask_;
    std::vector<T> buffer_;
    alignas(64) std::atomic<size_t> writeIndex_{0};
    alignas(64) std::atomic<size_t> readIndex_{0};
};

} // namespace vb
