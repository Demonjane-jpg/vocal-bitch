#include "vb/io/WaveformCache.h"
#include "vb/core/Types.h"
#include "vb/core/Utf8Path.h"

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <limits>
#include <type_traits>

namespace vb {

static_assert(sizeof(PeakPair) == 8 && std::is_trivially_copyable_v<PeakPair>,
              "PeakPair must be a tightly packed 8-byte trivially copyable struct.");

namespace {

constexpr char kMagic[8] = { 'V', 'B', 'P', 'K', 'S', '0', '0', '1' };
constexpr uint32_t kMaxQueryBins = 131072u;
constexpr uint32_t kMaxCacheLevelBins = 16u * 1024u * 1024u; // 128 MB cap per level

std::vector<PeakPair> downsampleFromBuffer(const AudioBuffer& buffer, size_t binSize) {
    if (!buffer.isValid() || binSize == 0) return {};
    const size_t nFrames = buffer.validFrameCount();
    const size_t numBins = (nFrames + binSize - 1) / binSize;
    std::vector<PeakPair> out(numBins, PeakPair{0.0f, 0.0f});

    for (size_t b = 0; b < numBins; ++b) {
        const size_t start = b * binSize;
        const size_t end = std::min(start + binSize, nFrames);
        float minV = std::numeric_limits<float>::max();
        float maxV = std::numeric_limits<float>::lowest();

        for (size_t f = start; f < end; ++f) {
            float mono = 0.0f;
            for (uint32_t c = 0; c < buffer.channels; ++c) {
                mono += sanitizeSample(buffer.samples[f * buffer.channels + c]);
            }
            mono /= static_cast<float>(buffer.channels);
            if (mono < minV) minV = mono;
            if (mono > maxV) maxV = mono;
        }
        out[b] = (minV <= maxV) ? PeakPair{ minV, maxV } : PeakPair{ 0.0f, 0.0f };
    }
    return out;
}

std::vector<PeakPair> downsampleFromPeaks(const std::vector<PeakPair>& src, size_t factor) {
    if (src.empty() || factor == 0) return {};
    const size_t numBins = (src.size() + factor - 1) / factor;
    std::vector<PeakPair> out(numBins, PeakPair{0.0f, 0.0f});
    for (size_t b = 0; b < numBins; ++b) {
        const size_t start = b * factor;
        const size_t end = std::min(start + factor, src.size());
        float minV = std::numeric_limits<float>::max();
        float maxV = std::numeric_limits<float>::lowest();
        for (size_t i = start; i < end; ++i) {
            const float lo = sanitizeSample(src[i].min);
            const float hi = sanitizeSample(src[i].max);
            minV = std::min(minV, lo);
            maxV = std::max(maxV, hi);
        }
        out[b] = (minV <= maxV) ? PeakPair{ minV, maxV } : PeakPair{ 0.0f, 0.0f };
    }
    return out;
}

} // namespace

WaveformCache WaveformCache::buildFromBuffer(const AudioBuffer& buffer) {
    WaveformCache cache;
    cache.sampleRate = buffer.sampleRate;
    cache.channels = buffer.channels;
    cache.frameCount = buffer.validFrameCount();

    cache.level64 = downsampleFromBuffer(buffer, 64);
    cache.level256 = downsampleFromPeaks(cache.level64, 4);
    cache.level1024 = downsampleFromPeaks(cache.level256, 4);
    cache.level4096 = downsampleFromPeaks(cache.level1024, 4);
    return cache;
}

bool WaveformCache::saveToFile(const std::string& cachePath) const {
    if (cachePath.empty()) return false;
    UniqueFile fp(openFileUtf8(cachePath, "wb", false));
    if (!fp) return false;

    if (std::fwrite(kMagic, 1, 8, fp.get()) != 8) return false;
    const uint64_t fc64 = static_cast<uint64_t>(frameCount);
    const uint32_t header[4] = {
        sampleRate,
        channels,
        static_cast<uint32_t>(fc64 & 0xFFFFFFFFull),
        static_cast<uint32_t>((fc64 >> 32) & 0xFFFFFFFFull)
    };
    if (std::fwrite(header, sizeof(uint32_t), 4, fp.get()) != 4) return false;

    auto writeVec = [&](const std::vector<PeakPair>& vec) -> bool {
        if (vec.size() > std::numeric_limits<uint32_t>::max()) return false;
        const uint32_t count = static_cast<uint32_t>(vec.size());
        if (std::fwrite(&count, sizeof(uint32_t), 1, fp.get()) != 1) return false;
        if (count > 0 && std::fwrite(vec.data(), sizeof(PeakPair), count, fp.get()) != count) return false;
        return true;
    };

    if (!writeVec(level64) || !writeVec(level256) || !writeVec(level1024) || !writeVec(level4096)) {
        return false;
    }
    if (std::fflush(fp.get()) != 0) return false;
    std::FILE* raw = fp.release();
    return std::fclose(raw) == 0;
}

bool WaveformCache::loadFromFile(const std::string& cachePath) {
    if (cachePath.empty()) return false;
    UniqueFile fp(openFileUtf8(cachePath, "rb", true));
    if (!fp) return false;

    if (!seekFile64(fp.get(), 0, SEEK_END)) return false;
    const int64_t fileSize = tellFile64(fp.get());
    if (fileSize < 24 || !seekFile64(fp.get(), 0, SEEK_SET)) return false;

    char magic[8]{};
    if (std::fread(magic, 1, 8, fp.get()) != 8 || std::memcmp(magic, kMagic, 8) != 0) {
        return false;
    }

    uint32_t header[4]{};
    if (std::fread(header, sizeof(uint32_t), 4, fp.get()) != 4) {
        return false;
    }

    WaveformCache tmp;
    tmp.sampleRate = header[0];
    tmp.channels = header[1];
    const uint64_t fc64 = static_cast<uint64_t>(header[2]) | (static_cast<uint64_t>(header[3]) << 32);
    if (fc64 > std::numeric_limits<size_t>::max()) return false;
    tmp.frameCount = static_cast<size_t>(fc64);

    auto readVec = [&](std::vector<PeakPair>& vec) -> bool {
        uint32_t count = 0;
        if (std::fread(&count, sizeof(uint32_t), 1, fp.get()) != 1) return false;
        if (count > kMaxCacheLevelBins) return false;
        const int64_t curPos = tellFile64(fp.get());
        if (curPos < 0) return false;
        const uint64_t needBytes = static_cast<uint64_t>(count) * sizeof(PeakPair);
        if (needBytes > static_cast<uint64_t>(fileSize - curPos)) return false;
        vec.resize(count);
        if (count > 0 && std::fread(vec.data(), sizeof(PeakPair), count, fp.get()) != count) return false;
        for (auto& pp : vec) {
            pp.min = sanitizeSample(pp.min);
            pp.max = sanitizeSample(pp.max);
        }
        return true;
    };

    if (!readVec(tmp.level64) || !readVec(tmp.level256) || !readVec(tmp.level1024) || !readVec(tmp.level4096)) {
        return false;
    }
    *this = std::move(tmp);
    return true;
}

std::vector<PeakPair> WaveformCache::queryPeaks(
    int64_t startSample,
    int64_t endSample,
    uint32_t numBins
) const {
    const uint32_t safeBins = std::min(numBins, kMaxQueryBins);
    if (safeBins == 0 || frameCount == 0 || endSample <= startSample) {
        return std::vector<PeakPair>(safeBins, PeakPair{0.0f, 0.0f});
    }

    const int64_t maxFrame = static_cast<int64_t>(frameCount);
    const int64_t clampedStart = std::max<int64_t>(0, startSample);
    const int64_t clampedEnd = std::min<int64_t>(maxFrame, endSample);
    if (clampedEnd <= clampedStart) {
        return std::vector<PeakPair>(safeBins, PeakPair{0.0f, 0.0f});
    }

    const double framesPerPixel = static_cast<double>(clampedEnd - clampedStart) / static_cast<double>(safeBins);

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

    std::vector<PeakPair> result(safeBins, PeakPair{0.0f, 0.0f});
    if (sourceLevel->empty()) return result;

    // Use double arithmetic to avoid signed int64_t overflow on extreme startSample/endSample values.
    const double startD = static_cast<double>(startSample);
    const double spanD = static_cast<double>(endSample) - startD;
    const double maxFrameD = static_cast<double>(frameCount);
    const double invBins = 1.0 / static_cast<double>(safeBins);

    for (uint32_t i = 0; i < safeBins; ++i) {
        const double s0D = startD + (static_cast<double>(i) * invBins) * spanD;
        const double s1D = startD + (static_cast<double>(i + 1) * invBins) * spanD;
        const double c0D = std::clamp(s0D, 0.0, maxFrameD);
        const double c1D = std::clamp(s1D, 0.0, maxFrameD);
        if (c1D <= c0D) continue;

        const size_t c0 = static_cast<size_t>(c0D);
        const size_t c1 = std::min(frameCount, std::max(c0 + 1, static_cast<size_t>(c1D)));
        const size_t idx0 = c0 / levelStep;
        if (idx0 >= sourceLevel->size()) continue;
        const size_t idx1 = std::min(sourceLevel->size() - 1, (c1 - 1) / levelStep);
        if (idx0 > idx1) continue;

        float minV = std::numeric_limits<float>::max();
        float maxV = std::numeric_limits<float>::lowest();
        for (size_t k = idx0; k <= idx1; ++k) {
            minV = std::min(minV, (*sourceLevel)[k].min);
            maxV = std::max(maxV, (*sourceLevel)[k].max);
        }
        if (minV <= maxV) {
            result[i] = { sanitizeSample(minV), sanitizeSample(maxV) };
        }
    }

    return result;
}

} // namespace vb
