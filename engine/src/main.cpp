#include "vb/ipc/LocalRpcServer.h"
#include "vb/timeline/AudioEngine.h"

#include <iostream>
#include <string>

int main() {
    vb::AudioEngine engine;
    vb::LocalRpcServer server(engine);

    std::string err;
    if (!server.start(err)) {
        std::cerr << "vb-engine startup failed: " << err << std::endl;
        return 1;
    }

    server.runUntilShutdown();
    return 0;
}
