#include "vb/ipc/LocalRpcServer.h"
#include "vb/timeline/AudioEngine.h"

#include <atomic>
#include <csignal>
#include <exception>
#include <iostream>
#include <string>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif

namespace {

std::atomic<vb::LocalRpcServer*> gActiveServer{nullptr};

void triggerGracefulShutdown() noexcept {
    if (auto* srv = gActiveServer.load(std::memory_order_acquire)) {
        srv->requestShutdown();
    }
}

#ifdef _WIN32
BOOL WINAPI consoleCtrlHandler(DWORD ctrlType) {
    switch (ctrlType) {
        case CTRL_C_EVENT:
        case CTRL_BREAK_EVENT:
        case CTRL_CLOSE_EVENT:
        case CTRL_LOGOFF_EVENT:
        case CTRL_SHUTDOWN_EVENT:
            triggerGracefulShutdown();
            return TRUE;
        default:
            return FALSE;
    }
}
#else
void posixSignalHandler(int) {
    triggerGracefulShutdown();
}
#endif

} // namespace

int main() {
    try {
        vb::AudioEngine engine;
        vb::LocalRpcServer server(engine);

        std::string err;
        if (!server.start(err)) {
            std::cerr << "vb-engine startup failed: " << err << std::endl;
            return 1;
        }

        gActiveServer.store(&server, std::memory_order_release);
#ifdef _WIN32
        SetConsoleCtrlHandler(consoleCtrlHandler, TRUE);
#else
        std::signal(SIGINT, posixSignalHandler);
        std::signal(SIGTERM, posixSignalHandler);
#endif

        server.runUntilShutdown();

        gActiveServer.store(nullptr, std::memory_order_release);
#ifdef _WIN32
        SetConsoleCtrlHandler(consoleCtrlHandler, FALSE);
#endif
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "vb-engine fatal exception: " << e.what() << std::endl;
        return 1;
    } catch (...) {
        std::cerr << "vb-engine fatal unknown exception." << std::endl;
        return 1;
    }
}
