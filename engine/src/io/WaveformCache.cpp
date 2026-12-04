#include "vb/io/WaveformCache.h"

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <limits>

namespace vb {

namespace {

constexpr char kMagic[8] = { 'V', 'B', 'P', 'K', 'S', '0', '0', '1' };

std::vector<PeakPair> downsampleFromBuffer(const AudioBuffer& buffer, size_t binSize) {
    if (buffer.frameCount == 0 || buffer.channels == 0) return {};
    const size_t numBins = (buffer.frameCount + binSize - 1) / binSize;
    std::vector<PeakPair> out(numBins);

    for (size_t b = 0; b < numBins; ++b) {
        const size_t start = b * binSize;
        const size_t end = std::min(start + binSize, buffer.frameCount);
        float minV = std::numeric_limits<float>::max();
        float maxV = std::numeric_limits<float>::lowest();

        for (size_t f = start; f < end; ++f) {
            float mono = 0.0f;
            for (uint32_t c = 0; c < buffer.channels; ++c) {
                mono += buffer.samples[f * buffer.channels + c];
            }
            mono /= static_cast<float>(buffer.channels);
            if (mono < minV) minV = mono;
            if (mono > maxV) maxV = mono;
        }
        out[b] = { minV, maxV };
    }
    return out;
}

std::vector<PeakPair> downsampleFromPeaks(const std::vector<PeakPair>& src, size_t factor) {
    if (src.empty()) return {};
    const size_t numBins = (src.size() + factor - 1) / factor;
    std::vector<PeakPair> out(numBins);
    for (size_t b = 0; b < numBins; ++b) {
        const size_t start = b * factor;
        const size_t end = std::min(start + factor, src.size());
        float minV = std::numeric_limits<float>::max();
        float maxV = std::numeric_limits<float>::lowest();
        for (size_t i = start; i < end; ++i) {
            minV = std::min(minV, src[i].min);
            maxV = std::max(maxV, src[i].max);
        }
        out[b] = { minV, maxV };
    }
    return out;
}

} // namespace

WaveformCache WaveformCache::buildFromBuffer(const AudioBuffer& buffer) {
    WaveformCache cache;
    cache.sampleRate = buffer.sampleRate;
    cache.channels = buffer.channels;
    cache.frameCount = buffer.frameCount;

    cache.level64 = downsampleFromBuffer(buffer, 64);
    cache.level256 = downsampleFromPeaks(cache.level64, 4);
    cache.level1024 = downsampleFromPeaks(cache.level256, 4);
    cache.level4096 = downsampleFromPeaks(cache.level1024, 4);
    return cache;
}

bool WaveformCache::saveToFile(const std::string& cachePath) const {
    std::FILE* fp = std::fopen(cachePath.c_str(), "wb");
    if (!fp) return false;

    std::fwrite(kMagic, 1, 8, fp);
    const uint32_t header[4] = {
        sampleRate,
        channels,
        static_cast<uint32_t>(frameCount & 0xFFFFFFFFull),
        static_cast<uint32_t>((frameCount >> 32) & 0xFFFFFFFFull)
    };
    std::fwrite(header, sizeof(uint32_t), 4, fp);

    auto writeVec = [&](const std::vector<PeakPair>& vec) {
        const uint32_t count = static_cast<uint32_t>(vec.size());
        std::fwrite(&count, sizeof(uint32_t), 1, fp);
        if (count > 0) {
            std::fwrite(vec.data(), sizeof(PeakPair), count, fp);
        }
    };

    writeVec(level64);
    writeVec(level256);
    writeVec(level1024);
    writeVec(level4096);
    std::fclose(fp);
    return true;
}

bool WaveformCache::loadFromFile(const std::string& cachePath) {
    std::FILE* fp = std::fopen(cachePath.c_str(), "rb");
    if (!fp) return false;

    char magic[8]{};
    if (std::fread(magic, 1, 8, fp) != 8 || std::memcmp(magic, kMagic, 8) != 0) {
        std::fclose(fp);
        return false;
    }

    uint32_t header[4]{};
    if (std::fread(header, sizeof(uint32_t), 4, fp) != 4) {
        std::fclose(fp);
        return false;
    }
    sampleRate = header[0];
    channels = header[1];
    frameCount = static_cast<size_t>(header[2]) | (static_cast<size_t>(header[3]) << 32);

    auto readVec = [&](std::vector<PeakPair>& vec) -> bool {
        uint32_t count = 0;
        if (std::fread(&count, sizeof(uint32_t), 1, fp) != 1) return false;
        vec.resize(count);
        if (count > 0 && std::fread(vec.data(), sizeof(PeakPair), count, fp) != count) return false;
        return true;
    };

    const bool ok = readVec(level64) && readVec(level256) && readVec(level1024) && readVec(level4096);
    std::fclose(fp);
    return ok;
}

std::vector<PeakPair> WaveformCache::queryPeaks(
    int64_t startSample,
    int64_t endSample,
    uint32_t numBins
) const {
    if (numBins == 0 || frameCount == 0 || endSample <= startSample) {
        return std::vector<PeakPair>(numBins, PeakPair{0.0f, 0.0f});
    }

    const int64_t clampedStart = std::max<int64_t>(0, startSample);
    const int64_t clampedEnd = std::min<int64_t>(static_cast<int64_t>(frameCount), endSample);
    if (clampedEnd <= clampedStart) {
        return std::vector<PeakPair>(numBins, PeakPair{0.0f, 0.0f});
    }

    const double framesPerPixel = static_cast<double>(clampedEnd - clampedStart) / static_cast<double>(numBins);

    const std::vector<PeakPair>* sourceLevel = &level64;
    size_t levelStep = 64;
    if (framesPerPixel >= 4096.0 && !level4096.empty()) {
        sourceLevel = &level4096;
        levelStep = 4096;
    } else if (framesPerPixel >= 1024.0 && !level1024.empty()) {
        sourceLevel = &level1024;
        levelStep = 1024;
    } else if (framesPerPixel >= 256.0 && !level256.empty()) {
        sourceLevel = &level256;
        levelStep = 256;
    }

    std::vector<PeakPair> result(numBins, PeakPair{0.0f, 0.0f});
    if (sourceLevel->empty()) return result;

    const double span = static_cast<double>(endSample - startSample);
    for (uint32_t i = 0; i < numBins; ++i) {
        const int64_t s0 = startSample + static_cast<int64_t>((static_cast<double>(i) / numBins) * span);
        const int64_t s1 = startSample + static_cast<int64_t>((static_cast<double>(i + 1) / numBins) * span);
        const int64_t c0 = std::max<int64_t>(0, s0);
        const int64_t c1 = std::min<int64_t>(static_cast<int64_t>(frameCount), s1);
        if (c1 <= c0) continue;

        const size_t idx0 = static_cast<size_t>(c0) / levelStep;
        const size_t idx1 = std::min(sourceLevel->size() - 1, static_cast<size_t>(c1 - 1) / levelStep);

        float minV = std::numeric_limits<float>::max();
        float maxV = std::numeric_limits<float>::lowest();
        for (size_t k = idx0; k <= idx1; ++k) {
            minV = std::min(minV, (*sourceLevel)[k].min);
            maxV = std::max(maxV, (*sourceLevel)[k].max);
        }
        result[i] = { minV, maxV };
    }

    return result;
}

} // namespace vb
