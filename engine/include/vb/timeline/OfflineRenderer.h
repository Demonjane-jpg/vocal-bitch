#pragma once

#include "vb/timeline/AudioEngine.h"

#include <atomic>
#include <functional>

namespace vb {

class OfflineRenderer {
public:
    static bool renderToBuffer(
        const EngineSnapshot& snapshot,
        int64_t startSample,
        int64_t endSample,
        AudioBuffer& bufferOut,
        std::string& errorOut,
        std::function<void(float progress)> progressCb = nullptr,
        std::atomic<bool>* cancelFlag = nullptr
    );

    static ExportWavResult renderToWav(
        const EngineSnapshot& snapshot,
        const ExportWavRequest& req,
        std::function<void(float progress)> progressCb = nullptr,
        std::atomic<bool>* cancelFlag = nullptr
    );
};

} // namespace vb
