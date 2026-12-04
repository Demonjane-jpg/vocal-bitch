#include <catch2/catch_test_macros.hpp>

#include "vb/midi/MidiEngine.h"
#include "vb/timeline/AudioEngine.h"
#include "vb/io/WavIO.h"

#include <cmath>
#include <filesystem>
#include <fstream>
#include <vector>

using namespace vb;

TEST_CASE("MidiEngine transcribes C4-E4-G4, writes SMF .mid, and synthesizes synth_pad", "[midi]") {
    std::vector<MidiNoteEvent> notes = {
        {60, 100, 0.0, 0.45}, // C4
        {64, 105, 0.5, 0.45}, // E4
        {67, 110, 1.0, 0.45}  // G4
    };

    const AudioBuffer piano = MidiEngine::synthesizeMidiNotes(notes, "piano", 48000);
    REQUIRE(piano.frameCount > 48000);
    for (float s : piano.samples) {
        REQUIRE(std::isfinite(s));
    }

    const auto extracted = MidiEngine::extractMidiFromAudio(piano);
    REQUIRE(extracted.size() >= 3);

    const std::filesystem::path tmpDir = std::filesystem::temp_directory_path() / "vb_midi_test";
    std::filesystem::create_directories(tmpDir);
    const std::filesystem::path midPath = tmpDir / "melody.mid";

    std::string err;
    REQUIRE(MidiEngine::writeStandardMidiFile(midPath.string(), extracted, 120.0, err));
    REQUIRE(std::filesystem::exists(midPath));

    std::ifstream ifs(midPath, std::ios::binary);
    std::string bytes((std::istreambuf_iterator<char>(ifs)), std::istreambuf_iterator<char>());
    ifs.close();
    REQUIRE(bytes.size() > 24);
    REQUIRE(bytes.substr(0, 4) == "MThd");
    REQUIRE(bytes.find("MTrk") != std::string::npos);

    const AudioBuffer pad = MidiEngine::synthesizeMidiNotes(notes, "synth_pad", 48000);
    REQUIRE(pad.frameCount > 48000);
    for (float s : pad.samples) {
        REQUIRE(std::isfinite(s));
    }

    std::error_code ec;
    std::filesystem::remove_all(tmpDir, ec);
}

TEST_CASE("AudioEngine batchExportStems writes isolated track WAVs and MASTER.wav", "[batch]") {
    const std::filesystem::path tmpDir = std::filesystem::temp_directory_path() / "vb_batch_test";
    std::filesystem::remove_all(tmpDir);
    std::filesystem::create_directories(tmpDir);

    AudioBuffer src;
    src.sampleRate = 48000;
    src.channels = 2;
    src.frameCount = 24000;
    src.samples.resize(src.frameCount * 2, 0.0f);
    for (size_t i = 0; i < src.frameCount; ++i) {
        const float s = 0.25f * std::sin(2.0f * kPi * 440.0f * static_cast<float>(i) / 48000.0f);
        src.samples[i * 2 + 0] = s;
        src.samples[i * 2 + 1] = s;
    }
    const std::filesystem::path wavPath = tmpDir / "lead.wav";
    REQUIRE(writeWavFile(wavPath.string(), src, BitDepth::Int16, false).ok);

    AudioEngine engine;
    size_t frames = 0;
    uint32_t origSr = 0;
    std::string err;
    REQUIRE(engine.loadSource("s1", wavPath.string(), err, frames, origSr));

    TrackState t1;
    t1.id = 1;
    t1.name = "Lead Vocals";
    t1.clips.push_back(AudioClip{1, "s1", 0, 0, 24000, 0.0f, 0, 0, ClipFadeCurve::EqualPower, false});

    TrackState t2;
    t2.id = 2;
    t2.name = "Harmonies";
    t2.clips.push_back(AudioClip{2, "s1", 0, 0, 24000, -3.0f, 0, 0, ClipFadeCurve::EqualPower, false});

    engine.updateProjectGraph(48000, 120.0, false, -6.0f, false, 0, 0, 0.0f, {t1, t2});

    const std::filesystem::path outDir = tmpDir / "stems_export";
    std::vector<std::string> exported;
    REQUIRE(engine.batchExportStems(outDir.string(), 48000, BitDepth::Int24, 0.0f, exported, err));
    REQUIRE(exported.size() == 3); // Lead_Vocals.wav, Harmonies.wav, MASTER.wav
    for (const auto& f : exported) {
        REQUIRE(std::filesystem::exists(f));
        REQUIRE(std::filesystem::file_size(f) > 4096);
    }

    std::filesystem::remove_all(tmpDir);
}
