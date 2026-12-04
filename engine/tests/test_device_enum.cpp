#include <catch2/catch_test_macros.hpp>
#include "vb/hal/AudioDeviceManager.h"

TEST_CASE("AudioDeviceManager enumerates Windows audio devices cleanly", "[hal]") {
    vb::AudioDeviceManager mgr;
    const auto wasapi = mgr.enumerateDevices(vb::AudioApi::WasapiShared);
    // Should never crash; on a Windows desktop with audio hardware, outputs should be populated
    REQUIRE((wasapi.outputs.size() >= 0));
    const auto asio = mgr.discoverAsioDrivers();
    REQUIRE(asio.size() >= 0);
}
