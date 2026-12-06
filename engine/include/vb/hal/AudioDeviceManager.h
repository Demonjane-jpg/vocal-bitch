#pragma once

#include "vb/core/Types.h"

#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

namespace vb {

struct AudioDeviceInfo {
    std::string id;
    std::string name;
    AudioApi api = AudioApi::WasapiShared;
    bool isInput = false;
    bool isOutput = false;
    bool isDefault = false;
    uint32_t maxChannels = 2;
    uint32_t nativeSampleRate = 0; // 0 if backend did not report native formats
};

struct AsioDriverInfo {
    std::string name;
    std::string clsid;
    std::string dllPath;
};

struct DeviceEnumerationResult {
    std::vector<AudioDeviceInfo> inputs;
    std::vector<AudioDeviceInfo> outputs;
    std::vector<AsioDriverInfo> asioDrivers;
    bool asioSdkBound = false;
    std::string note;
};

struct AudioDeviceConfig {
    AudioApi api = AudioApi::WasapiShared;
    std::string inputDeviceId;
    std::string outputDeviceId;
    uint32_t sampleRate = 48000;
    uint32_t bufferSizeFrames = 256;
    uint32_t inputChannels = 1;
    uint32_t outputChannels = 2;
    uint32_t inputChannelIndex = 0;
    bool enableInput = true;
    uint32_t captureNativeSampleRate = 0;
    uint32_t playbackNativeSampleRate = 0;
};

struct DeviceTestResult {
    bool ok = false;
    AudioApi api = AudioApi::WasapiShared;
    uint32_t sampleRate = 48000;
    uint32_t bufferSizeFrames = 256;
    double measuredLatencyMs = 0.0;
    double avgCallbackIntervalMs = 0.0;
    double maxJitterMs = 0.0;
    uint32_t callbacksObserved = 0;
    uint32_t xrunsObserved = 0;
    std::string recommendation;
    std::string errorMessage;
};

using AudioProcessCallback = std::function<void(
    const float* inputInterleaved,
    uint32_t inputChannels,
    float* outputInterleaved,
    uint32_t outputChannels,
    uint32_t frameCount,
    double callbackLoadEstimate
)>;

/**
 * Hardware Abstraction Layer for Windows audio devices (WASAPI Shared/Exclusive, DirectSound)
 * plus ASIO driver registry discovery. Supports automatic device testing and graceful
 * disconnection recovery.
 */
class AudioDeviceManager {
public:
    AudioDeviceManager();
    ~AudioDeviceManager();

    AudioDeviceManager(const AudioDeviceManager&) = delete;
    AudioDeviceManager& operator=(const AudioDeviceManager&) = delete;

    DeviceEnumerationResult enumerateDevices(AudioApi api);
    std::vector<AsioDriverInfo> discoverAsioDrivers();

    bool openAndStart(const AudioDeviceConfig& config, AudioProcessCallback callback, std::string& errorOut);
    void stopAndClose();

    DeviceTestResult testDeviceConfig(const AudioDeviceConfig& config);

    bool isStreamRunning() const noexcept { return streamRunning_.load(std::memory_order_acquire); }
    bool hasCaptureStream() const noexcept { return hasCaptureStream_.load(std::memory_order_acquire); }
    bool wasDeviceDisconnected() const noexcept { return deviceDisconnected_.load(std::memory_order_acquire); }
    AudioDeviceConfig activeConfig() const;
    float estimatedLatencyMs() const noexcept { return estimatedLatencyMs_.load(std::memory_order_acquire); }

private:
    void stopAndCloseLocked();

    struct Impl;
    std::unique_ptr<Impl> impl_;
    mutable std::mutex mutex_;
    AudioDeviceConfig activeConfig_{};
    AudioProcessCallback callback_;
    std::atomic<bool> streamRunning_{false};
    std::atomic<bool> hasCaptureStream_{false};
    std::atomic<bool> deviceDisconnected_{false};
    std::atomic<bool> intentionalStop_{false};
    std::atomic<float> estimatedLatencyMs_{0.0f};
};

} // namespace vb
