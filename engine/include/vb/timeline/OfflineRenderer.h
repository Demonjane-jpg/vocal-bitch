#pragma once

#include "vb/timeline/AudioEngine.h"

#include <atomic>
#include <functional>

namespace vb {

class OfflineRenderer {
public:
    static ExportWavResult renderToWav(
        const EngineSnapshot& snapshot,
        const ExportWavRequest& req,
        std::function<void(float progress)> progressCb = nullptr,
        std::atomic<bool>* cancelFlag = nullptr
    );
};

} // namespace vb
