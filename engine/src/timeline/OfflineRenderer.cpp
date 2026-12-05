#include "vb/timeline/OfflineRenderer.h"

#include "vb/core/Types.h"
#include "vb/dsp/MasteringChain.h"
#include "vb/io/WavIO.h"
#include "miniaudio.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <vector>

namespace vb {

namespace {

constexpr int64_t kMaxOfflineFrames = 128'000'000; // ~44 min @ 48 kHz stereo (~1 GiB float32)

struct ResamplerGuard {
    ma_resampler* ptr = nullptr;
    ~ResamplerGuard() {
        if (ptr) ma_resampler_uninit(ptr, nullptr);
    }
};

bool resampleStereoBuffer(
    AudioBuffer& buf,
    uint32_t targetSampleRate,
    std::atomic<bool>* cancelFlag,
    std::string& errorOut
) {
    if (targetSampleRate == 0 || targetSampleRate == buf.sampleRate) return true;
    if (targetSampleRate < kMinSampleRate || targetSampleRate > kMaxSampleRate) {
        errorOut = "Requested export sample rate is out of supported range.";
        return false;
    }

    ma_resampler_config rcfg = ma_resampler_config_init(
        ma_format_f32,
        2,
        buf.sampleRate,
        targetSampleRate,
        ma_resample_algorithm_linear
    );
    rcfg.linear.lpfOrder = 4;

    ma_resampler resampler{};
    if (ma_resampler_init(&rcfg, nullptr, &resampler) != MA_SUCCESS) {
        errorOut = "Failed to initialize export resampler.";
        return false;
    }
    ResamplerGuard guard{ &resampler };

    ma_uint64 expectedOut = 0;
    if (ma_resampler_get_expected_output_frame_count(&resampler, buf.frameCount, &expectedOut) != MA_SUCCESS) {
        errorOut = "Failed to calculate resampled export length.";
        return false;
    }
    if (expectedOut > static_cast<ma_uint64>(kMaxOfflineFrames)) {
        errorOut = "Resampled export exceeds maximum supported length.";
        return false;
    }

    std::vector<float> resampled;
    resampled.reserve(static_cast<size_t>(expectedOut + 128) * 2);

    constexpr ma_uint64 kOutChunk = 8192;
    std::vector<float> outTmp(static_cast<size_t>(kOutChunk) * 2, 0.0f);

    size_t inOffset = 0;
    while (inOffset < buf.frameCount) {
        if (cancelFlag && cancelFlag->load(std::memory_order_acquire)) {
            errorOut = "Render cancelled by user.";
            return false;
        }
        ma_uint64 inFrames = static_cast<ma_uint64>(buf.frameCount - inOffset);
        ma_uint64 outFrames = kOutChunk;
        const ma_result mr = ma_resampler_process_pcm_frames(
            &resampler,
            buf.samples.data() + inOffset * 2,
            &inFrames,
            outTmp.data(),
            &outFrames
        );
        if (mr != MA_SUCCESS) {
            errorOut = "Export resampling failed.";
            return false;
        }
        if (outFrames > 0) {
            resampled.insert(resampled.end(), outTmp.begin(), outTmp.begin() + static_cast<ptrdiff_t>(outFrames * 2));
        }
        if (inFrames == 0 && outFrames == 0) break;
        inOffset += static_cast<size_t>(inFrames);
    }

    // Flush resampler latency tail cleanly
    const ma_uint64 outLatency = ma_resampler_get_output_latency(&resampler);
    const ma_uint64 inLatency = ma_resampler_get_input_latency(&resampler);
    const size_t padFrames = static_cast<size_t>(std::min<ma_uint64>(inLatency + 16, 4096));
    if (outLatency > 0 && padFrames > 0) {
        std::vector<float> zeros(padFrames * 2, 0.0f);
        ma_uint64 inFrames = padFrames;
        ma_uint64 outFrames = std::min<ma_uint64>(outLatency, kOutChunk);
        if (ma_resampler_process_pcm_frames(&resampler, zeros.data(), &inFrames, outTmp.data(), &outFrames) == MA_SUCCESS &&
            outFrames > 0) {
            resampled.insert(resampled.end(), outTmp.begin(), outTmp.begin() + static_cast<ptrdiff_t>(outFrames * 2));
        }
    }

    const size_t totalOutFrames = resampled.size() / 2;
    const size_t latencyDrop = static_cast<size_t>(std::min<ma_uint64>(outLatency, totalOutFrames));
    const size_t targetFrames = static_cast<size_t>(std::min<ma_uint64>(
        expectedOut > 0 ? expectedOut : totalOutFrames - latencyDrop,
        totalOutFrames - latencyDrop
    ));

    if (latencyDrop > 0 && targetFrames > 0) {
        std::copy(
            resampled.begin() + static_cast<ptrdiff_t>(latencyDrop * 2),
            resampled.begin() + static_cast<ptrdiff_t>((latencyDrop + targetFrames) * 2),
            resampled.begin()
        );
    }
    resampled.resize(targetFrames * 2);

    buf.sampleRate = targetSampleRate;
    buf.frameCount = targetFrames;
    buf.samples = std::move(resampled);
    return true;
}

void applyLatencyCompensatedCeilingLimiter(
    std::vector<float>& stereoSamples,
    size_t frameCount,
    uint32_t sampleRate,
    float ceilingDb
) {
    if (frameCount == 0) return;

    MasteringChain ceilingLimiter;
    ceilingLimiter.prepare(sampleRate);
    MasteringParams mp{};
    mp.bypassAll = false;
    mp.eq.enabled = false;
    mp.multiband.enabled = false;
    mp.imager.enabled = false;
    mp.limiter.enabled = true;
    mp.limiter.ceilingDb = clampFinite(ceilingDb, -24.0f, 0.0f, -1.0f);
    mp.limiter.driveDb = 0.0f;
    mp.limiter.releaseMs = 60.0f;
    ceilingLimiter.setParams(mp);

    const size_t lat = ceilingLimiter.latencySamples();
    constexpr size_t kLimChunk = 2048;
    float gr = 0.0f, mTp = -90.0f, mL = -70.0f, sL = -70.0f;

    if (lat == 0) {
        for (size_t off = 0; off < frameCount; off += kLimChunk) {
            const size_t n = std::min(kLimChunk, frameCount - off);
            ceilingLimiter.processBlock(stereoSamples.data() + off * 2, n, gr, mTp, mL, sL);
        }
        return;
    }

    // Pad silent tail equal to lookahead latency so output aligns sample-for-sample with input
    stereoSamples.resize((frameCount + lat) * 2, 0.0f);
    const size_t total = frameCount + lat;
    for (size_t off = 0; off < total; off += kLimChunk) {
        const size_t n = std::min(kLimChunk, total - off);
        ceilingLimiter.processBlock(stereoSamples.data() + off * 2, n, gr, mTp, mL, sL);
    }
    std::copy(
        stereoSamples.begin() + static_cast<ptrdiff_t>(lat * 2),
        stereoSamples.begin() + static_cast<ptrdiff_t>((lat + frameCount) * 2),
        stereoSamples.begin()
    );
    stereoSamples.resize(frameCount * 2);
}

} // namespace

bool OfflineRenderer::renderToBuffer(
    const EngineSnapshot& snapshot,
    int64_t startSample,
    int64_t endSample,
    AudioBuffer& bufferOut,
    std::string& errorOut,
    std::function<void(float progress)> progressCb,
    std::atomic<bool>* cancelFlag
) {
    const int64_t projectEnd = TimelineRenderer::computeProjectEndSample(snapshot);
    const int64_t effStart = std::max<int64_t>(0, startSample);
    const int64_t effEnd = (endSample < 0) ? projectEnd : endSample;

    if (effEnd <= effStart) {
        errorOut = "Nothing to render: timeline range is empty.";
        return false;
    }

    const int64_t totalFrames = effEnd - effStart;
    if (totalFrames > kMaxOfflineFrames ||
        static_cast<uint64_t>(totalFrames) > std::numeric_limits<size_t>::max() / 2u) {
        errorOut = "Requested render range exceeds maximum supported duration.";
        return false;
    }

    const uint32_t renderSr = clampSampleRate(snapshot.sampleRate);
    bufferOut.sampleRate = renderSr;
    bufferOut.channels = 2;
    bufferOut.frameCount = static_cast<size_t>(totalFrames);
    bufferOut.samples.assign(static_cast<size_t>(totalFrames) * 2, 0.0f);

    TimelineRenderer renderer(renderSr);
    MetronomeState metro{};
    RenderBlockStats stats{};
    constexpr size_t kChunk = 2048;

    int64_t pos = effStart;
    size_t offset = 0;
    while (pos < effEnd) {
        if (cancelFlag && cancelFlag->load(std::memory_order_acquire)) {
            errorOut = "Render cancelled by user.";
            return false;
        }
        const size_t n = static_cast<size_t>(std::min<int64_t>(kChunk, effEnd - pos));
        renderer.renderBlock(
            snapshot,
            pos,
            bufferOut.samples.data() + offset * 2,
            n,
            stats,
            metro,
            false // Never bake metronome click into offline mixdown
        );
        pos += static_cast<int64_t>(n);
        offset += n;

        if (progressCb) {
            progressCb(static_cast<float>(offset) / static_cast<float>(totalFrames));
        }
    }
    return true;
}

ExportWavResult OfflineRenderer::renderToWav(
    const EngineSnapshot& snapshot,
    const ExportWavRequest& req,
    std::function<void(float progress)> progressCb,
    std::atomic<bool>* cancelFlag
) {
    ExportWavResult result;
    result.outputPath = req.outputPath;

    if (req.channels != 1 && req.channels != 2) {
        result.errorMessage = "Unsupported export channel count (only mono=1 or stereo=2 supported).";
        return result;
    }
    if (req.sampleRate != 0 && (req.sampleRate < kMinSampleRate || req.sampleRate > kMaxSampleRate)) {
        result.errorMessage = "Export sample rate out of supported range.";
        return result;
    }
    if (!std::isfinite(req.targetLufs) || !std::isfinite(req.ceilingDb)) {
        result.errorMessage = "Export loudness/ceiling parameters must be finite numbers.";
        return result;
    }

    AudioBuffer rendered;
    if (!renderToBuffer(snapshot, req.startSample, req.endSample, rendered, result.errorMessage, progressCb, cancelFlag)) {
        return result;
    }

    if (cancelFlag && cancelFlag->load(std::memory_order_acquire)) {
        result.errorMessage = "Render cancelled by user.";
        return result;
    }

    // 1. Sample-rate conversion FIRST so LPF inter-sample overshoots are caught by the ceiling limiter below
    if (req.sampleRate > 0 && req.sampleRate != rendered.sampleRate) {
        if (!resampleStereoBuffer(rendered, req.sampleRate, cancelFlag, result.errorMessage)) {
            return result;
        }
    }

    if (cancelFlag && cancelFlag->load(std::memory_order_acquire)) {
        result.errorMessage = "Render cancelled by user.";
        return result;
    }

    // 2. Mono folddown BEFORE LUFS measurement so mono exports normalize accurately to targetLufs
    if (req.channels == 1) {
        std::vector<float> mono(rendered.frameCount);
        for (size_t i = 0; i < rendered.frameCount; ++i) {
            mono[i] = 0.5f * (rendered.samples[i * 2 + 0] + rendered.samples[i * 2 + 1]);
        }
        rendered.channels = 1;
        rendered.samples = std::move(mono);
    }

    // 3. Optional ITU-R BS.1770-4 Integrated LUFS normalization + latency-compensated ceiling limiter
    if (req.targetLufs <= -5.0f && req.targetLufs >= -50.0f) {
        float intLufs = -70.0f, maxStLufs = -70.0f, tp = -90.0f, crest = 0.0f;
        MasteringChain::analyzeBufferLoudness(rendered, intLufs, maxStLufs, tp, crest);
        if (std::isfinite(intLufs) && intLufs > -68.0f) {
            const float deltaDb = std::clamp(req.targetLufs - intLufs, -24.0f, 24.0f);
            const float gainLin = dbToLinear(deltaDb);
            for (float& s : rendered.samples) {
                s = sanitizeSample(s * gainLin);
            }

            if (rendered.channels == 2) {
                applyLatencyCompensatedCeilingLimiter(
                    rendered.samples, rendered.frameCount, rendered.sampleRate, req.ceilingDb);
            } else {
                std::vector<float> dualMono(rendered.frameCount * 2, 0.0f);
                for (size_t i = 0; i < rendered.frameCount; ++i) {
                    dualMono[i * 2 + 0] = rendered.samples[i];
                    dualMono[i * 2 + 1] = rendered.samples[i];
                }
                applyLatencyCompensatedCeilingLimiter(
                    dualMono, rendered.frameCount, rendered.sampleRate, req.ceilingDb);
                for (size_t i = 0; i < rendered.frameCount; ++i) {
                    rendered.samples[i] = dualMono[i * 2 + 0];
                }
            }
        }
    }

    if (cancelFlag && cancelFlag->load(std::memory_order_acquire)) {
        result.errorMessage = "Render cancelled by user.";
        return result;
    }

    const WavWriteResult wr = writeWavFile(req.outputPath, rendered, req.bitDepth, req.applyDither);
    if (!wr.ok) {
        result.errorMessage = wr.errorMessage;
        return result;
    }

    result.ok = true;
    result.framesExported = rendered.frameCount;
    result.durationSeconds = rendered.durationSeconds();
    return result;
}

} // namespace vb
