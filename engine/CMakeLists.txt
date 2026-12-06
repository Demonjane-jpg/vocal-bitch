cmake_minimum_required(VERSION 3.24)
project(vb_engine VERSION 1.0.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

include(cmake/FetchDeps.cmake)

add_library(vb_engine_core STATIC
    src/core/DepImpl.cpp
    src/hal/AudioDeviceManager.cpp
    src/dsp/BiquadFilter.cpp
    src/dsp/ParametricEQ.cpp
    src/dsp/NoiseGate.cpp
    src/dsp/DeEsser.cpp
    src/dsp/Compressor.cpp
    src/dsp/Saturation.cpp
    src/dsp/StereoDelay.cpp
    src/dsp/AlgorithmicReverb.cpp
    src/dsp/SpectralNoiseReducer.cpp
    src/dsp/VocalEnhancer.cpp
    src/dsp/TrackEffectsChain.cpp
    src/dsp/MasteringChain.cpp
    src/dsp/SongAnalyzer.cpp
    src/pitch/PitchDetector.cpp
    src/pitch/PracticeTuner.cpp
    src/pitch/VocalPitchProcessor.cpp
    src/pitch/VocalTimeStretcher.cpp
    src/pitch/VocalHarmonyEngine.cpp
    src/midi/MidiEngine.cpp
    src/io/WavIO.cpp
    src/io/CrashSafeRecorder.cpp
    src/io/WaveformCache.cpp
    src/timeline/TimelineRenderer.cpp
    src/timeline/AudioEngine.cpp
    src/timeline/OfflineRenderer.cpp
    src/ipc/LocalRpcServer.cpp
)

target_include_directories(vb_engine_core
    PUBLIC
        ${CMAKE_CURRENT_SOURCE_DIR}/include
        ${miniaudio_SOURCE_DIR}
        ${dr_libs_SOURCE_DIR}
)

target_link_libraries(vb_engine_core
    PUBLIC
        nlohmann_json::nlohmann_json
)

if (WIN32)
    target_compile_definitions(vb_engine_core
        PUBLIC
            WIN32_LEAN_AND_MEAN
            NOMINMAX
            _CRT_SECURE_NO_WARNINGS
    )
    target_link_libraries(vb_engine_core
        PUBLIC
            ws2_32
            avrt
            ole32
            mmdevapi
            ksuser
            bcrypt
            advapi32
    )
endif()

if (MSVC)
    target_compile_options(vb_engine_core PUBLIC /utf-8 PRIVATE /W4 /permissive- /EHsc)
else()
    target_compile_options(vb_engine_core PRIVATE -Wall -Wextra -Wpedantic)
endif()

add_executable(vb-engine
    src/main.cpp
)
target_link_libraries(vb-engine PRIVATE vb_engine_core)
if (MSVC)
    target_compile_options(vb-engine PRIVATE /W4 /permissive- /EHsc)
else()
    target_compile_options(vb-engine PRIVATE -Wall -Wextra -Wpedantic)
endif()

include(CTest)
if (BUILD_TESTING)
    add_executable(vb_engine_tests
        tests/test_ring_buffer.cpp
        tests/test_timeline_dsp.cpp
        tests/test_wav_and_recorder.cpp
        tests/test_device_enum.cpp
        tests/test_dsp_effects.cpp
        tests/test_pitch_and_harmony.cpp
        tests/test_mastering_and_routing.cpp
        tests/test_practice_tuner.cpp
        tests/test_midi_and_batch.cpp
        tests/test_stress_and_edge_cases.cpp
    )
    target_link_libraries(vb_engine_tests PRIVATE vb_engine_core Catch2::Catch2WithMain)
    if (MSVC)
        target_compile_options(vb_engine_tests PRIVATE /W4 /permissive- /EHsc)
    else()
        target_compile_options(vb_engine_tests PRIVATE -Wall -Wextra -Wpedantic)
    endif()

    include(Catch)
    catch_discover_tests(vb_engine_tests)
endif()
