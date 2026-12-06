#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <bcrypt.h>
#endif

#include "vb/ipc/LocalRpcServer.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <iostream>
#include <limits>
#include <memory>
#include <string>
#include <thread>
#include <vector>

namespace vb {

using json = nlohmann::json;

namespace {

constexpr const char* kEngineVersion = "1.0.0";
constexpr size_t kMaxRpcLineBytes = 64u * 1024u * 1024u; // 64 MiB
constexpr uint32_t kMaxPeakBins = 131072u;

std::string safeDump(const json& j) {
    return j.dump(-1, ' ', false, json::error_handler_t::replace);
}

bool constantTimeEquals(const std::string& a, const std::string& b) noexcept {
    if (a.size() != b.size()) return false;
    unsigned char diff = 0;
    for (size_t i = 0; i < a.size(); ++i) {
        diff |= static_cast<unsigned char>(a[i] ^ b[i]);
    }
    return diff == 0;
}

// Type-safe, null-safe JSON field extractors (prevents nlohmann::json::value() throwing on JSON null / wrong type)
std::string jsonStr(const json& obj, const char* key, const std::string& def = "") {
    if (!obj.is_object()) return def;
    const auto it = obj.find(key);
    if (it == obj.end() || !it->is_string()) return def;
    return it->get<std::string>();
}

bool jsonBool(const json& obj, const char* key, bool def = false) {
    if (!obj.is_object()) return def;
    const auto it = obj.find(key);
    if (it == obj.end() || !it->is_boolean()) return def;
    return it->get<bool>();
}

double jsonDouble(const json& obj, const char* key, double def = 0.0) {
    if (!obj.is_object()) return def;
    const auto it = obj.find(key);
    if (it == obj.end() || !it->is_number()) return def;
    const double v = it->get<double>();
    return std::isfinite(v) ? v : def;
}

float jsonFloat(const json& obj, const char* key, float def = 0.0f) {
    return static_cast<float>(jsonDouble(obj, key, static_cast<double>(def)));
}

int jsonInt(const json& obj, const char* key, int def = 0) {
    if (!obj.is_object()) return def;
    const auto it = obj.find(key);
    if (it == obj.end() || !it->is_number()) return def;
    if (it->is_number_integer()) {
        const int64_t v = it->get<int64_t>();
        return static_cast<int>(std::clamp<int64_t>(v, std::numeric_limits<int>::min(), std::numeric_limits<int>::max()));
    }
    const double v = it->get<double>();
    if (!std::isfinite(v)) return def;
    return static_cast<int>(std::clamp(v, static_cast<double>(std::numeric_limits<int>::min()), static_cast<double>(std::numeric_limits<int>::max())));
}

uint32_t jsonU32(const json& obj, const char* key, uint32_t def = 0u) {
    if (!obj.is_object()) return def;
    const auto it = obj.find(key);
    if (it == obj.end() || !it->is_number()) return def;
    if (it->is_number_unsigned()) {
        const uint64_t v = it->get<uint64_t>();
        return static_cast<uint32_t>(std::min<uint64_t>(v, std::numeric_limits<uint32_t>::max()));
    }
    if (it->is_number_integer()) {
        const int64_t v = it->get<int64_t>();
        if (v < 0) return def;
        return static_cast<uint32_t>(std::min<int64_t>(v, std::numeric_limits<uint32_t>::max()));
    }
    const double v = it->get<double>();
    if (!std::isfinite(v) || v < 0.0) return def;
    return static_cast<uint32_t>(std::min(v, static_cast<double>(std::numeric_limits<uint32_t>::max())));
}

int64_t jsonI64(const json& obj, const char* key, int64_t def = 0) {
    if (!obj.is_object()) return def;
    const auto it = obj.find(key);
    if (it == obj.end() || !it->is_number()) return def;
    if (it->is_number_integer()) return it->get<int64_t>();
    if (it->is_number_unsigned()) {
        const uint64_t v = it->get<uint64_t>();
        return static_cast<int64_t>(std::min<uint64_t>(v, static_cast<uint64_t>(std::numeric_limits<int64_t>::max())));
    }
    const double v = it->get<double>();
    if (!std::isfinite(v)) return def;
    return static_cast<int64_t>(std::clamp(v, -9.0e18, 9.0e18));
}

uint64_t jsonU64(const json& obj, const char* key, uint64_t def = 0u) {
    if (!obj.is_object()) return def;
    const auto it = obj.find(key);
    if (it == obj.end() || !it->is_number()) return def;
    if (it->is_number_unsigned()) return it->get<uint64_t>();
    if (it->is_number_integer()) {
        const int64_t v = it->get<int64_t>();
        return v < 0 ? def : static_cast<uint64_t>(v);
    }
    const double v = it->get<double>();
    if (!std::isfinite(v) || v < 0.0) return def;
    return static_cast<uint64_t>(std::min(v, 1.8e19));
}

#ifdef _WIN32
bool sendAll(SOCKET s, const char* data, size_t len) noexcept {
    size_t sentTotal = 0;
    while (sentTotal < len) {
        const int chunk = static_cast<int>(std::min<size_t>(len - sentTotal, 65536u));
        const int n = send(s, data + sentTotal, chunk, 0);
        if (n <= 0) return false;
        sentTotal += static_cast<size_t>(n);
    }
    return true;
}
#endif

AudioApi parseApi(const std::string& s) {
    if (s == "wasapi_exclusive") return AudioApi::WasapiExclusive;
    if (s == "directsound") return AudioApi::DirectSound;
    if (s == "asio") return AudioApi::Asio;
    return AudioApi::WasapiShared;
}

std::string apiToString(AudioApi api) {
    switch (api) {
        case AudioApi::WasapiExclusive: return "wasapi_exclusive";
        case AudioApi::DirectSound: return "directsound";
        case AudioApi::Asio: return "asio";
        case AudioApi::WasapiShared:
        default: return "wasapi_shared";
    }
}

BitDepth parseBitDepth(int bits) {
    if (bits == 16) return BitDepth::Int16;
    if (bits == 32) return BitDepth::Float32;
    return BitDepth::Int24;
}

ParametricEqParams parseEqJson(const json& q) {
    ParametricEqParams eq;
    eq.enabled = jsonBool(q, "enabled", false);
    auto parseBand = [&](const char* key, EqBandParams& b) {
        const auto it = q.find(key);
        if (it != q.end() && it->is_object()) {
            b.enabled = jsonBool(*it, "enabled", b.enabled);
            b.freqHz = jsonDouble(*it, "freqHz", b.freqHz);
            b.gainDb = jsonDouble(*it, "gainDb", 0.0);
            b.q = jsonDouble(*it, "q", b.q);
        }
    };
    parseBand("hpf", eq.hpf);
    parseBand("lowShelf", eq.lowShelf);
    parseBand("mid1", eq.mid1);
    parseBand("mid2", eq.mid2);
    parseBand("highShelf", eq.highShelf);
    return eq;
}

MasteringParams parseMasteringJson(const json& mj) {
    MasteringParams mp;
    mp.bypassAll = jsonBool(mj, "bypassAll", false);
    if (auto it = mj.find("eq"); it != mj.end() && it->is_object()) {
        mp.eq = parseEqJson(*it);
    }
    if (auto it = mj.find("multiband"); it != mj.end() && it->is_object()) {
        const auto& mb = *it;
        mp.multiband.enabled = jsonBool(mb, "enabled", false);
        auto parseBand = [&](const char* key, MultibandBandParams& b) {
            const auto bit = mb.find(key);
            if (bit != mb.end() && bit->is_object()) {
                b.thresholdDb = jsonFloat(*bit, "thresholdDb", b.thresholdDb);
                b.ratio = jsonFloat(*bit, "ratio", b.ratio);
                b.makeupGainDb = jsonFloat(*bit, "makeupGainDb", b.makeupGainDb);
            }
        };
        parseBand("low", mp.multiband.low);
        parseBand("mid", mp.multiband.mid);
        parseBand("high", mp.multiband.high);
    }
    if (auto it = mj.find("imager"); it != mj.end() && it->is_object()) {
        mp.imager.enabled = jsonBool(*it, "enabled", false);
        mp.imager.width = jsonFloat(*it, "width", 1.0f);
        mp.imager.monoBassHz = jsonFloat(*it, "monoBassHz", 120.0f);
    }
    if (auto it = mj.find("limiter"); it != mj.end() && it->is_object()) {
        mp.limiter.enabled = jsonBool(*it, "enabled", false);
        mp.limiter.ceilingDb = jsonFloat(*it, "ceilingDb", -1.0f);
        mp.limiter.driveDb = jsonFloat(*it, "driveDb", 0.0f);
        mp.limiter.releaseMs = jsonFloat(*it, "releaseMs", 60.0f);
    }
    return mp;
}

json songAnalysisToJson(const SongAnalysisResult& r) {
    return {
        {"estimatedBpm", r.estimatedBpm},
        {"detectedKeyRoot", r.detectedKeyRoot},
        {"detectedIsMinor", r.detectedIsMinor},
        {"integratedLufs", r.integratedLufs},
        {"maxShortTermLufs", r.maxShortTermLufs},
        {"truePeakDb", r.truePeakDb},
        {"crestFactorDb", r.crestFactorDb},
        {"stereoCorrelation", r.stereoCorrelation},
        {"bandSubDb", r.bandSubDb},
        {"bandLowMidDb", r.bandLowMidDb},
        {"bandHighMidDb", r.bandHighMidDb},
        {"bandAirDb", r.bandAirDb},
        {"hum5060RatioDb", r.hum5060RatioDb},
        {"sibilanceRatioDb", r.sibilanceRatioDb},
        {"clippingSamples", r.clippingSamples},
        {"suggestedMasterPreset", r.suggestedMasterPreset},
        {"warnings", r.warnings}
    };
}

json telemetryToJson(const EngineTelemetry& t) {
    json tracks = json::array();
    for (uint32_t i = 0; i < t.activeTrackCount && i < kMaxTelemetryTracks; ++i) {
        const auto& m = t.trackMeters[i];
        tracks.push_back({
            {"trackId", m.trackId},
            {"peakL", m.peakL},
            {"peakR", m.peakR},
            {"rmsL", m.rmsL},
            {"rmsR", m.rmsR},
            {"gainReductionDb", m.gainReductionDb}
        });
    }

    json wave = json::array();
    for (size_t i = 0; i < kLiveWaveBins; ++i) {
        const size_t idx = (t.liveWaveWritePos + i) % kLiveWaveBins;
        wave.push_back({ t.liveWave[idx].minVal, t.liveWave[idx].maxVal });
    }

    return {
        {"playheadSamples", t.playheadSamples},
        {"sampleRate", t.sampleRate},
        {"bufferSizeFrames", t.bufferSizeFrames},
        {"isPlaying", t.isPlaying},
        {"isRecording", t.isRecording},
        {"isLooping", t.isLooping},
        {"loopStartSamples", t.loopStartSamples},
        {"loopEndSamples", t.loopEndSamples},
        {"recordedFrames", t.recordedFrames},
        {"masterPeakL", t.masterPeakL},
        {"masterPeakR", t.masterPeakR},
        {"masterRmsL", t.masterRmsL},
        {"masterRmsR", t.masterRmsR},
        {"masterMomentaryLufs", t.masterMomentaryLufs},
        {"masterShortTermLufs", t.masterShortTermLufs},
        {"masterTruePeakDb", t.masterTruePeakDb},
        {"masterLimiterGrDb", t.masterLimiterGrDb},
        {"masterClipping", t.masterClipping},
        {"inputPeakL", t.inputPeakL},
        {"inputPeakR", t.inputPeakR},
        {"inputClipping", t.inputClipping},
        {"deviceConnected", t.deviceConnected},
        {"audioCpuLoadPercent", t.audioCpuLoadPercent},
        {"estimatedLatencyMs", t.estimatedLatencyMs},
        {"xrunCount", t.xrunCount},
        {"trackMeters", tracks},
        {"liveWave", wave}
    };
}

} // namespace

LocalRpcServer::LocalRpcServer(AudioEngine& engine) : engine_(engine) {}

LocalRpcServer::~LocalRpcServer() {
    requestShutdown();
#ifdef _WIN32
    if (wsaStarted_) {
        WSACleanup();
        wsaStarted_ = false;
    }
#endif
}

bool LocalRpcServer::generateSessionToken(std::string& tokenOut, std::string& errorOut) {
    std::array<uint8_t, 32> bytes{};
#ifdef _WIN32
    const NTSTATUS status = BCryptGenRandom(
        nullptr,
        bytes.data(),
        static_cast<ULONG>(bytes.size()),
        BCRYPT_USE_SYSTEM_PREFERRED_RNG
    );
    if (status != 0) {
        errorOut = "BCryptGenRandom failed to generate session token.";
        return false;
    }
#else
    errorOut = "Unsupported OS for session token generation.";
    return false;
#endif
    static constexpr char kHex[] = "0123456789abcdef";
    tokenOut.clear();
    tokenOut.reserve(64);
    for (uint8_t b : bytes) {
        tokenOut.push_back(kHex[(b >> 4) & 0xF]);
        tokenOut.push_back(kHex[b & 0xF]);
    }
    return true;
}

bool LocalRpcServer::start(std::string& errorOut) {
#ifdef _WIN32
    if (!wsaStarted_) {
        WSADATA wsa{};
        if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
            errorOut = "WSAStartup failed.";
            return false;
        }
        wsaStarted_ = true;
    }

    if (!generateSessionToken(token_, errorOut)) {
        return false;
    }

    SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (s == INVALID_SOCKET) {
        errorOut = "Failed to create TCP listen socket.";
        return false;
    }

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons(0);

    if (bind(s, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == SOCKET_ERROR) {
        closesocket(s);
        errorOut = "Failed to bind loopback TCP socket.";
        return false;
    }

    int addrLen = sizeof(addr);
    if (getsockname(s, reinterpret_cast<sockaddr*>(&addr), &addrLen) == SOCKET_ERROR) {
        closesocket(s);
        errorOut = "getsockname failed.";
        return false;
    }

    if (listen(s, 16) == SOCKET_ERROR) {
        closesocket(s);
        errorOut = "listen failed.";
        return false;
    }

    port_ = ntohs(addr.sin_port);
    shutdownRequested_.store(false, std::memory_order_release);
    listenSocket_.store(static_cast<uintptr_t>(s), std::memory_order_release);
    return true;
#else
    errorOut = "Unsupported OS";
    return false;
#endif
}

void LocalRpcServer::requestShutdown() {
    shutdownRequested_.store(true, std::memory_order_release);
#ifdef _WIN32
    const uintptr_t prev = listenSocket_.exchange(static_cast<uintptr_t>(INVALID_SOCKET), std::memory_order_acq_rel);
    if (prev != static_cast<uintptr_t>(INVALID_SOCKET)) {
        closesocket(static_cast<SOCKET>(prev));
    }
#endif
}

void LocalRpcServer::runUntilShutdown() {
#ifdef _WIN32
    if (listenSocket_.load(std::memory_order_acquire) == static_cast<uintptr_t>(INVALID_SOCKET)) {
        return;
    }

    json ready = {
        {"ready", true},
        {"port", port_},
        {"token", token_},
        {"version", kEngineVersion}
    };
    std::cout << safeDump(ready) << std::endl;
    std::cout.flush();

    struct WorkerEntry {
        std::thread thread;
        std::shared_ptr<std::atomic<bool>> done;
    };
    std::vector<WorkerEntry> workers;

    auto reapFinished = [&]() {
        workers.erase(
            std::remove_if(
                workers.begin(),
                workers.end(),
                [](WorkerEntry& w) {
                    if (w.done && w.done->load(std::memory_order_acquire)) {
                        if (w.thread.joinable()) w.thread.join();
                        return true;
                    }
                    return false;
                }
            ),
            workers.end()
        );
    };

    int consecutiveAcceptErrors = 0;
    while (!shutdownRequested_.load(std::memory_order_acquire)) {
        const SOCKET ls = static_cast<SOCKET>(listenSocket_.load(std::memory_order_acquire));
        if (ls == INVALID_SOCKET) break;

        SOCKET client = accept(ls, nullptr, nullptr);
        if (client == INVALID_SOCKET) {
            if (shutdownRequested_.load(std::memory_order_acquire)) break;
            const int wsaErr = WSAGetLastError();
            if (wsaErr == WSAEINVAL || wsaErr == WSAENOTSOCK || wsaErr == WSAEINTR) {
                break;
            }
            if (++consecutiveAcceptErrors > 10) {
                std::this_thread::sleep_for(std::chrono::milliseconds(20));
            }
            continue;
        }
        consecutiveAcceptErrors = 0;

        // Disable Nagle algorithm for snappy low-latency loopback RPC
        BOOL noDelay = TRUE;
        setsockopt(client, IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<const char*>(&noDelay), sizeof(noDelay));

        reapFinished();

        {
            std::lock_guard<std::mutex> lock(clientsMutex_);
            if (shutdownRequested_.load(std::memory_order_acquire)) {
                closesocket(client);
                break;
            }
            activeClients_.insert(static_cast<uintptr_t>(client));
        }

        auto doneFlag = std::make_shared<std::atomic<bool>>(false);
        std::thread t([this, client, doneFlag]() {
            try {
                std::string buffer;
                size_t readOffset = 0;
                char chunk[4096];
                bool closeConn = false;

                while (!closeConn && !shutdownRequested_.load(std::memory_order_acquire)) {
                    fd_set readSet;
                    FD_ZERO(&readSet);
                    FD_SET(client, &readSet);
                    timeval tv{};
                    tv.tv_sec = 0;
                    tv.tv_usec = 25000; // 25 ms poll so shutdown wakes idle clients cleanly without cutting in-flight replies
                    const int ready = select(0, &readSet, nullptr, nullptr, &tv);
                    if (ready == 0) continue;
                    if (ready == SOCKET_ERROR) break;

                    const int recvd = recv(client, chunk, sizeof(chunk), 0);
                    if (recvd <= 0) break;

                    if (buffer.size() - readOffset + static_cast<size_t>(recvd) > kMaxRpcLineBytes) {
                        const std::string err = safeDump({
                            {"id", nullptr},
                            {"ok", false},
                            {"error", {{"code", "request_too_large"}, {"message", "RPC line exceeds 64 MiB limit."}}}
                        }) + "\n";
                        sendAll(client, err.data(), err.size());
                        break;
                    }
                    buffer.append(chunk, static_cast<size_t>(recvd));

                    size_t nl = std::string::npos;
                    while ((nl = buffer.find('\n', readOffset)) != std::string::npos) {
                        std::string line(buffer.data() + readOffset, nl - readOffset);
                        readOffset = nl + 1;
                        if (!line.empty() && line.back() == '\r') line.pop_back();
                        if (line.empty()) continue;

                        std::string reply = handleRequestLine(line);
                        reply.push_back('\n');
                        if (!sendAll(client, reply.data(), reply.size())) {
                            closeConn = true;
                            break;
                        }
                        if (shutdownRequested_.load(std::memory_order_acquire)) {
                            closeConn = true;
                            break;
                        }
                    }

                    // Compact buffer in O(N) amortized time
                    if (readOffset == buffer.size()) {
                        buffer.clear();
                        readOffset = 0;
                    } else if (readOffset > 65536u && readOffset * 2u >= buffer.size()) {
                        buffer.erase(0, readOffset);
                        readOffset = 0;
                    }
                }
            } catch (...) {
                // Never allow an exception to terminate the server process from a worker thread
            }

            {
                std::lock_guard<std::mutex> lock(clientsMutex_);
                activeClients_.erase(static_cast<uintptr_t>(client));
            }
            closesocket(client);
            doneFlag->store(true, std::memory_order_release);
        });
        workers.push_back(WorkerEntry{ std::move(t), std::move(doneFlag) });
    }

    // Workers exit cleanly after flushing any in-flight reply (or within <= 25 ms when idle).
    for (auto& w : workers) {
        if (w.thread.joinable()) w.thread.join();
    }
#endif
}

std::string LocalRpcServer::handleVocalRpc(const std::string& method, const std::string& paramsJson, const std::string& idJson) {
    const json id = json::parse(idJson);
    const json params = json::parse(paramsJson);
    auto okResp = [&](const json& res) {
        return safeDump(json({{"id", id}, {"ok", true}, {"result", res}}));
    };
    auto errResp = [&](const std::string& code, const std::string& msg) {
        return safeDump(json({{"id", id}, {"ok", false}, {"error", {{"code", code}, {"message", msg}}}}));
    };

    if (method == "vocal.analyzePitch") {
        const std::string sourceId = jsonStr(params, "sourceId");
        PitchAnalysisResult analysis;
        std::string err;
        if (!engine_.analyzeSourcePitch(sourceId, analysis, err)) {
            return errResp("pitch_analysis_error", err);
        }
        json notes = json::array();
        for (const auto& n : analysis.notes) {
            notes.push_back({
                {"id", n.id},
                {"startSample", n.startSample},
                {"endSample", n.endSample},
                {"meanMidiNote", n.meanMidiNote},
                {"pitchDriftCents", n.pitchDriftCents},
                {"vibratoRateHz", n.vibratoRateHz},
                {"vibratoDepthCents", n.vibratoDepthCents},
                {"confidence", n.confidence}
            });
        }
        json curve = json::array();
        const size_t step = std::max<size_t>(1, analysis.frames.size() / 600);
        for (size_t i = 0; i < analysis.frames.size(); i += step) {
            const auto& f = analysis.frames[i];
            curve.push_back({
                {"samplePos", f.samplePos},
                {"freqHz", f.freqHz},
                {"midiNote", f.midiNote},
                {"confidence", f.confidence},
                {"voiced", f.voiced}
            });
        }
        return okResp({
            {"sampleRate", analysis.sampleRate},
            {"detectedKeyRoot", analysis.detectedKeyRoot},
            {"detectedIsMinor", analysis.detectedIsMinor},
            {"notes", notes},
            {"pitchCurve", curve}
        });
    }
    if (method == "vocal.renderPitchCorrection") {
        const std::string sourceId = jsonStr(params, "sourceId");
        const std::string outputPath = jsonStr(params, "outputPath");
        const json cfgJ = (params.contains("config") && params["config"].is_object()) ? params["config"] : json::object();
        PitchCorrectionConfig cfg;
        cfg.keyRoot = jsonInt(cfgJ, "keyRoot", 0);
        cfg.scaleMask = static_cast<uint16_t>(jsonInt(cfgJ, "scaleMask", static_cast<int>(scale_masks::kChromatic)) & 0xFFFF);
        cfg.strength = jsonFloat(cfgJ, "strength", 0.55f);
        cfg.retuneSpeedMs = jsonFloat(cfgJ, "retuneSpeedMs", 55.0f);
        cfg.humanize = jsonFloat(cfgJ, "humanize", 0.35f);
        cfg.formantShiftSemitones = jsonFloat(cfgJ, "formantShiftSemitones", 0.0f);
        cfg.preserveFormants = jsonBool(cfgJ, "preserveFormants", true);
        cfg.vibratoScale = jsonFloat(cfgJ, "vibratoScale", 1.0f);
        if (cfgJ.contains("noteEdits") && cfgJ["noteEdits"].is_array()) {
            for (const auto& ej : cfgJ["noteEdits"]) {
                if (!ej.is_object()) continue;
                NoteEditOverride ed;
                ed.noteId = jsonU32(ej, "noteId", 0u);
                ed.pitchShiftSemitones = jsonFloat(ej, "pitchShiftSemitones", 0.0f);
                ed.fineCents = jsonFloat(ej, "fineCents", 0.0f);
                ed.vibratoDepthScale = jsonFloat(ej, "vibratoDepthScale", 1.0f);
                ed.formantShiftSemitones = jsonFloat(ej, "formantShiftSemitones", 0.0f);
                ed.bypass = jsonBool(ej, "bypass", false);
                cfg.noteEdits.push_back(ed);
            }
        }
        size_t framesOut = 0;
        std::string err;
        if (!engine_.renderPitchCorrectedWav(sourceId, outputPath, cfg, framesOut, err)) {
            return errResp("pitch_render_error", err);
        }
        return okResp({{"outputPath", outputPath}, {"frameCount", framesOut}});
    }
    if (method == "vocal.timeStretch") {
        const std::string sourceId = jsonStr(params, "sourceId");
        const std::string outputPath = jsonStr(params, "outputPath");
        const double ratio = jsonDouble(params, "stretchRatio", 1.0);
        const bool preservePitch = jsonBool(params, "preservePitch", true);
        size_t framesOut = 0;
        std::string err;
        if (!engine_.timeStretchWav(sourceId, outputPath, ratio, preservePitch, framesOut, err)) {
            return errResp("timestretch_error", err);
        }
        return okResp({{"outputPath", outputPath}, {"frameCount", framesOut}});
    }
    if (method == "vocal.alignToReference") {
        const std::string tgt = jsonStr(params, "targetSourceId");
        const std::string ref = jsonStr(params, "referenceSourceId");
        const std::string out = jsonStr(params, "outputPath");
        double shiftMs = 0.0;
        size_t framesOut = 0;
        std::string err;
        if (!engine_.alignSourceToReferenceWav(tgt, ref, out, shiftMs, framesOut, err)) {
            return errResp("align_error", err);
        }
        return okResp({{"outputPath", out}, {"frameCount", framesOut}, {"estimatedShiftMs", shiftMs}});
    }
    if (method == "vocal.generateHarmony") {
        const std::string sourceId = jsonStr(params, "sourceId");
        const std::string outputPath = jsonStr(params, "outputPath");
        const std::string mode = jsonStr(params, "mode", "harmony");
        const float spread = jsonFloat(params, "spread", 0.85f);
        const float humanize = jsonFloat(params, "humanize", 0.6f);
        const int choirCount = jsonInt(params, "choirCount", 6);
        const int keyRoot = jsonInt(params, "keyRoot", 0);
        const uint16_t scaleMask = static_cast<uint16_t>(jsonInt(params, "scaleMask", static_cast<int>(scale_masks::kMajor)) & 0xFFFF);
        std::vector<HarmonyVoiceConfig> voices;
        if (params.contains("voices") && params["voices"].is_array()) {
            for (const auto& vj : params["voices"]) {
                if (!vj.is_object()) continue;
                HarmonyVoiceConfig hv;
                hv.intervalSemitones = jsonInt(vj, "intervalSemitones", 4);
                hv.scaleAware = jsonBool(vj, "scaleAware", true);
                hv.keyRoot = jsonInt(vj, "keyRoot", keyRoot);
                hv.scaleMask = static_cast<uint16_t>(jsonInt(vj, "scaleMask", static_cast<int>(scaleMask)) & 0xFFFF);
                hv.gainDb = jsonFloat(vj, "gainDb", -4.0f);
                hv.pan = jsonFloat(vj, "pan", 0.0f);
                hv.timingOffsetMs = jsonFloat(vj, "timingOffsetMs", 12.0f);
                hv.detuneCents = jsonFloat(vj, "detuneCents", 6.0f);
                hv.formantShiftSemitones = jsonFloat(vj, "formantShiftSemitones", 0.35f);
                voices.push_back(hv);
            }
        }
        size_t framesOut = 0;
        std::string err;
        if (!engine_.generateHarmonyWav(sourceId, outputPath, mode, voices, spread, humanize, choirCount, framesOut, err)) {
            return errResp("harmony_error", err);
        }
        return okResp({{"outputPath", outputPath}, {"frameCount", framesOut}});
    }
    if (method == "vocal.generateWarmupWav") {
        WarmupConfig cfg;
        cfg.rootMidi = jsonInt(params, "rootMidi", 60);
        cfg.pattern = jsonStr(params, "pattern", "five_tone");
        cfg.tempoBpm = jsonDouble(params, "tempoBpm", 100.0);
        cfg.sampleRate = jsonU32(params, "sampleRate", 48000u);
        const std::string outputPath = jsonStr(params, "outputPath");
        size_t framesOut = 0;
        std::string err;
        if (!engine_.generateWarmupWav(cfg, outputPath, framesOut, err)) {
            return errResp("warmup_error", err);
        }
        return okResp({{"outputPath", outputPath}, {"frameCount", framesOut}});
    }
    return errResp("unknown_method", "Unknown vocal RPC method: " + method);
}

std::string LocalRpcServer::handleMasteringAndAnalysisRpc(
    const std::string& method,
    const std::string& paramsJson,
    const std::string& idJson
) {
    const json id = json::parse(idJson);
    const json params = json::parse(paramsJson);
    auto okResp = [&](const json& res) {
        return safeDump(json({{"id", id}, {"ok", true}, {"result", res}}));
    };
    auto errResp = [&](const std::string& code, const std::string& msg) {
        return safeDump(json({{"id", id}, {"ok", false}, {"error", {{"code", code}, {"message", msg}}}}));
    };

    if (method == "audio.analyzeSong") {
        const std::string sourceId = jsonStr(params, "sourceId");
        SongAnalysisResult res;
        std::string err;
        if (!engine_.analyzeSongSource(sourceId, res, err)) {
            return errResp("song_analysis_error", err);
        }
        return okResp(songAnalysisToJson(res));
    }
    if (method == "audio.measureMixLoudness") {
        SongAnalysisResult res;
        std::string err;
        if (!engine_.measureMixLoudness(res, err)) {
            return errResp("mix_measure_error", err);
        }
        return okResp(songAnalysisToJson(res));
    }
    if (method == "audio.exportMastered") {
        ExportWavRequest er;
        er.outputPath = jsonStr(params, "outputPath");
        er.sampleRate = jsonU32(params, "sampleRate", 48000u);
        er.bitDepth = parseBitDepth(jsonInt(params, "bitDepth", 24));
        er.channels = jsonU32(params, "channels", 2u);
        er.applyDither = jsonBool(params, "applyDither", true);
        er.startSample = jsonI64(params, "startSample", 0);
        er.endSample = jsonI64(params, "endSample", -1);
        er.targetLufs = jsonFloat(params, "targetLufs", 0.0f);
        er.ceilingDb = jsonFloat(params, "ceilingDb", -1.0f);

        const auto res = engine_.exportWav(er, nullptr);
        if (!res.ok) return errResp("export_error", res.errorMessage);
        return okResp({
            {"outputPath", res.outputPath},
            {"framesExported", res.framesExported},
            {"durationSeconds", res.durationSeconds}
        });
    }
    if (method == "audio.enhanceVocal") {
        const std::string inputPath = jsonStr(params, "inputPath");
        const std::string outputPath = jsonStr(params, "outputPath");
        VocalEnhanceConfig cfg;
        cfg.strength = jsonFloat(params, "strength", 0.72f);
        cfg.cleanStrength = jsonFloat(params, "cleanStrength", 0.55f);
        cfg.targetActiveRmsDb = jsonFloat(params, "targetActiveRmsDb", -18.0f);
        cfg.ceilingDb = jsonFloat(params, "ceilingDb", -1.5f);
        cfg.autoLevel = jsonBool(params, "autoLevel", true);
        cfg.restoreAir = jsonBool(params, "restoreAir", true);
        cfg.compress = jsonBool(params, "compress", true);
        cfg.deMud = jsonBool(params, "deMud", true);
        std::string err;
        const auto res = engine_.enhanceVocalWavFile(inputPath, outputPath, cfg, err);
        if (!res.ok) return errResp("enhance_error", err);
        return okResp({
            {"outputPath", outputPath},
            {"frameCount", res.enhancedBuffer.frameCount},
            {"sampleRate", res.enhancedBuffer.sampleRate},
            {"inputPeakDb", res.inputPeakDb},
            {"outputPeakDb", res.outputPeakDb},
            {"inputRmsDb", res.inputRmsDb},
            {"outputRmsDb", res.outputRmsDb},
            {"inputActiveRmsDb", res.inputActiveRmsDb},
            {"outputActiveRmsDb", res.outputActiveRmsDb},
            {"detectedBandwidthHz", res.detectedBandwidthHz},
            {"outputBandwidthHz", res.outputBandwidthHz},
            {"inputMudRatio", res.inputMudRatio},
            {"outputMudRatio", res.outputMudRatio},
            {"inputAirRatio", res.inputAirRatio},
            {"outputAirRatio", res.outputAirRatio},
            {"appliedGainDb", res.appliedGainDb},
            {"appliedMudCutDb", res.appliedMudCutDb},
            {"appliedPresenceBoostDb", res.appliedPresenceBoostDb},
            {"snrImprovementDb", res.snrImprovementDb},
            {"suggestedGateThresholdDb", res.suggestedGateThresholdDb},
            {"suggestedCompThresholdDb", res.suggestedCompThresholdDb},
            {"suggestedDeEsserThresholdDb", res.suggestedDeEsserThresholdDb}
        });
    }
    return errResp("unknown_method", "Unknown RPC method: " + method);
}

std::string LocalRpcServer::handleMidiAndBatchRpc(
    const std::string& method,
    const std::string& paramsJson,
    const std::string& idJson
) {
    const json id = json::parse(idJson);
    const json params = json::parse(paramsJson);
    auto okResp = [&](const json& res) {
        return safeDump(json({{"id", id}, {"ok", true}, {"result", res}}));
    };
    auto errResp = [&](const std::string& code, const std::string& msg) {
        return safeDump(json({{"id", id}, {"ok", false}, {"error", {{"code", code}, {"message", msg}}}}));
    };

    if (method == "midi.extractFromSource") {
        const std::string sourceId = jsonStr(params, "sourceId");
        const std::string outputMidiPath = jsonStr(params, "outputMidiPath");
        const double tempoBpm = jsonDouble(params, "tempoBpm", 120.0);
        std::vector<MidiNoteEvent> notes;
        std::string err;
        if (!engine_.extractMidiFromSource(sourceId, outputMidiPath, tempoBpm, notes, err)) {
            return errResp("midi_extract_error", err);
        }
        json arr = json::array();
        for (const auto& n : notes) {
            arr.push_back({
                {"noteNumber", n.noteNumber},
                {"velocity", n.velocity},
                {"startSec", n.startSec},
                {"durationSec", n.durationSec}
            });
        }
        return okResp({{"outputMidiPath", outputMidiPath}, {"notes", arr}});
    }
    if (method == "midi.renderToWav") {
        const std::string instrument = jsonStr(params, "instrument", "piano");
        const uint32_t sr = jsonU32(params, "sampleRate", 48000u);
        const std::string outputPath = jsonStr(params, "outputPath");
        std::vector<MidiNoteEvent> notes;
        if (params.contains("notes") && params["notes"].is_array()) {
            for (const auto& nj : params["notes"]) {
                if (!nj.is_object()) continue;
                MidiNoteEvent ev;
                ev.noteNumber = jsonInt(nj, "noteNumber", 60);
                ev.velocity = jsonInt(nj, "velocity", 100);
                ev.startSec = jsonDouble(nj, "startSec", 0.0);
                ev.durationSec = jsonDouble(nj, "durationSec", 0.5);
                notes.push_back(ev);
            }
        }
        size_t framesOut = 0;
        std::string err;
        if (!engine_.renderMidiToWav(notes, instrument, sr, outputPath, framesOut, err)) {
            return errResp("midi_render_error", err);
        }
        return okResp({{"outputPath", outputPath}, {"frameCount", framesOut}});
    }
    if (method == "audio.batchExportStems") {
        const std::string outputDir = jsonStr(params, "outputDir");
        const uint32_t sr = jsonU32(params, "sampleRate", 48000u);
        const BitDepth bd = parseBitDepth(jsonInt(params, "bitDepth", 24));
        const float targetLufs = jsonFloat(params, "targetLufs", 0.0f);
        std::vector<std::string> files;
        std::string err;
        if (!engine_.batchExportStems(outputDir, sr, bd, targetLufs, files, err)) {
            return errResp("batch_export_error", err);
        }
        return okResp({{"outputDir", outputDir}, {"exportedFiles", files}});
    }
    return errResp("unknown_method", "Unknown MIDI/batch RPC method: " + method);
}

std::string LocalRpcServer::handleRequestLine(const std::string& line) {
    json id = nullptr;
    auto okResp = [&](const json& res) {
        return safeDump(json({{"id", id}, {"ok", true}, {"result", res}}));
    };
    auto errResp = [&](const std::string& code, const std::string& msg) {
        return safeDump(json({{"id", id}, {"ok", false}, {"error", {{"code", code}, {"message", msg}}}}));
    };

    try {
        json req;
        try {
            req = json::parse(line);
        } catch (const std::exception& e) {
            return errResp("parse_error", e.what());
        }

        if (!req.is_object()) {
            return errResp("invalid_request", "RPC request must be a JSON object.");
        }

        if (auto it = req.find("id"); it != req.end()) {
            id = *it;
        }

        const std::string tok = jsonStr(req, "token");
        if (token_.empty() || !constantTimeEquals(tok, token_)) {
            return errResp("unauthorized", "Invalid session token");
        }

        const std::string method = jsonStr(req, "method");
        if (method.empty()) {
            return errResp("invalid_request", "Missing or invalid RPC method.");
        }

        const json params = (req.contains("params") && req["params"].is_object()) ? req["params"] : json::object();

        if (method == "engine.ping") {
            return okResp({{"pong", true}, {"version", kEngineVersion}});
        }
        if (method == "engine.shutdown") {
            // Note: do NOT shut down the caller's socket before returning reply; requestShutdown
            // sets shutdownRequested_ and closes listenSocket_ — reply is sent right after we return.
            shutdownRequested_.store(true, std::memory_order_release);
#ifdef _WIN32
            const uintptr_t prev = listenSocket_.exchange(static_cast<uintptr_t>(INVALID_SOCKET), std::memory_order_acq_rel);
            if (prev != static_cast<uintptr_t>(INVALID_SOCKET)) {
                closesocket(static_cast<SOCKET>(prev));
            }
#endif
            return okResp({{"shuttingDown", true}});
        }
        if (method == "telemetry.get") {
            return okResp(telemetryToJson(engine_.getTelemetry()));
        }
        if (method == "device.list") {
            const AudioApi api = parseApi(jsonStr(params, "api", "wasapi_shared"));
            const auto res = engine_.listDevices(api);
            json inputs = json::array();
            for (const auto& d : res.inputs) {
                inputs.push_back({{"id", d.id}, {"name", d.name}, {"api", apiToString(d.api)}, {"isDefault", d.isDefault}, {"maxChannels", d.maxChannels}, {"nativeSampleRate", d.nativeSampleRate}});
            }
            json outputs = json::array();
            for (const auto& d : res.outputs) {
                outputs.push_back({{"id", d.id}, {"name", d.name}, {"api", apiToString(d.api)}, {"isDefault", d.isDefault}, {"maxChannels", d.maxChannels}, {"nativeSampleRate", d.nativeSampleRate}});
            }
            json asio = json::array();
            for (const auto& a : res.asioDrivers) {
                asio.push_back({{"name", a.name}, {"clsid", a.clsid}});
            }
            return okResp({
                {"inputs", inputs},
                {"outputs", outputs},
                {"asioDrivers", asio},
                {"asioSdkBound", res.asioSdkBound},
                {"note", res.note}
            });
        }
        if (method == "device.configure" || method == "device.test") {
            AudioDeviceConfig cfg;
            cfg.api = parseApi(jsonStr(params, "api", "wasapi_shared"));
            cfg.inputDeviceId = jsonStr(params, "inputDeviceId");
            cfg.outputDeviceId = jsonStr(params, "outputDeviceId");
            cfg.sampleRate = jsonU32(params, "sampleRate", 48000u);
            cfg.bufferSizeFrames = jsonU32(params, "bufferSizeFrames", 256u);
            cfg.inputChannels = jsonU32(params, "inputChannels", 1u);
            cfg.outputChannels = jsonU32(params, "outputChannels", 2u);
            cfg.inputChannelIndex = jsonU32(params, "inputChannelIndex", 0u);
            cfg.enableInput = jsonBool(params, "enableInput", true);

            if (method == "device.configure") {
                std::string err;
                if (!engine_.configureDevice(cfg, err)) {
                    return errResp("device_error", err);
                }
                const auto active = engine_.activeDeviceConfig();
                return okResp({
                    {"configured", true},
                    {"sampleRate", active.sampleRate},
                    {"bufferSizeFrames", active.bufferSizeFrames},
                    {"captureNativeSampleRate", active.captureNativeSampleRate},
                    {"playbackNativeSampleRate", active.playbackNativeSampleRate},
                    {"latencyMs", engine_.getTelemetry().estimatedLatencyMs}
                });
            } else {
                const auto tr = engine_.testDevice(cfg);
                return okResp({
                    {"ok", tr.ok},
                    {"api", apiToString(tr.api)},
                    {"sampleRate", tr.sampleRate},
                    {"bufferSizeFrames", tr.bufferSizeFrames},
                    {"measuredLatencyMs", tr.measuredLatencyMs},
                    {"avgCallbackIntervalMs", tr.avgCallbackIntervalMs},
                    {"maxJitterMs", tr.maxJitterMs},
                    {"callbacksObserved", tr.callbacksObserved},
                    {"xrunsObserved", tr.xrunsObserved},
                    {"recommendation", tr.recommendation},
                    {"errorMessage", tr.errorMessage}
                });
            }
        }
        if (method == "transport.play") {
            engine_.play();
            return okResp({{"isPlaying", true}});
        }
        if (method == "transport.pause") {
            engine_.pause();
            return okResp({{"isPlaying", false}});
        }
        if (method == "transport.stop") {
            engine_.stop();
            return okResp({{"isPlaying", false}, {"playheadSamples", 0}});
        }
        if (method == "transport.seek") {
            const int64_t sought = engine_.seek(jsonI64(params, "samplePos", 0));
            return okResp({{"playheadSamples", sought}});
        }
        if (method == "transport.setLoop") {
            engine_.setLoop(
                jsonBool(params, "enabled", false),
                jsonI64(params, "startSamples", 0),
                jsonI64(params, "endSamples", 0)
            );
            return okResp({{"updated", true}});
        }
        if (method == "transport.setMetronome") {
            engine_.setMetronome(
                jsonBool(params, "enabled", false),
                jsonFloat(params, "volumeDb", -6.0f),
                jsonDouble(params, "tempoBpm", 120.0)
            );
            return okResp({{"updated", true}});
        }
        if (method == "record.start") {
            const std::string wavPath = jsonStr(params, "outputPath");
            const uint64_t trackId = jsonU64(params, "trackId", 0u);
            std::string err;
            if (!engine_.startRecording(wavPath, trackId, err)) {
                return errResp("record_error", err);
            }
            return okResp({
                {"recording", true},
                {"outputPath", wavPath},
                {"recordStartSample", engine_.recordStartSample()},
                {"sampleRate", engine_.sampleRate()}
            });
        }
        if (method == "record.stop") {
            const bool loadSource = jsonBool(params, "loadIntoSourceCache", true);
            const std::string newSourceId = jsonStr(params, "sourceId");
            const auto res = engine_.stopRecording(loadSource, newSourceId);
            if (!res.ok) return errResp("record_stop_error", res.errorMessage);
            return okResp({
                {"filePath", res.filePath},
                {"framesWritten", res.framesWritten},
                {"droppedFrames", res.droppedFrames}
            });
        }
        if (method == "audio.loadSource") {
            const std::string sourceId = jsonStr(params, "sourceId");
            const std::string filePath = jsonStr(params, "filePath");
            std::string err;
            size_t frames = 0;
            uint32_t origRate = 0;
            if (!engine_.loadSource(sourceId, filePath, err, frames, origRate)) {
                return errResp("load_source_error", err);
            }
            return okResp({{"sourceId", sourceId}, {"frameCount", frames}, {"originalSampleRate", origRate}});
        }
        if (method == "audio.getPeaks") {
            const std::string sourceId = jsonStr(params, "sourceId");
            const int64_t startSample = jsonI64(params, "startSample", 0);
            const int64_t endSample = jsonI64(params, "endSample", -1);
            const uint32_t numBins = std::min(jsonU32(params, "numBins", 512u), kMaxPeakBins);
            std::vector<PeakPair> peaks;
            if (!engine_.getPeaks(sourceId, startSample, endSample, numBins, peaks)) {
                return errResp("source_not_found", "Source not loaded: " + sourceId);
            }
            json arr = json::array();
            for (const auto& p : peaks) {
                arr.push_back({ p.min, p.max });
            }
            return okResp({{"peaks", arr}});
        }
        if (method == "project.syncGraph") {
            const uint32_t sr = jsonU32(params, "sampleRate", 48000u);
            const double bpm = jsonDouble(params, "tempoBpm", 120.0);
            const bool metroOn = jsonBool(params, "metronomeEnabled", false);
            const float metroDb = jsonFloat(params, "metronomeVolumeDb", -6.0f);
            const bool loopOn = jsonBool(params, "loopEnabled", false);
            const int64_t loopStart = jsonI64(params, "loopStartSamples", 0);
            const int64_t loopEnd = jsonI64(params, "loopEndSamples", 0);
            const float masterDb = jsonFloat(params, "masterVolumeDb", 0.0f);
            const bool refAudition = jsonBool(params, "referenceAuditionActive", false);
            const MasteringParams mastering = (params.contains("mastering") && params["mastering"].is_object())
                ? parseMasteringJson(params["mastering"])
                : MasteringParams{};

            std::vector<TrackState> tracks;
            if (params.contains("tracks") && params["tracks"].is_array()) {
                for (const auto& tj : params["tracks"]) {
                    if (!tj.is_object()) continue;
                    TrackState t;
                    t.id = jsonU64(tj, "id", 0u);
                    t.name = jsonStr(tj, "name");
                    t.volumeDb = jsonFloat(tj, "volumeDb", 0.0f);
                    t.pan = jsonFloat(tj, "pan", 0.0f);
                    t.mute = jsonBool(tj, "mute", false);
                    t.solo = jsonBool(tj, "solo", false);
                    t.armed = jsonBool(tj, "armed", false);
                    t.monitorInput = jsonBool(tj, "monitorInput", false);
                    t.monitorProcessed = jsonBool(tj, "monitorProcessed", false);
                    t.isReference = jsonBool(tj, "isReference", false);
                    t.inputGainDb = jsonFloat(tj, "inputGainDb", 0.0f);
                    t.sendReverb = jsonFloat(tj, "sendReverb", 0.0f);
                    t.sendDelay = jsonFloat(tj, "sendDelay", 0.0f);
                    if (tj.contains("automation") && tj["automation"].is_array()) {
                        for (const auto& aj : tj["automation"]) {
                            if (!aj.is_object()) continue;
                            AutomationLane lane;
                            lane.param = jsonStr(aj, "param");
                            if (aj.contains("points") && aj["points"].is_array()) {
                                for (const auto& pj : aj["points"]) {
                                    if (!pj.is_object()) continue;
                                    AutomationPoint pt;
                                    pt.samplePos = jsonI64(pj, "samplePos", 0);
                                    pt.value = jsonFloat(pj, "value", 0.0f);
                                    lane.points.push_back(pt);
                                }
                            }
                            t.automation.push_back(std::move(lane));
                        }
                    }
                    if (tj.contains("effects") && tj["effects"].is_object()) {
                        const auto& ej = tj["effects"];
                        t.effects.bypassAll = jsonBool(ej, "bypassAll", false);
                        if (auto it = ej.find("gate"); it != ej.end() && it->is_object()) {
                            t.effects.gate.enabled = jsonBool(*it, "enabled", false);
                            t.effects.gate.thresholdDb = jsonFloat(*it, "thresholdDb", -48.0f);
                            t.effects.gate.attackMs = jsonFloat(*it, "attackMs", 2.0f);
                            t.effects.gate.holdMs = jsonFloat(*it, "holdMs", 60.0f);
                            t.effects.gate.releaseMs = jsonFloat(*it, "releaseMs", 140.0f);
                            t.effects.gate.rangeDb = jsonFloat(*it, "rangeDb", -36.0f);
                        }
                        if (auto it = ej.find("eq"); it != ej.end() && it->is_object()) {
                            t.effects.eq = parseEqJson(*it);
                        }
                        if (auto it = ej.find("deEsser"); it != ej.end() && it->is_object()) {
                            t.effects.deEsser.enabled = jsonBool(*it, "enabled", false);
                            t.effects.deEsser.freqHz = jsonFloat(*it, "freqHz", 6500.0f);
                            t.effects.deEsser.q = jsonFloat(*it, "q", 2.2f);
                            t.effects.deEsser.thresholdDb = jsonFloat(*it, "thresholdDb", -22.0f);
                            t.effects.deEsser.maxReductionDb = jsonFloat(*it, "maxReductionDb", 8.0f);
                        }
                        if (auto it = ej.find("compressor"); it != ej.end() && it->is_object()) {
                            t.effects.compressor.enabled = jsonBool(*it, "enabled", false);
                            t.effects.compressor.thresholdDb = jsonFloat(*it, "thresholdDb", -18.0f);
                            t.effects.compressor.ratio = jsonFloat(*it, "ratio", 3.2f);
                            t.effects.compressor.attackMs = jsonFloat(*it, "attackMs", 8.0f);
                            t.effects.compressor.releaseMs = jsonFloat(*it, "releaseMs", 95.0f);
                            t.effects.compressor.kneeDb = jsonFloat(*it, "kneeDb", 4.0f);
                            t.effects.compressor.makeupGainDb = jsonFloat(*it, "makeupGainDb", 2.5f);
                            t.effects.compressor.wetDryMix = jsonFloat(*it, "wetDryMix", 1.0f);
                        }
                        if (auto it = ej.find("saturation"); it != ej.end() && it->is_object()) {
                            t.effects.saturation.enabled = jsonBool(*it, "enabled", false);
                            t.effects.saturation.driveDb = jsonFloat(*it, "driveDb", 3.0f);
                            t.effects.saturation.warmth = jsonFloat(*it, "warmth", 0.3f);
                            t.effects.saturation.toneHz = jsonFloat(*it, "toneHz", 14000.0f);
                            t.effects.saturation.wetDryMix = jsonFloat(*it, "wetDryMix", 0.45f);
                        }
                        if (auto it = ej.find("delay"); it != ej.end() && it->is_object()) {
                            t.effects.delay.enabled = jsonBool(*it, "enabled", false);
                            t.effects.delay.delayMsL = jsonFloat(*it, "delayMsL", 240.0f);
                            t.effects.delay.delayMsR = jsonFloat(*it, "delayMsR", 360.0f);
                            t.effects.delay.pingPong = jsonBool(*it, "pingPong", true);
                            t.effects.delay.feedback = jsonFloat(*it, "feedback", 0.25f);
                            t.effects.delay.lowCutHz = jsonFloat(*it, "lowCutHz", 250.0f);
                            t.effects.delay.highCutHz = jsonFloat(*it, "highCutHz", 5500.0f);
                            t.effects.delay.wetDryMix = jsonFloat(*it, "wetDryMix", 0.16f);
                        }
                        if (auto it = ej.find("reverb"); it != ej.end() && it->is_object()) {
                            t.effects.reverb.enabled = jsonBool(*it, "enabled", false);
                            t.effects.reverb.roomSize = jsonFloat(*it, "roomSize", 0.55f);
                            t.effects.reverb.damping = jsonFloat(*it, "damping", 0.45f);
                            t.effects.reverb.preDelayMs = jsonFloat(*it, "preDelayMs", 22.0f);
                            t.effects.reverb.lowCutHz = jsonFloat(*it, "lowCutHz", 180.0f);
                            t.effects.reverb.width = jsonFloat(*it, "width", 0.85f);
                            t.effects.reverb.wetDryMix = jsonFloat(*it, "wetDryMix", 0.20f);
                        }
                    }
                    if (tj.contains("clips") && tj["clips"].is_array()) {
                        for (const auto& cj : tj["clips"]) {
                            if (!cj.is_object()) continue;
                            AudioClip c;
                            c.id = jsonU64(cj, "id", 0u);
                            c.sourceId = jsonStr(cj, "sourceId");
                            c.sourceOffsetSamples = jsonI64(cj, "sourceOffsetSamples", 0);
                            c.timelineStartSamples = jsonI64(cj, "timelineStartSamples", 0);
                            c.durationSamples = jsonI64(cj, "durationSamples", 0);
                            c.gainDb = jsonFloat(cj, "gainDb", 0.0f);
                            c.fadeInSamples = jsonI64(cj, "fadeInSamples", 0);
                            c.fadeOutSamples = jsonI64(cj, "fadeOutSamples", 0);
                            c.fadeCurve = (jsonStr(cj, "fadeCurve", "equal_power") == "linear")
                                ? ClipFadeCurve::Linear
                                : ClipFadeCurve::EqualPower;
                            c.muted = jsonBool(cj, "muted", false);
                            t.clips.push_back(std::move(c));
                        }
                    }
                    tracks.push_back(std::move(t));
                }
            }

            engine_.updateProjectGraph(
                sr,
                bpm,
                metroOn,
                metroDb,
                loopOn,
                loopStart,
                loopEnd,
                masterDb,
                std::move(tracks),
                mastering,
                refAudition
            );
            return okResp({{"synced", true}});
        }
        if (method == "audio.analyzeSong" || method == "audio.measureMixLoudness" || method == "audio.exportMastered" || method == "audio.enhanceVocal") {
            return handleMasteringAndAnalysisRpc(method, safeDump(params), safeDump(id));
        }
        if (method == "audio.exportWav") {
            ExportWavRequest er;
            er.outputPath = jsonStr(params, "outputPath");
            er.sampleRate = jsonU32(params, "sampleRate", 48000u);
            er.bitDepth = parseBitDepth(jsonInt(params, "bitDepth", 24));
            er.channels = jsonU32(params, "channels", 2u);
            er.applyDither = jsonBool(params, "applyDither", true);
            er.startSample = jsonI64(params, "startSample", 0);
            er.endSample = jsonI64(params, "endSample", -1);
            er.honorReferenceAudition = jsonBool(params, "honorReferenceAudition", false);

            const auto res = engine_.exportWav(er, nullptr);
            if (!res.ok) return errResp("export_error", res.errorMessage);
            return okResp({
                {"outputPath", res.outputPath},
                {"framesExported", res.framesExported},
                {"durationSeconds", res.durationSeconds}
            });
        }
        if (method == "audio.analyzeClipMetrics") {
            const std::string sourceId = jsonStr(params, "sourceId");
            const int64_t startSample = jsonI64(params, "startSample", 0);
            const int64_t endSample = jsonI64(params, "endSample", -1);
            ClipAnalysisMetrics m;
            if (!engine_.analyzeClipMetrics(sourceId, startSample, endSample, m)) {
                return errResp("source_not_found", "Source not loaded: " + sourceId);
            }
            return okResp({
                {"peakDb", m.peakDb},
                {"rmsDb", m.rmsDb},
                {"activeRmsDb", m.activeRmsDb},
                {"clippingSamples", m.clippingSamples},
                {"noiseFloorDb", m.estimatedNoiseFloorDb},
                {"silenceRatio", m.silenceRatio},
                {"detectedBandwidthHz", m.detectedBandwidthHz},
                {"mudEnergyRatio", m.mudEnergyRatio},
                {"presenceEnergyRatio", m.presenceEnergyRatio},
                {"airEnergyRatio", m.airEnergyRatio}
            });
        }
        if (method == "audio.denoiseWav") {
            const std::string inputPath = jsonStr(params, "inputPath");
            const std::string outputPath = jsonStr(params, "outputPath");
            const int64_t noiseStart = jsonI64(params, "noiseStartSample", 0);
            const int64_t noiseEnd = jsonI64(params, "noiseEndSample", 0);
            const float strength = jsonFloat(params, "strength", 0.65f);
            const float floorDb = jsonFloat(params, "floorDb", -24.0f);
            const bool autoProfile = jsonBool(params, "autoProfile", false);
            std::string err;
            const auto res = engine_.denoiseWavFile(inputPath, outputPath, noiseStart, noiseEnd, strength, floorDb, err, autoProfile);
            if (!res.ok) return errResp("denoise_error", err);
            return okResp({
                {"outputPath", outputPath},
                {"frameCount", res.cleanedBuffer.frameCount},
                {"inputNoiseFloorDb", res.estimatedInputNoiseFloorDb},
                {"outputNoiseFloorDb", res.estimatedOutputNoiseFloorDb},
                {"snrImprovementDb", res.estimatedSnrImprovementDb}
            });
        }
        if (method.rfind("vocal.", 0) == 0) {
            return handleVocalRpc(method, safeDump(params), safeDump(id));
        }
        if (method.rfind("midi.", 0) == 0 || method == "audio.batchExportStems") {
            return handleMidiAndBatchRpc(method, safeDump(params), safeDump(id));
        }
        return errResp("unknown_method", "Unknown RPC method: " + method);
    } catch (const std::exception& e) {
        return errResp("internal_error", e.what());
    } catch (...) {
        return errResp("internal_error", "Unknown internal error.");
    }
}

} // namespace vb
