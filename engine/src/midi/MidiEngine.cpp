#include "vb/midi/MidiEngine.h"

#include "vb/core/Types.h"
#include "vb/pitch/PitchDetector.h"

#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <vector>

namespace vb {

namespace {

void writeBe16(std::vector<uint8_t>& buf, uint16_t v) {
    buf.push_back(static_cast<uint8_t>((v >> 8) & 0xFF));
    buf.push_back(static_cast<uint8_t>(v & 0xFF));
}

void writeBe32(std::vector<uint8_t>& buf, uint32_t v) {
    buf.push_back(static_cast<uint8_t>((v >> 24) & 0xFF));
    buf.push_back(static_cast<uint8_t>((v >> 16) & 0xFF));
    buf.push_back(static_cast<uint8_t>((v >> 8) & 0xFF));
    buf.push_back(static_cast<uint8_t>(v & 0xFF));
}

void writeVlq(std::vector<uint8_t>& buf, uint32_t value) {
    uint8_t bytes[5]{};
    int count = 0;
    do {
        bytes[count++] = static_cast<uint8_t>(value & 0x7F);
        value >>= 7;
    } while (value > 0 && count < 5);

    for (int i = count - 1; i >= 0; --i) {
        uint8_t b = bytes[i];
        if (i > 0) b |= 0x80;
        buf.push_back(b);
    }
}

struct RawMidiMsg {
    uint32_t tick = 0;
    uint8_t status = 0;
    uint8_t d1 = 0;
    uint8_t d2 = 0;
};

} // namespace

std::vector<MidiNoteEvent> MidiEngine::extractMidiFromAudio(const AudioBuffer& buf) {
    std::vector<MidiNoteEvent> out;
    if (buf.empty()) return out;

    const PitchAnalysisResult analysis = PitchDetector::analyzePitch(buf, 256, 2048);
    const double sr = static_cast<double>(analysis.sampleRate > 0 ? analysis.sampleRate : 48000);

    for (const auto& n : analysis.notes) {
        const double startSec = static_cast<double>(n.startSample) / sr;
        const double durSec = static_cast<double>(n.endSample - n.startSample) / sr;
        if (durSec < 0.06) continue;

        MidiNoteEvent ev;
        ev.noteNumber = std::clamp(static_cast<int>(std::lround(n.meanMidiNote)), 24, 108);
        ev.velocity = std::clamp(static_cast<int>(std::lround(75.0f + n.confidence * 45.0f)), 40, 127);
        ev.startSec = std::max(0.0, startSec);
        ev.durationSec = std::max(0.06, durSec);
        out.push_back(ev);
    }
    return out;
}

bool MidiEngine::writeStandardMidiFile(
    const std::string& outputPath,
    const std::vector<MidiNoteEvent>& notes,
    double tempoBpm,
    std::string& errorOut
) {
    if (outputPath.empty()) {
        errorOut = "Output MIDI file path is empty.";
        return false;
    }

    try {
        const std::filesystem::path p(outputPath);
        if (p.has_parent_path()) {
            std::filesystem::create_directories(p.parent_path());
        }
    } catch (const std::exception& e) {
        errorOut = e.what();
        return false;
    }

    constexpr uint16_t kTicksPerQuarter = 480;
    const double safeBpm = std::clamp(tempoBpm, 30.0, 260.0);
    const double ticksPerSec = (safeBpm / 60.0) * static_cast<double>(kTicksPerQuarter);
    const uint32_t usPerQuarter = static_cast<uint32_t>(std::lround(60'000'000.0 / safeBpm));

    std::vector<RawMidiMsg> msgs;
    msgs.reserve(notes.size() * 2);
    for (const auto& n : notes) {
        const uint32_t onTick = static_cast<uint32_t>(std::max<long>(0L, std::lround(n.startSec * ticksPerSec)));
        const uint32_t durTicks = std::max<uint32_t>(24, static_cast<uint32_t>(std::max<long>(1L, std::lround(n.durationSec * ticksPerSec))));
        const uint8_t note = static_cast<uint8_t>(std::clamp(n.noteNumber, 0, 127));
        const uint8_t vel = static_cast<uint8_t>(std::clamp(n.velocity, 1, 127));
        msgs.push_back(RawMidiMsg{ onTick, 0x90, note, vel });
        msgs.push_back(RawMidiMsg{ onTick + durTicks, 0x80, note, 0 });
    }

    std::stable_sort(msgs.begin(), msgs.end(), [](const RawMidiMsg& a, const RawMidiMsg& b) {
        if (a.tick != b.tick) return a.tick < b.tick;
        return a.status < b.status; // NoteOff (0x80) before NoteOn (0x90) at identical tick
    });

    std::vector<uint8_t> track;
    // Tempo meta event at tick 0: FF 51 03 tt tt tt
    writeVlq(track, 0);
    track.push_back(0xFF);
    track.push_back(0x51);
    track.push_back(0x03);
    track.push_back(static_cast<uint8_t>((usPerQuarter >> 16) & 0xFF));
    track.push_back(static_cast<uint8_t>((usPerQuarter >> 8) & 0xFF));
    track.push_back(static_cast<uint8_t>(usPerQuarter & 0xFF));

    uint32_t prevTick = 0;
    for (const auto& m : msgs) {
        const uint32_t delta = (m.tick >= prevTick) ? (m.tick - prevTick) : 0;
        prevTick = m.tick;
        writeVlq(track, delta);
        track.push_back(m.status);
        track.push_back(m.d1);
        track.push_back(m.d2);
    }

    // End of track: FF 2F 00
    writeVlq(track, 0);
    track.push_back(0xFF);
    track.push_back(0x2F);
    track.push_back(0x00);

    std::vector<uint8_t> smf;
    // MThd header
    smf.insert(smf.end(), { 'M', 'T', 'h', 'd' });
    writeBe32(smf, 6);
    writeBe16(smf, 0); // Format 0
    writeBe16(smf, 1); // 1 track
    writeBe16(smf, kTicksPerQuarter);

    // MTrk chunk
    smf.insert(smf.end(), { 'M', 'T', 'r', 'k' });
    writeBe32(smf, static_cast<uint32_t>(track.size()));
    smf.insert(smf.end(), track.begin(), track.end());

    std::ofstream ofs(outputPath, std::ios::binary | std::ios::trunc);
    if (!ofs) {
        errorOut = "Failed to open MIDI output file for writing: " + outputPath;
        return false;
    }
    ofs.write(reinterpret_cast<const char*>(smf.data()), static_cast<std::streamsize>(smf.size()));
    if (!ofs) {
        errorOut = "Write error while saving MIDI file.";
        return false;
    }
    return true;
}

AudioBuffer MidiEngine::synthesizeMidiNotes(
    const std::vector<MidiNoteEvent>& notes,
    const std::string& instrument,
    uint32_t sampleRate
) {
    const uint32_t sr = sampleRate > 0 ? sampleRate : 48000;
    double maxEndSec = 1.0;
    for (const auto& n : notes) {
        maxEndSec = std::max(maxEndSec, n.startSec + n.durationSec + 0.35);
    }

    AudioBuffer out;
    out.sampleRate = sr;
    out.channels = 2;
    out.frameCount = std::max<size_t>(sr / 4, static_cast<size_t>(std::ceil(maxEndSec * static_cast<double>(sr))));
    out.samples.assign(out.frameCount * 2, 0.0f);

    const bool isPad = (instrument == "synth_pad");
    const bool isBass = (instrument == "bass");
    const bool isPluck = (instrument == "pluck");

    const double attackSec = isPad ? 0.14 : (isPluck ? 0.004 : 0.012);
    const double releaseSec = isPad ? 0.28 : (isPluck ? 0.12 : 0.18);
    const size_t attackFrames = std::max<size_t>(1, static_cast<size_t>(attackSec * sr));
    const size_t releaseFrames = std::max<size_t>(1, static_cast<size_t>(releaseSec * sr));

    for (const auto& ev : notes) {
        const size_t startFrame = static_cast<size_t>(std::max(0.0, ev.startSec) * sr);
        const size_t holdFrames = static_cast<size_t>(std::max(0.04, ev.durationSec) * sr);
        const size_t totalNoteFrames = holdFrames + releaseFrames;
        const float freq = PitchDetector::midiToFreq(static_cast<float>(std::clamp(ev.noteNumber, 12, 115)));
        const float velGain = (static_cast<float>(std::clamp(ev.velocity, 1, 127)) / 127.0f) * 0.28f;

        // Slight stereo width spread per note pitch
        const float pan = std::clamp((static_cast<float>(ev.noteNumber) - 60.0f) / 36.0f, -0.4f, 0.4f);
        float panL = 1.0f, panR = 1.0f;
        equalPowerPan(pan, panL, panR);

        for (size_t i = 0; i < totalNoteFrames && (startFrame + i) < out.frameCount; ++i) {
            float env = 1.0f;
            if (i < attackFrames) {
                env = static_cast<float>(i) / static_cast<float>(attackFrames);
            } else if (i >= holdFrames) {
                const float relT = static_cast<float>(i - holdFrames) / static_cast<float>(releaseFrames);
                env = std::max(0.0f, 1.0f - relT);
            }
            if (isPluck && i > attackFrames) {
                const float decT = static_cast<float>(i - attackFrames) / static_cast<float>(sr);
                env *= std::exp(-3.5f * decT);
            }

            const double t = static_cast<double>(i) / static_cast<double>(sr);
            const double ph = 2.0 * static_cast<double>(kPi) * static_cast<double>(freq) * t;
            float sig = 0.0f;
            if (isPad) {
                // Warm detuned chorus pad
                const double phDetune = 2.0 * static_cast<double>(kPi) * (static_cast<double>(freq) * 1.004) * t;
                sig = 0.55f * static_cast<float>(std::sin(ph))
                    + 0.35f * static_cast<float>(std::sin(phDetune))
                    + 0.15f * static_cast<float>(std::sin(2.0 * ph));
            } else if (isBass) {
                sig = 0.75f * static_cast<float>(std::sin(ph))
                    + 0.25f * static_cast<float>(std::sin(2.0 * ph))
                    + 0.08f * static_cast<float>(std::sin(3.0 * ph));
            } else {
                // Piano / Pluck harmonic spectrum with gentle overtone decay
                const float bright = static_cast<float>(std::exp(-2.2 * t));
                sig = 0.65f * static_cast<float>(std::sin(ph))
                    + 0.25f * bright * static_cast<float>(std::sin(2.0 * ph))
                    + 0.12f * bright * static_cast<float>(std::sin(3.0 * ph));
            }

            const float samp = sig * env * velGain;
            const size_t idx = startFrame + i;
            out.samples[idx * 2 + 0] += samp * panL;
            out.samples[idx * 2 + 1] += samp * panR;
        }
    }

    // Gentle soft-tanh limiter for clean polyphonic chords
    for (float& s : out.samples) {
        s = sanitizeSample(std::tanh(s * 0.95f));
    }
    return out;
}

} // namespace vb
