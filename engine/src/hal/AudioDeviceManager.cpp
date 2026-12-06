#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <avrt.h>
#endif

#include "vb/hal/AudioDeviceManager.h"
#include "vb/core/Utf8Path.h"
#include "miniaudio.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <thread>

namespace vb {

namespace {

constexpr uint32_t kMinBufferFrames = 16;
constexpr uint32_t kMaxBufferFrames = 8192;

#ifdef _WIN32
struct MmcssThreadGuard {
    HANDLE handle = nullptr;
    MmcssThreadGuard() noexcept {
        DWORD taskIndex = 0;
        handle = AvSetMmThreadCharacteristicsW(L"Pro Audio", &taskIndex);
    }
    ~MmcssThreadGuard() noexcept {
        if (handle) {
            AvRevertMmThreadCharacteristics(handle);
            handle = nullptr;
        }
    }
    MmcssThreadGuard(const MmcssThreadGuard&) = delete;
    MmcssThreadGuard& operator=(const MmcssThreadGuard&) = delete;
};
#endif

ma_backend toMaBackend(AudioApi api) {
    switch (api) {
        case AudioApi::WasapiShared:
        case AudioApi::WasapiExclusive:
            return ma_backend_wasapi;
        case AudioApi::DirectSound:
            return ma_backend_dsound;
        case AudioApi::Asio:
        default:
            return ma_backend_wasapi;
    }
}

std::string encodeHexId(const ma_device_id& id) {
    static constexpr char kHex[] = "0123456789abcdef";
    const auto* bytes = reinterpret_cast<const uint8_t*>(&id);
    std::string out;
    out.reserve(sizeof(ma_device_id) * 2);
    for (size_t i = 0; i < sizeof(ma_device_id); ++i) {
        out.push_back(kHex[(bytes[i] >> 4) & 0xF]);
        out.push_back(kHex[bytes[i] & 0xF]);
    }
    return out;
}

bool decodeHexId(const std::string& hex, ma_device_id& idOut) {
    if (hex.empty() || hex.size() != sizeof(ma_device_id) * 2) return false;
    auto* bytes = reinterpret_cast<uint8_t*>(&idOut);
    auto nibble = [](char c) -> int {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
        if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
        return -1;
    };
    for (size_t i = 0; i < sizeof(ma_device_id); ++i) {
        const int hi = nibble(hex[i * 2]);
        const int lo = nibble(hex[i * 2 + 1]);
        if (hi < 0 || lo < 0) return false;
        bytes[i] = static_cast<uint8_t>((hi << 4) | lo);
    }
    return true;
}

struct QueriedDeviceCaps {
    uint32_t maxChannels = 2;
    uint32_t nativeSampleRate = 0;
};

QueriedDeviceCaps queryDeviceCaps(ma_context* ctx, ma_device_type type, const ma_device_id& id, uint32_t fallbackCh) {
    QueriedDeviceCaps caps{ fallbackCh, 0 };
    ma_device_info detail{};
    if (ma_context_get_device_info(ctx, type, &id, &detail) != MA_SUCCESS || detail.nativeDataFormatCount == 0) {
        return caps;
    }
    uint32_t maxCh = 0;
    uint32_t maxSr = 0;
    for (ma_uint32 k = 0; k < detail.nativeDataFormatCount; ++k) {
        if (detail.nativeDataFormats[k].channels > maxCh) {
            maxCh = detail.nativeDataFormats[k].channels;
        }
        if (detail.nativeDataFormats[k].sampleRate > maxSr) {
            maxSr = detail.nativeDataFormats[k].sampleRate;
        }
    }
    caps.maxChannels = maxCh > 0 ? maxCh : fallbackCh;
    caps.nativeSampleRate = maxSr;
    return caps;
}

} // namespace

struct AudioDeviceManager::Impl {
    ma_context context{};
    bool contextInit = false;
    ma_device device{};
    bool deviceInit = false;
    AudioDeviceManager* owner = nullptr;
    ma_device_id captureId{};
    ma_device_id playbackId{};
    bool hasCaptureId = false;
    bool hasPlaybackId = false;

    static void dataCallback(ma_device* pDevice, void* pOutput, const void* pInput, ma_uint32 frameCount) {
        auto* self = static_cast<Impl*>(pDevice->pUserData);
        if (!self || !self->owner) return;

#ifdef _WIN32
        thread_local MmcssThreadGuard mmcssGuard;
        (void)mmcssGuard;
#endif

        if (self->owner->callback_) {
            self->owner->callback_(
                static_cast<const float*>(pInput),
                pDevice->capture.channels,
                static_cast<float*>(pOutput),
                pDevice->playback.channels,
                frameCount,
                0.0
            );
        } else if (pOutput && pDevice->playback.channels > 0) {
            std::memset(pOutput, 0, static_cast<size_t>(frameCount) * pDevice->playback.channels * sizeof(float));
        }
    }

    static void notificationCallback(const ma_device_notification* pNotification) {
        if (!pNotification || !pNotification->pDevice) return;
        auto* self = static_cast<Impl*>(pNotification->pDevice->pUserData);
        if (!self || !self->owner) return;

        switch (pNotification->type) {
            case ma_device_notification_type_started:
            case ma_device_notification_type_interruption_ended:
                self->owner->deviceDisconnected_.store(false, std::memory_order_release);
                break;
            case ma_device_notification_type_stopped:
            case ma_device_notification_type_interruption_began:
                if (!self->owner->intentionalStop_.load(std::memory_order_acquire)) {
                    self->owner->deviceDisconnected_.store(true, std::memory_order_release);
                    self->owner->streamRunning_.store(false, std::memory_order_release);
                }
                break;
            default:
                break;
        }
    }
};

AudioDeviceManager::AudioDeviceManager() : impl_(std::make_unique<Impl>()) {
    impl_->owner = this;
}

AudioDeviceManager::~AudioDeviceManager() {
    stopAndClose();
}

std::vector<AsioDriverInfo> AudioDeviceManager::discoverAsioDrivers() {
    std::vector<AsioDriverInfo> drivers;
#ifdef _WIN32
    HKEY hAsio = nullptr;
    if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\ASIO", 0, KEY_READ, &hAsio) == ERROR_SUCCESS) {
        wchar_t subName[256]{};
        DWORD idx = 0;
        while (true) {
            DWORD nameLen = static_cast<DWORD>(std::size(subName) - 1);
            const LONG res = RegEnumKeyExW(hAsio, idx++, subName, &nameLen, nullptr, nullptr, nullptr, nullptr);
            if (res != ERROR_SUCCESS) break;
            subName[std::min<size_t>(nameLen, std::size(subName) - 1)] = L'\0';

            AsioDriverInfo info;
            info.name = wideToUtf8(std::wstring(subName));

            HKEY hSub = nullptr;
            if (RegOpenKeyExW(hAsio, subName, 0, KEY_READ, &hSub) == ERROR_SUCCESS) {
                wchar_t clsidBuf[256]{};
                DWORD dwType = 0;
                DWORD clsidBytes = static_cast<DWORD>((std::size(clsidBuf) - 1) * sizeof(wchar_t));
                if (RegQueryValueExW(hSub, L"CLSID", nullptr, &dwType, reinterpret_cast<LPBYTE>(clsidBuf), &clsidBytes) == ERROR_SUCCESS &&
                    (dwType == REG_SZ || dwType == REG_EXPAND_SZ)) {
                    const size_t wcharCount = std::min<size_t>(clsidBytes / sizeof(wchar_t), std::size(clsidBuf) - 1);
                    clsidBuf[wcharCount] = L'\0';
                    info.clsid = wideToUtf8(std::wstring(clsidBuf));
                }
                RegCloseKey(hSub);
            }
            drivers.push_back(std::move(info));
        }
        RegCloseKey(hAsio);
    }
#endif
    return drivers;
}

DeviceEnumerationResult AudioDeviceManager::enumerateDevices(AudioApi api) {
    DeviceEnumerationResult out;
    out.asioDrivers = discoverAsioDrivers();
    out.asioSdkBound = false;

    if (api == AudioApi::Asio) {
        out.note = out.asioDrivers.empty()
            ? "No ASIO drivers detected in Windows Registry. WASAPI Exclusive is available for low-latency operation."
            : "ASIO drivers discovered in Windows Registry. Native ASIO SDK streaming binding is modularly decoupled (use WASAPI Exclusive or build with Steinberg ASIO SDK).";
        api = AudioApi::WasapiShared;
    }

    ma_backend backend = toMaBackend(api);
    ma_context ctx{};
    if (ma_context_init(&backend, 1, nullptr, &ctx) != MA_SUCCESS) {
        if (!out.note.empty()) out.note += " ";
        out.note += "Failed to initialize audio backend context.";
        return out;
    }

    ma_device_info* playbackInfos = nullptr;
    ma_uint32 playbackCount = 0;
    ma_device_info* captureInfos = nullptr;
    ma_uint32 captureCount = 0;

    if (ma_context_get_devices(&ctx, &playbackInfos, &playbackCount, &captureInfos, &captureCount) == MA_SUCCESS) {
        for (ma_uint32 i = 0; i < captureCount; ++i) {
            AudioDeviceInfo dev;
            dev.id = encodeHexId(captureInfos[i].id);
            dev.name = captureInfos[i].name;
            dev.api = api;
            dev.isInput = true;
            dev.isDefault = captureInfos[i].isDefault != 0;
            const auto caps = queryDeviceCaps(&ctx, ma_device_type_capture, captureInfos[i].id, 2);
            dev.maxChannels = caps.maxChannels;
            dev.nativeSampleRate = caps.nativeSampleRate;
            out.inputs.push_back(std::move(dev));
        }
        for (ma_uint32 i = 0; i < playbackCount; ++i) {
            AudioDeviceInfo dev;
            dev.id = encodeHexId(playbackInfos[i].id);
            dev.name = playbackInfos[i].name;
            dev.api = api;
            dev.isOutput = true;
            dev.isDefault = playbackInfos[i].isDefault != 0;
            const auto caps = queryDeviceCaps(&ctx, ma_device_type_playback, playbackInfos[i].id, 2);
            dev.maxChannels = caps.maxChannels;
            dev.nativeSampleRate = caps.nativeSampleRate;
            out.outputs.push_back(std::move(dev));
        }
    } else {
        if (!out.note.empty()) out.note += " ";
        out.note += "Audio backend failed to enumerate endpoints.";
    }

    ma_context_uninit(&ctx);
    return out;
}

bool AudioDeviceManager::openAndStart(const AudioDeviceConfig& config, AudioProcessCallback callback, std::string& errorOut) {
    std::lock_guard<std::mutex> lock(mutex_);
    stopAndCloseLocked();

    if (config.api == AudioApi::Asio) {
        errorOut = "Direct ASIO SDK binding is not enabled in this open-source build; select WASAPI Exclusive for low-latency interface operation.";
        return false;
    }
    if (config.sampleRate < kMinSampleRate || config.sampleRate > kMaxSampleRate) {
        errorOut = "Invalid sample rate (must be between 8000 and 384000 Hz).";
        return false;
    }
    if (config.bufferSizeFrames < kMinBufferFrames || config.bufferSizeFrames > kMaxBufferFrames) {
        errorOut = "Invalid buffer size (must be between 16 and 8192 frames).";
        return false;
    }

    impl_->hasPlaybackId = false;
    if (!config.outputDeviceId.empty()) {
        if (!decodeHexId(config.outputDeviceId, impl_->playbackId)) {
            errorOut = "Invalid output device ID.";
            return false;
        }
        impl_->hasPlaybackId = true;
    }
    impl_->hasCaptureId = false;
    if (config.enableInput && !config.inputDeviceId.empty()) {
        if (!decodeHexId(config.inputDeviceId, impl_->captureId)) {
            errorOut = "Invalid input device ID.";
            return false;
        }
        impl_->hasCaptureId = true;
    }

    callback_ = std::move(callback);
    deviceDisconnected_.store(false, std::memory_order_release);
    intentionalStop_.store(false, std::memory_order_release);

    const ma_backend backend = toMaBackend(config.api);
    if (ma_context_init(&backend, 1, nullptr, &impl_->context) != MA_SUCCESS) {
        errorOut = "Unable to initialize requested Windows audio backend.";
        return false;
    }
    impl_->contextInit = true;

    const bool useDuplex = config.enableInput;
    bool captureActive = useDuplex;
    ma_device_config devCfg = ma_device_config_init(useDuplex ? ma_device_type_duplex : ma_device_type_playback);
    devCfg.sampleRate = config.sampleRate;
    devCfg.periodSizeInFrames = config.bufferSizeFrames;
    devCfg.dataCallback = &Impl::dataCallback;
    devCfg.notificationCallback = &Impl::notificationCallback;
    devCfg.pUserData = impl_.get();
    devCfg.wasapi.usage = ma_wasapi_usage_pro_audio;
    devCfg.wasapi.noHardwareOffloading = MA_TRUE;
    devCfg.resampling.algorithm = ma_resample_algorithm_linear;
    devCfg.resampling.linear.lpfOrder = MA_MAX_FILTER_ORDER;

    devCfg.playback.format = ma_format_f32;
    devCfg.playback.channels = config.outputChannels == 0 ? 2 : std::min<uint32_t>(config.outputChannels, 32);
    devCfg.playback.shareMode = (config.api == AudioApi::WasapiExclusive)
        ? ma_share_mode_exclusive
        : ma_share_mode_shared;
    if (impl_->hasPlaybackId) {
        devCfg.playback.pDeviceID = &impl_->playbackId;
    }

    if (useDuplex) {
        devCfg.capture.format = ma_format_f32;
        devCfg.capture.channels = config.inputChannels == 0 ? 1 : std::min<uint32_t>(config.inputChannels, 32);
        devCfg.capture.shareMode = (config.api == AudioApi::WasapiExclusive)
            ? ma_share_mode_exclusive
            : ma_share_mode_shared;
        if (impl_->hasCaptureId) {
            devCfg.capture.pDeviceID = &impl_->captureId;
        }
    }

    ma_result initRes = ma_device_init(&impl_->context, &devCfg, &impl_->device);
    if (initRes != MA_SUCCESS && useDuplex) {
        // Fallback: retry playback-only if microphone/capture fails (e.g., no mic plugged in).
        captureActive = false;
        ma_device_config pbOnly = ma_device_config_init(ma_device_type_playback);
        pbOnly.sampleRate = config.sampleRate;
        pbOnly.periodSizeInFrames = config.bufferSizeFrames;
        pbOnly.dataCallback = &Impl::dataCallback;
        pbOnly.notificationCallback = &Impl::notificationCallback;
        pbOnly.pUserData = impl_.get();
        pbOnly.wasapi = devCfg.wasapi;
        pbOnly.resampling = devCfg.resampling;
        pbOnly.playback = devCfg.playback;
        initRes = ma_device_init(&impl_->context, &pbOnly, &impl_->device);
    }

    if (initRes != MA_SUCCESS) {
        ma_context_uninit(&impl_->context);
        impl_->contextInit = false;
        errorOut = "Failed to open audio device (error code " + std::to_string(static_cast<int>(initRes)) + "). Try WASAPI Shared or 48000 Hz.";
        return false;
    }
    impl_->deviceInit = true;

    activeConfig_ = config;
    activeConfig_.enableInput = captureActive;
    activeConfig_.inputChannels = captureActive ? impl_->device.capture.channels : 0;
    activeConfig_.outputChannels = impl_->device.playback.channels > 0 ? impl_->device.playback.channels : devCfg.playback.channels;
    const uint32_t actualFrames = impl_->device.playback.internalPeriodSizeInFrames > 0
        ? impl_->device.playback.internalPeriodSizeInFrames
        : config.bufferSizeFrames;
    const uint32_t actualRate = impl_->device.sampleRate > 0 ? impl_->device.sampleRate : config.sampleRate;
    activeConfig_.sampleRate = actualRate;
    activeConfig_.bufferSizeFrames = actualFrames;
    activeConfig_.captureNativeSampleRate = captureActive ? impl_->device.capture.internalSampleRate : 0;
    activeConfig_.playbackNativeSampleRate = impl_->device.playback.internalSampleRate;

    const float latMs = (static_cast<float>(actualFrames) / static_cast<float>(std::max<uint32_t>(1, actualRate))) * 1000.0f;
    estimatedLatencyMs_.store(latMs, std::memory_order_release);
    hasCaptureStream_.store(captureActive, std::memory_order_release);
    // Publish streamRunning_ = true BEFORE ma_device_start() so RCU reclamation always sees active callbacks.
    streamRunning_.store(true, std::memory_order_seq_cst);

    if (ma_device_start(&impl_->device) != MA_SUCCESS) {
        streamRunning_.store(false, std::memory_order_seq_cst);
        hasCaptureStream_.store(false, std::memory_order_release);
        ma_device_uninit(&impl_->device);
        impl_->deviceInit = false;
        ma_context_uninit(&impl_->context);
        impl_->contextInit = false;
        errorOut = "Audio device opened but failed to start streaming.";
        return false;
    }

    return true;
}

void AudioDeviceManager::stopAndCloseLocked() {
    if (impl_->deviceInit) {
        intentionalStop_.store(true, std::memory_order_release);
        ma_device_stop(&impl_->device);
        ma_device_uninit(&impl_->device);
        impl_->deviceInit = false;
        intentionalStop_.store(false, std::memory_order_release);
    }
    if (impl_->contextInit) {
        ma_context_uninit(&impl_->context);
        impl_->contextInit = false;
    }
    streamRunning_.store(false, std::memory_order_seq_cst);
    hasCaptureStream_.store(false, std::memory_order_release);
}

void AudioDeviceManager::stopAndClose() {
    std::lock_guard<std::mutex> lock(mutex_);
    stopAndCloseLocked();
}

AudioDeviceConfig AudioDeviceManager::activeConfig() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return activeConfig_;
}

DeviceTestResult AudioDeviceManager::testDeviceConfig(const AudioDeviceConfig& config) {
    DeviceTestResult result;
    result.api = config.api;
    result.sampleRate = config.sampleRate;
    result.bufferSizeFrames = config.bufferSizeFrames;

    if (config.api == AudioApi::Asio) {
        result.ok = false;
        result.errorMessage = "ASIO SDK streaming not bound; select WASAPI Exclusive or WASAPI Shared to test.";
        result.recommendation = "Switch API to WASAPI Exclusive for lowest hardware latency.";
        return result;
    }
    if (config.sampleRate < kMinSampleRate || config.sampleRate > kMaxSampleRate) {
        result.errorMessage = "Invalid sample rate (must be 8000-384000 Hz).";
        return result;
    }
    if (config.bufferSizeFrames < kMinBufferFrames || config.bufferSizeFrames > kMaxBufferFrames) {
        result.errorMessage = "Invalid buffer size (must be 16-8192 frames).";
        return result;
    }

    ma_device_id pbId{};
    ma_device_id capId{};
    bool hasPb = false;
    bool hasCap = false;
    if (!config.outputDeviceId.empty()) {
        if (!decodeHexId(config.outputDeviceId, pbId)) {
            result.errorMessage = "Invalid output device ID.";
            return result;
        }
        hasPb = true;
    }
    if (config.enableInput && !config.inputDeviceId.empty()) {
        if (!decodeHexId(config.inputDeviceId, capId)) {
            result.errorMessage = "Invalid input device ID.";
            return result;
        }
        hasCap = true;
    }

    struct ProbeState {
        std::atomic<uint32_t> callbacks{0};
        std::chrono::steady_clock::time_point lastTp{};
        bool hasLast = false;
        double sumIntervalMs = 0.0;
        double maxJitterMs = 0.0;
        double expectedMs = 5.33;
        uint32_t xruns = 0;
    } probe;

    ma_backend backend = toMaBackend(config.api);
    ma_context ctx{};
    if (ma_context_init(&backend, 1, nullptr, &ctx) != MA_SUCCESS) {
        result.errorMessage = "Failed to initialize backend for device test.";
        return result;
    }

    ma_device_config devCfg = ma_device_config_init(config.enableInput ? ma_device_type_duplex : ma_device_type_playback);
    devCfg.sampleRate = config.sampleRate;
    devCfg.periodSizeInFrames = config.bufferSizeFrames;
    devCfg.playback.format = ma_format_f32;
    devCfg.wasapi.usage = ma_wasapi_usage_pro_audio;
    devCfg.wasapi.noHardwareOffloading = MA_TRUE;
    devCfg.resampling.algorithm = ma_resample_algorithm_linear;
    devCfg.resampling.linear.lpfOrder = MA_MAX_FILTER_ORDER;
    devCfg.playback.channels = config.outputChannels == 0 ? 2 : std::min<uint32_t>(config.outputChannels, 32);
    devCfg.playback.shareMode = (config.api == AudioApi::WasapiExclusive) ? ma_share_mode_exclusive : ma_share_mode_shared;
    devCfg.capture.format = ma_format_f32;
    devCfg.capture.channels = config.inputChannels == 0 ? 1 : std::min<uint32_t>(config.inputChannels, 32);
    devCfg.capture.shareMode = devCfg.playback.shareMode;
    if (hasPb) devCfg.playback.pDeviceID = &pbId;
    if (hasCap) devCfg.capture.pDeviceID = &capId;

    devCfg.pUserData = &probe;
    devCfg.dataCallback = [](ma_device* dev, void* out, const void*, ma_uint32 frames) {
        if (out && dev->playback.channels > 0) {
            std::memset(out, 0, static_cast<size_t>(frames) * dev->playback.channels * sizeof(float));
        }
        auto* p = static_cast<ProbeState*>(dev->pUserData);
        const auto now = std::chrono::steady_clock::now();
        if (p->hasLast) {
            const double dtMs = std::chrono::duration<double, std::milli>(now - p->lastTp).count();
            p->sumIntervalMs += dtMs;
            const double jitter = std::abs(dtMs - p->expectedMs);
            if (jitter > p->maxJitterMs) p->maxJitterMs = jitter;
            if (dtMs > p->expectedMs * 2.5 + 4.0) p->xruns++;
        }
        p->lastTp = now;
        p->hasLast = true;
        p->callbacks.fetch_add(1, std::memory_order_relaxed);
    };

    ma_device dev{};
    if (ma_device_init(&ctx, &devCfg, &dev) != MA_SUCCESS) {
        ma_context_uninit(&ctx);
        result.errorMessage = "Device rejected the selected format/buffer configuration.";
        result.recommendation = "Try 48000 Hz, 256 frames, WASAPI Shared.";
        return result;
    }

    const uint32_t actualFrames = dev.playback.internalPeriodSizeInFrames > 0
        ? dev.playback.internalPeriodSizeInFrames
        : config.bufferSizeFrames;
    const uint32_t actualRate = dev.sampleRate > 0 ? dev.sampleRate : config.sampleRate;
    // Compute expected callback period from ACTUAL opened device period (prevents false xruns in WASAPI Shared).
    probe.expectedMs = (static_cast<double>(actualFrames) / static_cast<double>(std::max<uint32_t>(1, actualRate))) * 1000.0;

    if (ma_device_start(&dev) != MA_SUCCESS) {
        ma_device_uninit(&dev);
        ma_context_uninit(&ctx);
        result.errorMessage = "Failed to start device stream during test.";
        return result;
    }

    std::this_thread::sleep_for(std::chrono::milliseconds(320));
    ma_device_stop(&dev);
    ma_device_uninit(&dev);
    ma_context_uninit(&ctx);

    const uint32_t cbs = probe.callbacks.load(std::memory_order_relaxed);
    result.ok = cbs > 0;
    result.sampleRate = actualRate;
    result.bufferSizeFrames = actualFrames;
    result.callbacksObserved = cbs;
    result.xrunsObserved = probe.xruns;
    result.measuredLatencyMs = probe.expectedMs;
    result.avgCallbackIntervalMs = cbs > 1 ? probe.sumIntervalMs / static_cast<double>(cbs - 1) : 0.0;
    result.maxJitterMs = probe.maxJitterMs;

    if (!result.ok) {
        result.recommendation = "No audio callbacks observed. Check that the device is not muted or claimed by another exclusive app.";
    } else if (probe.xruns > 0) {
        result.recommendation = "Timing spikes detected (" + std::to_string(probe.xruns) + " potential xruns). Increase buffer size to 256 or 512 frames.";
    } else if (result.measuredLatencyMs <= 10.0) {
        result.recommendation = "Excellent low-latency vocal monitoring performance.";
    } else {
        result.recommendation = "Stable configuration. For tighter vocal monitoring, test WASAPI Exclusive at 128-256 frames.";
    }

    return result;
}

} // namespace vb
