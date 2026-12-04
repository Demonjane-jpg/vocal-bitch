#include "vb/timeline/OfflineRenderer.h"

#include "vb/io/WavIO.h"
#include "miniaudio.h"

#include <algorithm>
#include <vector>

namespace vb {

ExportWavResult OfflineRenderer::renderToWav(
    const EngineSnapshot& snapshot,
    const ExportWavRequest& req,
    std::function<void(float progress)> progressCb,
    std::atomic<bool>* cancelFlag
) {
    ExportWavResult result;
    result.outputPath = req.outputPath;

    const int64_t projectEnd = TimelineRenderer::computeProjectEndSample(snapshot);
    const int64_t startSample = std::max<int64_t>(0, req.startSample);
    const int64_t endSample = (req.endSample > startSample) ? req.endSample : projectEnd;

    if (endSample <= startSample) {
        result.errorMessage = "Nothing to export: timeline range is empty.";
        return result;
    }

    const int64_t totalFrames = endSample - startSample;
    AudioBuffer rendered;
    rendered.sampleRate = snapshot.sampleRate;
    rendered.channels = 2;
    rendered.frameCount = static_cast<size_t>(totalFrames);
    rendered.samples.resize(static_cast<size_t>(totalFrames) * 2, 0.0f);

    TimelineRenderer renderer;
    MetronomeState metro{};
    RenderBlockStats stats{};
    constexpr size_t kChunk = 2048;

    int64_t pos = startSample;
    size_t offset = 0;
    while (pos < endSample) {
        if (cancelFlag && cancelFlag->load(std::memory_order_acquire)) {
            result.errorMessage = "Export cancelled by user.";
            return result;
        }
        const size_t n = static_cast<size_t>(std::min<int64_t>(kChunk, endSample - pos));
        renderer.renderBlock(
            snapshot,
            pos,
            rendered.samples.data() + offset * 2,
            n,
            stats,
            metro,
            false // Never bake metronome click into music mixdown
        );
        pos += static_cast<int64_t>(n);
        offset += n;

        if (progressCb) {
            progressCb(static_cast<float>(offset) / static_cast<float>(totalFrames));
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
