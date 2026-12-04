#pragma once

#include "vb/timeline/AudioEngine.h"

#include <atomic>
#include <cstdint>
#include <string>
#include <thread>

namespace vb {

/**
 * Authenticated local loopback TCP JSON-RPC server (127.0.0.1:0).
 * Prints readiness line {"ready":true,"port":...,"token":"...","version":"0.1.0"} on stdout.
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
    std::string generateSessionToken();

    AudioEngine& engine_;
    uint16_t port_ = 0;
    std::string token_;
    std::atomic<bool> shutdownRequested_{false};
    uintptr_t listenSocket_ = ~uintptr_t{0};
};

} // namespace vb
