#include "vb/io/WavIO.h"
#include "vb/core/Utf8Path.h"

#include "dr_wav.h"
#include "miniaudio.h"

#include <algorithm>
#include <cerrno>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <limits>
#include <random>
#include <vector>

namespace vb {

namespace {

// Guard against crafted/corrupt WAV headers requesting multi-gigabyte allocations (~1 GiB float32 limit).
constexpr size_t kMaxDecodedSamples = 256ull * 1024ull * 1024ull;
constexpr uint64_t kMaxRiffDataBytes = 0xFFFFFF00ull;

struct DrWavGuard {
    drwav wav{};
    bool init = false;
    ~DrWavGuard() noexcept {
        if (init) drwav_uninit(&wav);
    }
};

struct MaResamplerGuard {
    ma_resampler resampler{};
    bool init = false;
    ~MaResamplerGuard() noexcept {
        if (init) ma_resampler_uninit(&resampler, nullptr);
    }
};

size_t onReadFile(void* pUserData, void* pBufferOut, size_t bytesToRead) {
    return std::fread(pBufferOut, 1, bytesToRead, static_cast<std::FILE*>(pUserData));
}

drwav_bool32 onSeekFile(void* pUserData, int offset, drwav_seek_origin origin) {
    int whence = SEEK_SET;
    if (origin == DRWAV_SEEK_CUR) whence = SEEK_CUR;
    else if (origin == DRWAV_SEEK_END) whence = SEEK_END;
    return seekFile64(static_cast<std::FILE*>(pUserData), static_cast<int64_t>(offset), whence)
        ? DRWAV_TRUE
        : DRWAV_FALSE;
}

drwav_bool32 onTellFile(void* pUserData, drwav_int64* pCursor) {
    const int64_t pos = tellFile64(static_cast<std::FILE*>(pUserData));
    if (pos < 0) return DRWAV_FALSE;
    *pCursor = static_cast<drwav_int64>(pos);
    return DRWAV_TRUE;
}

bool writeAll(std::FILE* fp, const void* ptr, size_t bytes) noexcept {
    if (!fp) return false;
    if (bytes == 0) return true;
    return std::fwrite(ptr, 1, bytes, fp) == bytes;
}

bool writeU16LE(std::FILE* fp, uint16_t v) noexcept {
    const uint8_t b[2] = { static_cast<uint8_t>(v & 0xFFu), static_cast<uint8_t>((v >> 8) & 0xFFu) };
    return writeAll(fp, b, 2);
}

bool writeU32LE(std::FILE* fp, uint32_t v) noexcept {
    const uint8_t b[4] = {
        static_cast<uint8_t>(v & 0xFFu),
        static_cast<uint8_t>((v >> 8) & 0xFFu),
        static_cast<uint8_t>((v >> 16) & 0xFFu),
        static_cast<uint8_t>((v >> 24) & 0xFFu)
    };
    return writeAll(fp, b, 4);
}

bool resampleStereoLoop(
    const std::vector<float>& inputStereo,
    size_t inFrames,
    uint32_t inRate,
    uint32_t outRate,
    std::vector<float>& outStereo,
    size_t& outFramesOut,
    std::string& errorOut
) {
    if (inFrames == 0) {
        outStereo.clear();
        outFramesOut = 0;
        return true;
    }

    ma_resampler_config rcfg = ma_resampler_config_init(
        ma_format_f32,
        2,
        inRate,
        outRate,
        ma_resample_algorithm_linear
    );
    rcfg.linear.lpfOrder = MA_MAX_FILTER_ORDER;

    MaResamplerGuard rg;
    if (ma_resampler_init(&rcfg, nullptr, &rg.resampler) != MA_SUCCESS) {
        errorOut = "Failed to initialize sample-rate converter.";
        return false;
    }
    rg.init = true;

    ma_uint64 expectedOut = 0;
    if (ma_resampler_get_expected_output_frame_count(&rg.resampler, inFrames, &expectedOut) != MA_SUCCESS) {
        expectedOut = static_cast<ma_uint64>(std::ceil(
            static_cast<double>(inFrames) * (static_cast<double>(outRate) / static_cast<double>(inRate))
        ));
    }
    const ma_uint64 latency = ma_resampler_get_output_latency(&rg.resampler);
    const uint64_t reserveFrames = expectedOut + latency + 256;
    if (reserveFrames > kMaxDecodedSamples / 2) {
        errorOut = "Resampled audio exceeds maximum supported in-memory buffer size.";
        return false;
    }

    outStereo.clear();
    outStereo.reserve(static_cast<size_t>(reserveFrames) * 2);

    constexpr size_t kOutChunk = 16384;
    std::vector<float> chunkBuf(kOutChunk * 2, 0.0f);

    size_t inOffset = 0;
    while (inOffset < inFrames) {
        ma_uint64 inCount = static_cast<ma_uint64>(inFrames - inOffset);
        ma_uint64 outCount = kOutChunk;
        const ma_result r = ma_resampler_process_pcm_frames(
            &rg.resampler,
            inputStereo.data() + inOffset * 2,
            &inCount,
            chunkBuf.data(),
            &outCount
        );
        if (r != MA_SUCCESS) {
            errorOut = "Sample-rate conversion failed.";
            return false;
        }
        if (outCount > 0) {
            outStereo.insert(outStereo.end(), chunkBuf.begin(), chunkBuf.begin() + static_cast<size_t>(outCount) * 2);
        }
        if (inCount == 0 && outCount == 0) {
            break;
        }
        inOffset += static_cast<size_t>(inCount);
    }

    // Flush internal LPF latency tail with zeros if needed so final samples aren't truncated.
    if (latency > 0) {
        const size_t flushIn = static_cast<size_t>(std::min<ma_uint64>(ma_resampler_get_input_latency(&rg.resampler) + 16, 4096));
        std::vector<float> zeros(flushIn * 2, 0.0f);
        size_t zOff = 0;
        while (zOff < flushIn && outStereo.size() / 2 < static_cast<size_t>(expectedOut)) {
            ma_uint64 inCount = static_cast<ma_uint64>(flushIn - zOff);
            ma_uint64 outCount = std::min<ma_uint64>(kOutChunk, expectedOut - (outStereo.size() / 2));
            if (outCount == 0) break;
            if (ma_resampler_process_pcm_frames(&rg.resampler, zeros.data() + zOff * 2, &inCount, chunkBuf.data(), &outCount) != MA_SUCCESS) {
                break;
            }
            if (outCount > 0) {
                outStereo.insert(outStereo.end(), chunkBuf.begin(), chunkBuf.begin() + static_cast<size_t>(outCount) * 2);
            }
            if (inCount == 0 && outCount == 0) break;
            zOff += static_cast<size_t>(inCount);
        }
    }

    outFramesOut = outStereo.size() / 2;
    return true;
}

} // namespace

WavLoadResult readWavFile(const std::string& path, uint32_t targetSampleRate) {
    WavLoadResult result;

    UniqueFile fp(openFileUtf8(path, "rb", true));
    if (!fp) {
        result.errorMessage = "Failed to open WAV file: " + path;
        return result;
    }

    DrWavGuard wg;
    if (!drwav_init(&wg.wav, onReadFile, onSeekFile, onTellFile, fp.get(), nullptr)) {
        result.errorMessage = "Failed to parse WAV file: " + path;
        return result;
    }
    wg.init = true;

    const uint32_t origChannels = wg.wav.channels;
    const uint32_t origRate = wg.wav.sampleRate;
    const drwav_uint64 origFrames = wg.wav.totalPCMFrameCount;

    if (origChannels == 0 || origChannels > 65535u || origRate < kMinSampleRate || origRate > kMaxSampleRate || origFrames == 0) {
        result.errorMessage = "WAV file contains invalid header parameters or zero audio frames: " + path;
        return result;
    }

    // Overflow & bounds check BEFORE allocating raw decode buffer (prevents heap overflow on crafted WAVs).
    if (origFrames > static_cast<drwav_uint64>(std::numeric_limits<size_t>::max() / origChannels) ||
        origFrames * static_cast<drwav_uint64>(origChannels) > static_cast<drwav_uint64>(kMaxDecodedSamples) ||
        origFrames > static_cast<drwav_uint64>(kMaxDecodedSamples / 2)) {
        result.errorMessage = "WAV file exceeds maximum supported in-memory size: " + path;
        return result;
    }

    // Stream-decode in 16384-frame chunks directly into normalized stereo (halves peak RAM vs full raw buffer).
    constexpr size_t kChunkFrames = 16384;
    std::vector<float> chunkRaw(kChunkFrames * origChannels);
    std::vector<float> stereo;
    stereo.reserve(static_cast<size_t>(origFrames) * 2);

    size_t totalFramesRead = 0;
    while (totalFramesRead < static_cast<size_t>(origFrames)) {
        const size_t toRead = std::min(kChunkFrames, static_cast<size_t>(origFrames) - totalFramesRead);
        const drwav_uint64 got = drwav_read_pcm_frames_f32(&wg.wav, toRead, chunkRaw.data());
        if (got == 0) break;

        const size_t gotN = static_cast<size_t>(got);
        const size_t prevSize = stereo.size();
        stereo.resize(prevSize + gotN * 2);
        float* dst = stereo.data() + prevSize;

        if (origChannels == 1) {
            for (size_t i = 0; i < gotN; ++i) {
                const float s = sanitizeSample(chunkRaw[i]);
                dst[i * 2 + 0] = s;
                dst[i * 2 + 1] = s;
            }
        } else if (origChannels == 2) {
            for (size_t i = 0; i < gotN; ++i) {
                dst[i * 2 + 0] = sanitizeSample(chunkRaw[i * 2 + 0]);
                dst[i * 2 + 1] = sanitizeSample(chunkRaw[i * 2 + 1]);
            }
        } else {
            // Surround/multichannel folddown preserving center (ch 2) and LFE (ch 3).
            for (size_t i = 0; i < gotN; ++i) {
                const float* row = chunkRaw.data() + i * origChannels;
                float l = sanitizeSample(row[0]);
                float r = sanitizeSample(row[1]);
                if (origChannels >= 3) {
                    const float c = sanitizeSample(row[2]) * 0.70710678f;
                    l += c;
                    r += c;
                }
                if (origChannels >= 4) {
                    const float lfe = sanitizeSample(row[3]) * 0.5f;
                    l += lfe;
                    r += lfe;
                }
                for (uint32_t ch = 4; ch < origChannels; ++ch) {
                    const float s = sanitizeSample(row[ch]) * 0.70710678f;
                    if ((ch & 1u) == 0u) l += s; else r += s;
                }
                dst[i * 2 + 0] = sanitizeSample(l);
                dst[i * 2 + 1] = sanitizeSample(r);
            }
        }
        totalFramesRead += gotN;
    }

    if (totalFramesRead == 0) {
        result.errorMessage = "Failed to decode audio frames from WAV file: " + path;
        return result;
    }

    result.originalSampleRate = origRate;
    result.originalChannels = origChannels;

    if (targetSampleRate > 0 && targetSampleRate != origRate) {
        if (targetSampleRate < kMinSampleRate || targetSampleRate > kMaxSampleRate) {
            result.errorMessage = "Invalid target sample rate for resampling.";
            return result;
        }
        std::vector<float> resampled;
        size_t outFrames = 0;
        if (!resampleStereoLoop(stereo, totalFramesRead, origRate, targetSampleRate, resampled, outFrames, result.errorMessage)) {
            return result;
        }
        result.buffer.sampleRate = targetSampleRate;
        result.buffer.channels = 2;
        result.buffer.frameCount = outFrames;
        result.buffer.samples = std::move(resampled);
    } else {
        result.buffer.sampleRate = origRate;
        result.buffer.channels = 2;
        result.buffer.frameCount = totalFramesRead;
        result.buffer.samples = std::move(stereo);
    }

    result.ok = true;
    return result;
}

WavWriteResult writeWavFile(
    const std::string& path,
    const AudioBuffer& buffer,
    BitDepth bitDepth,
    bool applyTpdfDither
) {
    WavWriteResult res;
    if (path.empty()) {
        res.errorMessage = "Output WAV path is empty.";
        return res;
    }
    if (buffer.channels == 0 || buffer.channels > 65535u ||
        buffer.sampleRate < kMinSampleRate || buffer.sampleRate > kMaxSampleRate) {
        res.errorMessage = "Invalid audio buffer sampleRate or channel count.";
        return res;
    }
    if (buffer.frameCount > buffer.samples.size() / static_cast<size_t>(buffer.channels)) {
        res.errorMessage = "AudioBuffer.samples is smaller than frameCount * channels.";
        return res;
    }

    uint16_t bits = 24;
    uint16_t formatTag = 1;
    switch (bitDepth) {
        case BitDepth::Int16:
            bits = 16;
            formatTag = 1;
            break;
        case BitDepth::Int24:
            bits = 24;
            formatTag = 1;
            break;
        case BitDepth::Float32:
            bits = 32;
            formatTag = 3;
            break;
        default:
            res.errorMessage = "Unsupported WAV bit depth.";
            return res;
    }

    const uint16_t channels = static_cast<uint16_t>(buffer.channels);
    const uint64_t blockAlign64 = static_cast<uint64_t>(channels) * (bits / 8u);
    if (blockAlign64 == 0 || blockAlign64 > 65535ull) {
        res.errorMessage = "WAV blockAlign exceeds 16-bit header limit.";
        return res;
    }
    const uint16_t blockAlign = static_cast<uint16_t>(blockAlign64);
    const uint64_t byteRate64 = static_cast<uint64_t>(buffer.sampleRate) * blockAlign64;
    if (byteRate64 > std::numeric_limits<uint32_t>::max()) {
        res.errorMessage = "WAV byteRate exceeds 32-bit header limit.";
        return res;
    }
    const uint32_t byteRate = static_cast<uint32_t>(byteRate64);

    if (buffer.frameCount > kMaxRiffDataBytes / blockAlign64) {
        res.errorMessage = "WAV data exceeds 4 GB standard RIFF limit.";
        return res;
    }
    const uint32_t dataBytes = static_cast<uint32_t>(static_cast<uint64_t>(buffer.frameCount) * blockAlign64);

    // Open ONLY after all validations pass so an existing file is never truncated on rejected calls!
    UniqueFile fp(openFileUtf8(path, "wb", false));
    if (!fp) {
        res.errorMessage = "Cannot open output WAV path for writing: " + path;
        return res;
    }

    const bool hdrOk =
        writeAll(fp.get(), "RIFF", 4) &&
        writeU32LE(fp.get(), 36u + dataBytes) &&
        writeAll(fp.get(), "WAVE", 4) &&
        writeAll(fp.get(), "fmt ", 4) &&
        writeU32LE(fp.get(), 16u) &&
        writeU16LE(fp.get(), formatTag) &&
        writeU16LE(fp.get(), channels) &&
        writeU32LE(fp.get(), buffer.sampleRate) &&
        writeU32LE(fp.get(), byteRate) &&
        writeU16LE(fp.get(), blockAlign) &&
        writeU16LE(fp.get(), bits) &&
        writeAll(fp.get(), "data", 4) &&
        writeU32LE(fp.get(), dataBytes);
    if (!hdrOk) {
        res.errorMessage = "Failed writing WAV header: " + std::string(std::strerror(errno));
        return res;
    }

    // Write in fixed 8192-frame chunks to avoid doubling RAM on multi-hour 96 kHz exports.
    constexpr size_t kChunkFrames = 8192;
    std::mt19937 rng(0x56424449u);
    std::uniform_real_distribution<float> dist(-0.5f, 0.5f);
    std::vector<float> f32Chunk;
    std::vector<uint8_t> pcmChunk;

    for (size_t fOff = 0; fOff < buffer.frameCount; fOff += kChunkFrames) {
        const size_t nFrames = std::min(kChunkFrames, buffer.frameCount - fOff);
        const size_t nSamples = nFrames * buffer.channels;
        const float* src = buffer.samples.data() + fOff * buffer.channels;

        bool chunkOk = false;
        if (bitDepth == BitDepth::Float32) {
            f32Chunk.resize(nSamples);
            for (size_t i = 0; i < nSamples; ++i) {
                f32Chunk[i] = sanitizeSample(src[i]);
            }
            chunkOk = writeAll(fp.get(), f32Chunk.data(), nSamples * sizeof(float));
        } else if (bitDepth == BitDepth::Int16) {
            pcmChunk.resize(nSamples * 2);
            constexpr float kScale16 = 32767.0f;
            for (size_t i = 0; i < nSamples; ++i) {
                float s = std::clamp(sanitizeSample(src[i]), -1.0f, 1.0f) * kScale16;
                if (applyTpdfDither) {
                    s += (dist(rng) + dist(rng)); // TPDF amplitude 2 LSB peak-to-peak
                }
                const int16_t v = static_cast<int16_t>(std::clamp(std::lround(s), -32768L, 32767L));
                pcmChunk[i * 2 + 0] = static_cast<uint8_t>(v & 0xFF);
                pcmChunk[i * 2 + 1] = static_cast<uint8_t>((v >> 8) & 0xFF);
            }
            chunkOk = writeAll(fp.get(), pcmChunk.data(), pcmChunk.size());
        } else {
            pcmChunk.resize(nSamples * 3);
            constexpr double kScale24 = 8388607.0;
            for (size_t i = 0; i < nSamples; ++i) {
                const double clamped = std::clamp(static_cast<double>(sanitizeSample(src[i])), -1.0, 1.0);
                int32_t v = static_cast<int32_t>(std::llround(clamped * kScale24));
                v = std::clamp(v, -8388608, 8388607);
                pcmChunk[i * 3 + 0] = static_cast<uint8_t>(v & 0xFF);
                pcmChunk[i * 3 + 1] = static_cast<uint8_t>((v >> 8) & 0xFF);
                pcmChunk[i * 3 + 2] = static_cast<uint8_t>((v >> 16) & 0xFF);
            }
            chunkOk = writeAll(fp.get(), pcmChunk.data(), pcmChunk.size());
        }

        if (!chunkOk) {
            res.errorMessage = "Disk write error while writing WAV audio data: " + std::string(std::strerror(errno));
            return res;
        }
    }

    if (std::fflush(fp.get()) != 0) {
        res.errorMessage = "Failed flushing WAV output file: " + std::string(std::strerror(errno));
        return res;
    }
    std::FILE* rawFp = fp.release();
    if (std::fclose(rawFp) != 0) {
        res.errorMessage = "Failed closing WAV output file: " + std::string(std::strerror(errno));
        return res;
    }

    res.ok = true;
    return res;
}

} // namespace vb
