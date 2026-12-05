#include "vb/midi/MidiEngine.h"

#include "vb/core/Types.h"
#include "vb/core/Utf8Path.h"
#include "vb/pitch/PitchDetector.h"

#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <limits>
#include <vector>

namespace vb {

namespace {

constexpr uint32_t kMaxSmfVlq = 0x0FFFFFFFu;
constexpr double kMaxSynthDurationSec = 3600.0;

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

// Strict SMF 1.0 Variable-Length Quantity: strictly 1..4 bytes (max value 0x0FFFFFFF).
void writeVlq(std::vector<uint8_t>& buf, uint32_t value) {
    uint32_t clamped = std::min(value, kMaxSmfVlq);
    uint8_t bytes[4]{};
    int count = 0;
    do {
        bytes[count++] = static_cast<uint8_t>(clamped & 0x7F);
        clamped >>= 7;
    } while (clamped > 0 && count < 4);

    for (int i = count - 1; i >= 0; --i) {
        uint8_t b = bytes[i];
        if (i > 0) b |= 0x80;
        buf.push_back(b);
    }
}

struct NoteSpan {
    uint32_t onTick = 0;
    uint32_t offTick = 1;
    uint8_t note = 60;
    uint8_t vel = 100;
};

struct RawMidiMsg {
    uint32_t tick = 0;
    uint8_t status = 0;
    uint8_t d1 = 0;
    uint8_t d2 = 0;
};

} // namespace

std::vector<MidiNoteEvent> MidiEngine::extractMidiFromAudio(const AudioBuffer& buf) {
    std::vector<MidiNoteEvent> out;
    if (!buf.isValid()) return out;

    const PitchAnalysisResult analysis = PitchDetector::analyzePitch(buf, 256, 2048);
    const double sr = static_cast<double>(clampSampleRate(analysis.sampleRate));

    for (const auto& n : analysis.notes) {
        if (!std::isfinite(n.meanMidiNote)) continue;
        const double startSec = static_cast<double>(n.startSample) / sr;
        const double durSec = static_cast<double>(n.endSample - n.startSample) / sr;
        if (durSec < 0.06) continue;

        MidiNoteEvent ev;
        ev.noteNumber = std::clamp(static_cast<int>(std::llround(n.meanMidiNote)), 24, 108);
        ev.velocity = std::clamp(static_cast<int>(std::llround(75.0f + n.confidence * 45.0f)), 40, 127);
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

    const std::filesystem::path outPath = pathFromUtf8(outputPath);
    try {
        if (outPath.has_parent_path()) {
            std::filesystem::create_directories(outPath.parent_path());
        }
    } catch (const std::exception& e) {
        errorOut = e.what();
        return false;
    }

    constexpr uint16_t kTicksPerQuarter = 480;
    const double safeBpm = clampFiniteD(tempoBpm, 30.0, 260.0, 120.0);
    const double ticksPerSec = (safeBpm / 60.0) * static_cast<double>(kTicksPerQuarter);
    const uint32_t usPerQuarter = static_cast<uint32_t>(std::llround(60'000'000.0 / safeBpm));

    std::vector<NoteSpan> spans;
    spans.reserve(notes.size());
    for (const auto& n : notes) {
        if (!std::isfinite(n.startSec) || !std::isfinite(n.durationSec)) continue;
        const double safeStart = std::max(0.0, n.startSec);
        const double safeDur = std::max(0.0, n.durationSec);
        const double rawOn = safeStart * ticksPerSec;
        const double rawDur = safeDur * ticksPerSec;
        if (rawOn >= static_cast<double>(kMaxSmfVlq)) continue;

        const int64_t onTick64 = std::clamp<int64_t>(static_cast<int64_t>(std::llround(rawOn)), 0, static_cast<int64_t>(kMaxSmfVlq - 1));
        const int64_t durTick64 = std::clamp<int64_t>(
            static_cast<int64_t>(std::llround(rawDur)),
            24,
            static_cast<int64_t>(kMaxSmfVlq) - onTick64
        );
        const uint32_t onTick = static_cast<uint32_t>(onTick64);
        const uint32_t offTick = static_cast<uint32_t>(std::min<int64_t>(static_cast<int64_t>(kMaxSmfVlq), onTick64 + durTick64));
        if (offTick <= onTick) continue;

        spans.push_back(NoteSpan{
            onTick,
            offTick,
            static_cast<uint8_t>(std::clamp(n.noteNumber, 0, 127)),
            static_cast<uint8_t>(std::clamp(n.velocity, 1, 127))
        });
    }

    // Sort and truncate overlapping same-pitch notes so an early NoteOff never kills a re-triggered note.
    std::stable_sort(spans.begin(), spans.end(), [](const NoteSpan& a, const NoteSpan& b) {
        if (a.note != b.note) return a.note < b.note;
        return a.onTick < b.onTick;
    });
    for (size_t i = 0; i + 1 < spans.size(); ++i) {
        if (spans[i].note == spans[i + 1].note && spans[i].offTick > spans[i + 1].onTick) {
            spans[i].offTick = std::max(spans[i].onTick, spans[i + 1].onTick);
        }
    }

    std::vector<RawMidiMsg> msgs;
    msgs.reserve(spans.size() * 2);
    for (const auto& sp : spans) {
        if (sp.offTick <= sp.onTick) continue;
        msgs.push_back(RawMidiMsg{ sp.onTick, 0x90, sp.note, sp.vel });
        msgs.push_back(RawMidiMsg{ sp.offTick, 0x80, sp.note, 0 });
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

    if (track.size() > std::numeric_limits<uint32_t>::max()) {
        errorOut = "MIDI track exceeds SMF 32-bit chunk size limit.";
        return false;
    }

    std::vector<uint8_t> smf;
    smf.reserve(22 + track.size());
    smf.insert(smf.end(), { 'M', 'T', 'h', 'd' });
    writeBe32(smf, 6);
    writeBe16(smf, 0); // Format 0
    writeBe16(smf, 1); // 1 track
    writeBe16(smf, kTicksPerQuarter);

    smf.insert(smf.end(), { 'M', 'T', 'r', 'k' });
    writeBe32(smf, static_cast<uint32_t>(track.size()));
    smf.insert(smf.end(), track.begin(), track.end());

    std::ofstream ofs(outPath, std::ios::binary | std::ios::trunc);
    if (!ofs) {
        errorOut = "Failed to open MIDI output file for writing: " + outputPath;
        return false;
    }
    ofs.write(reinterpret_cast<const char*>(smf.data()), static_cast<std::streamsize>(smf.size()));
    ofs.flush();
    ofs.close();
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
    const uint32_t sr = clampSampleRate(sampleRate);
    const bool isPad = (instrument == "synth_pad");
    const bool isBass = (instrument == "bass");
    const bool isPluck = (instrument == "pluck");

    const double attackSec = isPad ? 0.14 : (isPluck ? 0.004 : 0.012);
    const double releaseSec = isPad ? 0.28 : (isPluck ? 0.12 : 0.18);

    double maxEndSec = 1.0;
    for (const auto& n : notes) {
        if (!std::isfinite(n.startSec) || !std::isfinite(n.durationSec)) continue;
        const double s = std::clamp(n.startSec, 0.0, kMaxSynthDurationSec);
        const double d = std::clamp(n.durationSec, 0.04, 120.0);
        maxEndSec = std::max(maxEndSec, std::min(kMaxSynthDurationSec, s + d + releaseSec + 0.05));
    }

    AudioBuffer out;
    out.sampleRate = sr;
    out.channels = 2;
    out.frameCount = std::max<size_t>(sr / 4u, static_cast<size_t>(std::ceil(maxEndSec * static_cast<double>(sr))));
    out.samples.assign(out.frameCount * 2, 0.0f);

    const size_t attackFrames = std::max<size_t>(1u, static_cast<size_t>(attackSec * static_cast<double>(sr)));
    const size_t releaseFrames = std::max<size_t>(1u, static_cast<size_t>(releaseSec * static_cast<double>(sr)));
    const double nyquistGuard = 0.48 * static_cast<double>(sr);

    for (const auto& ev : notes) {
        if (!std::isfinite(ev.startSec) || !std::isfinite(ev.durationSec)) continue;
        const double safeStart = std::clamp(ev.startSec, 0.0, kMaxSynthDurationSec);
        const double safeDur = std::clamp(ev.durationSec, 0.04, 120.0);
        const size_t startFrame = static_cast<size_t>(std::llround(safeStart * static_cast<double>(sr)));
        if (startFrame >= out.frameCount) continue;
        const size_t holdFrames = std::max<size_t>(1u, static_cast<size_t>(std::llround(safeDur * static_cast<double>(sr))));
        const size_t totalNoteFrames = holdFrames + releaseFrames;
        const double freq = static_cast<double>(PitchDetector::midiToFreq(static_cast<float>(std::clamp(ev.noteNumber, 12, 115))));
        const bool hasH2 = (2.0 * freq) < nyquistGuard;
        const bool hasH3 = (3.0 * freq) < nyquistGuard;
        const float velGain = (static_cast<float>(std::clamp(ev.velocity, 1, 127)) / 127.0f) * 0.28f;

        const float pan = std::clamp((static_cast<float>(ev.noteNumber) - 60.0f) / 36.0f, -0.4f, 0.4f);
        float panL = 1.0f, panR = 1.0f;
        equalPowerPan(pan, panL, panR);

        // Actual level reached at note-off (prevents step discontinuity click when holdFrames < attackFrames!).
        const float noteOffPeak = std::min(1.0f, static_cast<float>(holdFrames) / static_cast<float>(attackFrames));

        for (size_t i = 0; i < totalNoteFrames && (startFrame + i) < out.frameCount; ++i) {
            float env = 1.0f;
            if (i < holdFrames) {
                env = (i < attackFrames)
                    ? (static_cast<float>(i) / static_cast<float>(attackFrames))
                    : 1.0f;
            } else {
                const float relT = static_cast<float>(i - holdFrames) / static_cast<float>(releaseFrames);
                env = noteOffPeak * std::max(0.0f, 1.0f - relT);
            }
            if (isPluck && i > attackFrames) {
                const float decT = static_cast<float>(i - attackFrames) / static_cast<float>(sr);
                env *= std::exp(-3.5f * decT);
            }

            const double t = static_cast<double>(i) / static_cast<double>(sr);
            const double ph = 2.0 * kPiD * freq * t;
            double sig = 0.0;
            if (isPad) {
                const double phDetune = 2.0 * kPiD * (freq * 1.004) * t;
                sig = 0.55 * std::sin(ph) + 0.35 * std::sin(phDetune);
                if (hasH2) sig += 0.15 * std::sin(2.0 * ph);
            } else if (isBass) {
                sig = 0.75 * std::sin(ph);
                if (hasH2) sig += 0.25 * std::sin(2.0 * ph);
                if (hasH3) sig += 0.08 * std::sin(3.0 * ph);
            } else {
                const double bright = std::exp(-2.2 * t);
                sig = 0.65 * std::sin(ph);
                if (hasH2) sig += 0.25 * bright * std::sin(2.0 * ph);
                if (hasH3) sig += 0.12 * bright * std::sin(3.0 * ph);
            }

            const float samp = static_cast<float>(sig) * env * velGain;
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
