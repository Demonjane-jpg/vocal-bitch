#include "vb/timeline/OfflineRenderer.h"

#include "vb/core/Types.h"
#include "vb/dsp/MasteringChain.h"
#include "vb/io/WavIO.h"
#include "miniaudio.h"

#include <algorithm>
#include <vector>

namespace vb {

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
    const int64_t effEnd = (endSample > effStart) ? endSample : projectEnd;

    if (effEnd <= effStart) {
        errorOut = "Nothing to render: timeline range is empty.";
        return false;
    }

    const int64_t totalFrames = effEnd - effStart;
    bufferOut.sampleRate = snapshot.sampleRate > 0 ? snapshot.sampleRate : 48000;
    bufferOut.channels = 2;
    bufferOut.frameCount = static_cast<size_t>(totalFrames);
    bufferOut.samples.assign(static_cast<size_t>(totalFrames) * 2, 0.0f);

    TimelineRenderer renderer;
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

    AudioBuffer rendered;
    if (!renderToBuffer(snapshot, req.startSample, req.endSample, rendered, result.errorMessage, progressCb, cancelFlag)) {
        return result;
    }

    // Optional ITU-R BS.1770-4 Integrated LUFS normalization + ceiling limiter pass
    if (req.targetLufs <= -5.0f && req.targetLufs >= -50.0f) {
        float intLufs = -70.0f, maxStLufs = -70.0f, tp = -90.0f, crest = 0.0f;
        MasteringChain::analyzeBufferLoudness(rendered, intLufs, maxStLufs, tp, crest);
        if (intLufs > -68.0f) {
            const float deltaDb = std::clamp(req.targetLufs - intLufs, -24.0f, 24.0f);
            const float gainLin = dbToLinear(deltaDb);
            for (float& s : rendered.samples) {
                s *= gainLin;
            }
            MasteringChain ceilingLimiter;
            ceilingLimiter.prepare(rendered.sampleRate);
            MasteringParams mp{};
            mp.bypassAll = false;
            mp.eq.enabled = false;
            mp.multiband.enabled = false;
            mp.imager.enabled = false;
            mp.limiter.enabled = true;
            mp.limiter.ceilingDb = req.ceilingDb;
            mp.limiter.driveDb = 0.0f;
            mp.limiter.releaseMs = 60.0f;
            ceilingLimiter.setParams(mp);

            constexpr size_t kLimChunk = 2048;
            float gr = 0.0f, mTp = -90.0f, mL = -70.0f, sL = -70.0f;
            for (size_t off = 0; off < rendered.frameCount; off += kLimChunk) {
                const size_t n = std::min(kLimChunk, rendered.frameCount - off);
                ceilingLimiter.processBlock(rendered.samples.data() + off * 2, n, gr, mTp, mL, sL);
            }
        }
    }

    // Optional sample-rate conversion when exporting to a different target sample rate
    if (req.sampleRate > 0 && req.sampleRate != rendered.sampleRate) {
        ma_resampler_config rcfg = ma_resampler_config_init(
            ma_format_f32,
            2,
            rendered.sampleRate,
            req.sampleRate,
            ma_resample_algorithm_linear
        );
        rcfg.linear.lpfOrder = 4;
        ma_resampler resampler{};
        if (ma_resampler_init(&rcfg, nullptr, &resampler) != MA_SUCCESS) {
            result.errorMessage = "Failed to initialize export resampler.";
            return result;
        }

        ma_uint64 expectedOut = 0;
        ma_resampler_get_expected_output_frame_count(&resampler, rendered.frameCount, &expectedOut);
        std::vector<float> resampled(static_cast<size_t>(expectedOut + 64) * 2, 0.0f);
        ma_uint64 inFrames = rendered.frameCount;
        ma_uint64 outFrames = expectedOut + 64;
        if (ma_resampler_process_pcm_frames(&resampler, rendered.samples.data(), &inFrames, resampled.data(), &outFrames) != MA_SUCCESS) {
            ma_resampler_uninit(&resampler, nullptr);
            result.errorMessage = "Export resampling failed.";
            return result;
        }
        ma_resampler_uninit(&resampler, nullptr);
        resampled.resize(static_cast<size_t>(outFrames) * 2);
        rendered.sampleRate = req.sampleRate;
        rendered.frameCount = static_cast<size_t>(outFrames);
        rendered.samples = std::move(resampled);
    }

    // Optional mono folddown
    if (req.channels == 1) {
        std::vector<float> mono(rendered.frameCount);
        for (size_t i = 0; i < rendered.frameCount; ++i) {
            mono[i] = 0.5f * (rendered.samples[i * 2 + 0] + rendered.samples[i * 2 + 1]);
        }
        rendered.channels = 1;
        rendered.samples = std::move(mono);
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
