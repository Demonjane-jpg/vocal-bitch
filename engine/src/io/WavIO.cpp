#include "vb/io/WavIO.h"

#include "dr_wav.h"
#include "miniaudio.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <random>
#include <vector>
#ifdef _WIN32
#include <share.h>
#endif

namespace vb {

namespace {

size_t onReadFile(void* pUserData, void* pBufferOut, size_t bytesToRead) {
    return std::fread(pBufferOut, 1, bytesToRead, static_cast<std::FILE*>(pUserData));
}

drwav_bool32 onSeekFile(void* pUserData, int offset, drwav_seek_origin origin) {
    int whence = SEEK_SET;
    if (origin == DRWAV_SEEK_CUR) whence = SEEK_CUR;
    else if (origin == DRWAV_SEEK_END) whence = SEEK_END;
    return std::fseek(static_cast<std::FILE*>(pUserData), offset, whence) == 0 ? DRWAV_TRUE : DRWAV_FALSE;
}

drwav_bool32 onTellFile(void* pUserData, drwav_int64* pCursor) {
#ifdef _WIN32
    const drwav_int64 pos = _ftelli64(static_cast<std::FILE*>(pUserData));
#else
    const drwav_int64 pos = std::ftell(static_cast<std::FILE*>(pUserData));
#endif
    if (pos < 0) return DRWAV_FALSE;
    *pCursor = pos;
    return DRWAV_TRUE;
}

void writeU16LE(std::FILE* fp, uint16_t v) {
    uint8_t b[2] = { static_cast<uint8_t>(v & 0xFFu), static_cast<uint8_t>((v >> 8) & 0xFFu) };
    std::fwrite(b, 1, 2, fp);
}

void writeU32LE(std::FILE* fp, uint32_t v) {
    uint8_t b[4] = {
        static_cast<uint8_t>(v & 0xFFu),
        static_cast<uint8_t>((v >> 8) & 0xFFu),
        static_cast<uint8_t>((v >> 16) & 0xFFu),
        static_cast<uint8_t>((v >> 24) & 0xFFu)
    };
    std::fwrite(b, 1, 4, fp);
}

} // namespace

WavLoadResult readWavFile(const std::string& path, uint32_t targetSampleRate) {
    WavLoadResult result;

#ifdef _WIN32
    std::FILE* fp = _fsopen(path.c_str(), "rb", _SH_DENYNO);
#else
    std::FILE* fp = std::fopen(path.c_str(), "rb");
#endif
    if (!fp) {
        result.errorMessage = "Failed to open WAV file: " + path;
        return result;
    }

    drwav wav{};
    if (!drwav_init(&wav, onReadFile, onSeekFile, onTellFile, fp, nullptr)) {
        std::fclose(fp);
        result.errorMessage = "Failed to parse WAV file: " + path;
        return result;
    }

    const uint32_t origChannels = wav.channels;
    const uint32_t origRate = wav.sampleRate;
    const drwav_uint64 origFrames = wav.totalPCMFrameCount;

    if (origChannels == 0 || origRate == 0 || origFrames == 0) {
        drwav_uninit(&wav);
        std::fclose(fp);
        result.errorMessage = "WAV file contains no valid audio frames: " + path;
        return result;
    }

    std::vector<float> raw(static_cast<size_t>(origFrames) * origChannels);
    const drwav_uint64 framesRead = drwav_read_pcm_frames_f32(&wav, origFrames, raw.data());
    drwav_uninit(&wav);
    std::fclose(fp);

    if (framesRead == 0) {
        result.errorMessage = "Failed to decode audio frames from WAV file: " + path;
        return result;
    }

    // Normalize channel layout to stereo (2ch) for uniform timeline DSP
    std::vector<float> stereo(static_cast<size_t>(framesRead) * 2, 0.0f);
    if (origChannels == 1) {
        for (size_t i = 0; i < static_cast<size_t>(framesRead); ++i) {
            const float s = sanitizeSample(raw[i]);
            stereo[i * 2 + 0] = s;
            stereo[i * 2 + 1] = s;
        }
    } else {
        for (size_t i = 0; i < static_cast<size_t>(framesRead); ++i) {
            stereo[i * 2 + 0] = sanitizeSample(raw[i * origChannels + 0]);
            stereo[i * 2 + 1] = sanitizeSample(raw[i * origChannels + 1]);
        }
    }

    result.originalSampleRate = origRate;
    result.originalChannels = origChannels;

    if (targetSampleRate > 0 && targetSampleRate != origRate) {
        ma_resampler_config rcfg = ma_resampler_config_init(
            ma_format_f32,
            2,
            origRate,
            targetSampleRate,
            ma_resample_algorithm_linear
        );
        rcfg.linear.lpfOrder = 4;

        ma_resampler resampler{};
        if (ma_resampler_init(&rcfg, nullptr, &resampler) != MA_SUCCESS) {
            result.errorMessage = "Failed to initialize sample-rate converter.";
            return result;
        }

        ma_uint64 expectedOut = 0;
        ma_resampler_get_expected_output_frame_count(&resampler, framesRead, &expectedOut);
        std::vector<float> resampled(static_cast<size_t>(expectedOut + 64) * 2, 0.0f);

        ma_uint64 inCount = framesRead;
        ma_uint64 outCount = expectedOut + 64;
        const ma_result res = ma_resampler_process_pcm_frames(
            &resampler,
            stereo.data(),
            &inCount,
            resampled.data(),
            &outCount
        );
        ma_resampler_uninit(&resampler, nullptr);

        if (res != MA_SUCCESS) {
            result.errorMessage = "Sample-rate conversion failed.";
            return result;
        }

        resampled.resize(static_cast<size_t>(outCount) * 2);
        result.buffer.sampleRate = targetSampleRate;
        result.buffer.channels = 2;
        result.buffer.frameCount = static_cast<size_t>(outCount);
        result.buffer.samples = std::move(resampled);
    } else {
        result.buffer.sampleRate = origRate;
        result.buffer.channels = 2;
        result.buffer.frameCount = static_cast<size_t>(framesRead);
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
    if (buffer.channels == 0 || buffer.sampleRate == 0) {
        res.errorMessage = "Invalid audio buffer parameters.";
        return res;
    }

    std::FILE* fp = std::fopen(path.c_str(), "wb");
    if (!fp) {
        res.errorMessage = "Cannot open output WAV path for writing: " + path;
        return res;
    }

    const uint16_t bits = static_cast<uint16_t>(bitDepth);
    const uint16_t formatTag = (bitDepth == BitDepth::Float32) ? 3u : 1u; // IEEE float vs PCM
    const uint16_t channels = static_cast<uint16_t>(buffer.channels);
    const uint16_t blockAlign = static_cast<uint16_t>(channels * (bits / 8u));
    const uint32_t byteRate = buffer.sampleRate * blockAlign;
    const uint64_t dataBytes64 = static_cast<uint64_t>(buffer.frameCount) * blockAlign;
    if (dataBytes64 > 0xFFFFFF00ull) {
        std::fclose(fp);
        res.errorMessage = "WAV data exceeds 4 GB standard RIFF limit.";
        return res;
    }
    const uint32_t dataBytes = static_cast<uint32_t>(dataBytes64);

    // RIFF header
    std::fwrite("RIFF", 1, 4, fp);
    writeU32LE(fp, 36u + dataBytes);
    std::fwrite("WAVE", 1, 4, fp);

    // fmt chunk
    std::fwrite("fmt ", 1, 4, fp);
    writeU32LE(fp, 16u);
    writeU16LE(fp, formatTag);
    writeU16LE(fp, channels);
    writeU32LE(fp, buffer.sampleRate);
    writeU32LE(fp, byteRate);
    writeU16LE(fp, blockAlign);
    writeU16LE(fp, bits);

    // data chunk
    std::fwrite("data", 1, 4, fp);
    writeU32LE(fp, dataBytes);

    const size_t totalSamples = buffer.frameCount * buffer.channels;
    if (bitDepth == BitDepth::Float32) {
        std::vector<float> clean(totalSamples);
        for (size_t i = 0; i < totalSamples; ++i) {
            clean[i] = sanitizeSample(buffer.samples[i]);
        }
        if (!clean.empty()) {
            std::fwrite(clean.data(), sizeof(float), clean.size(), fp);
        }
    } else if (bitDepth == BitDepth::Int16) {
        std::mt19937 rng(0x56424449u);
        std::uniform_real_distribution<float> dist(-0.5f, 0.5f);
        std::vector<int16_t> out(totalSamples);
        constexpr float kScale16 = 32767.0f;
        for (size_t i = 0; i < totalSamples; ++i) {
            float s = std::clamp(sanitizeSample(buffer.samples[i]), -1.0f, 1.0f) * kScale16;
            if (applyTpdfDither) {
                s += (dist(rng) + dist(rng)); // TPDF amplitude 2 LSB peak-to-peak
            }
            const long v = std::lround(s);
            out[i] = static_cast<int16_t>(std::clamp(v, -32768L, 32767L));
        }
        if (!out.empty()) {
            std::fwrite(out.data(), sizeof(int16_t), out.size(), fp);
        }
    } else {
        // 24-bit signed little-endian PCM
        std::vector<uint8_t> out(totalSamples * 3);
        constexpr double kScale24 = 8388607.0;
        for (size_t i = 0; i < totalSamples; ++i) {
            const double clamped = std::clamp(static_cast<double>(sanitizeSample(buffer.samples[i])), -1.0, 1.0);
            int32_t v = static_cast<int32_t>(std::llround(clamped * kScale24));
            v = std::clamp(v, -8388608, 8388607);
            out[i * 3 + 0] = static_cast<uint8_t>(v & 0xFF);
            out[i * 3 + 1] = static_cast<uint8_t>((v >> 8) & 0xFF);
            out[i * 3 + 2] = static_cast<uint8_t>((v >> 16) & 0xFF);
        }
        if (!out.empty()) {
            std::fwrite(out.data(), 1, out.size(), fp);
        }
    }

    std::fflush(fp);
    std::fclose(fp);
    res.ok = true;
    return res;
}

} // namespace vb
