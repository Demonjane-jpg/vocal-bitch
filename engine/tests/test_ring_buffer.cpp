#include <catch2/catch_test_macros.hpp>
#include "vb/core/SpscRingBuffer.h"

#include <cstdint>
#include <numeric>
#include <thread>
#include <vector>

TEST_CASE("SpscRingBuffer single-threaded push and pop", "[ring]") {
    vb::SpscRingBuffer<float> rb(16);
    std::vector<float> in = {1.0f, 2.0f, 3.0f, 4.0f, 5.0f};
    REQUIRE(rb.push(in.data(), in.size()) == 5);
    REQUIRE(rb.availableToRead() == 5);

    std::vector<float> out(5, 0.0f);
    REQUIRE(rb.pop(out.data(), 5) == 5);
    REQUIRE(out == in);
    REQUIRE(rb.availableToRead() == 0);
}

TEST_CASE("SpscRingBuffer concurrent 1M sample integrity", "[ring]") {
    constexpr size_t kTotal = 1000000;
    vb::SpscRingBuffer<uint32_t> rb(4096);

    std::thread producer([&]() {
        std::vector<uint32_t> chunk(127);
        size_t sent = 0;
        while (sent < kTotal) {
            const size_t n = std::min(chunk.size(), kTotal - sent);
            for (size_t i = 0; i < n; ++i) {
                chunk[i] = static_cast<uint32_t>(sent + i);
            }
            size_t pushed = 0;
            while (pushed < n) {
                pushed += rb.push(chunk.data() + pushed, n - pushed);
            }
            sent += n;
        }
    });

    std::vector<uint32_t> received;
    received.reserve(kTotal);
    std::thread consumer([&]() {
        std::vector<uint32_t> chunk(193);
        while (received.size() < kTotal) {
            const size_t n = rb.pop(chunk.data(), chunk.size());
            for (size_t i = 0; i < n; ++i) {
                received.push_back(chunk[i]);
            }
        }
    });

    producer.join();
    consumer.join();

    REQUIRE(received.size() == kTotal);
    bool exact = true;
    for (size_t i = 0; i < kTotal; ++i) {
        if (received[i] != static_cast<uint32_t>(i)) {
            exact = false;
            break;
        }
    }
    REQUIRE(exact);
}
