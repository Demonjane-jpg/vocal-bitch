#pragma once

#include "vb/timeline/AudioEngine.h"

#include <atomic>
#include <cstdint>
#include <mutex>
#include <string>
#include <unordered_set>

namespace vb {

/**
 * Authenticated local loopback TCP JSON-RPC server (127.0.0.1:0).
 * Prints readiness line {"ready":true,"port":...,"token":"...","version":"1.0.0"} on stdout.
 */
class LocalRpcServer {
public:
    explicit LocalRpcServer(AudioEngine& engine);
    ~LocalRpcServer();

    LocalRpcServer(const LocalRpcServer&) = delete;
    LocalRpcServer& operator=(const LocalRpcServer&) = delete;

    bool start(std::string& errorOut);
    void runUntilShutdown();
    void requestShutdown();

    uint16_t port() const noexcept { return port_; }
    const std::string& token() const noexcept { return token_; }

private:
    std::string handleRequestLine(const std::string& line);
    std::string handleVocalRpc(const std::string& method, const std::string& paramsJson, const std::string& idJson);
    std::string handleMasteringAndAnalysisRpc(const std::string& method, const std::string& paramsJson, const std::string& idJson);
    std::string handleMidiAndBatchRpc(const std::string& method, const std::string& paramsJson, const std::string& idJson);
    bool generateSessionToken(std::string& tokenOut, std::string& errorOut);

    AudioEngine& engine_;
    uint16_t port_ = 0;
    std::string token_;
    bool wsaStarted_ = false;
    std::atomic<bool> shutdownRequested_{false};
    std::atomic<uintptr_t> listenSocket_{~uintptr_t{0}};
    std::mutex clientsMutex_;
    std::unordered_set<uintptr_t> activeClients_;
};

} // namespace vb
