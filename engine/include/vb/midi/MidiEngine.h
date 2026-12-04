#pragma once

#include "vb/io/AudioBuffer.h"

#include <cstdint>
#include <string>
#include <vector>

namespace vb {

struct MidiNoteEvent {
    int noteNumber = 60;
    int velocity = 100;
    double startSec = 0.0;
    double durationSec = 0.5;
};

class MidiEngine {
public:
    static std::vector<MidiNoteEvent> extractMidiFromAudio(const AudioBuffer& buf);

    static bool writeStandardMidiFile(
        const std::string& outputPath,
        const std::vector<MidiNoteEvent>& notes,
        double tempoBpm,
        std::string& errorOut
    );

    static AudioBuffer synthesizeMidiNotes(
        const std::vector<MidiNoteEvent>& notes,
        const std::string& instrument = "piano",
        uint32_t sampleRate = 48000
    );
};

} // namespace vb
