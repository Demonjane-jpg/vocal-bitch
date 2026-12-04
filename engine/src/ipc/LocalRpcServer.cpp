#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <bcrypt.h>
#endif

#include "vb/ipc/LocalRpcServer.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <iostream>
#include <string>
#include <vector>

namespace vb {

using json = nlohmann::json;

namespace {

AudioApi parseApi(const std::string& s) {
    if (s == "wasapi_exclusive") return AudioApi::WasapiExclusive;
    if (s == "directsound") return AudioApi::DirectSound;
    if (s == "asio") return AudioApi::Asio;
    return AudioApi::WasapiShared;
}

std::string apiToString(AudioApi api) {
    switch (api) {
        case AudioApi::WasapiExclusive: return "wasapi_exclusive";
        case AudioApi::DirectSound: return "directsound";
        case AudioApi::Asio: return "asio";
        case AudioApi::WasapiShared:
        default: return "wasapi_shared";
    }
}

BitDepth parseBitDepth(int bits) {
    if (bits == 16) return BitDepth::Int16;
    if (bits == 32) return BitDepth::Float32;
    return BitDepth::Int24;
}

ParametricEqParams parseEqJson(const json& q) {
    ParametricEqParams eq;
    eq.enabled = q.value("enabled", false);
    auto parseBand = [&](const char* key, EqBandParams& b) {
        if (q.contains(key) && q[key].is_object()) {
            b.enabled = q[key].value("enabled", true);
            b.freqHz = q[key].value("freqHz", b.freqHz);
            b.gainDb = q[key].value("gainDb", 0.0);
            b.q = q[key].value("q", b.q);
        }
    };
    parseBand("hpf", eq.hpf);
    parseBand("lowShelf", eq.lowShelf);
    parseBand("mid1", eq.mid1);
    parseBand("mid2", eq.mid2);
    parseBand("highShelf", eq.highShelf);
    return eq;
}

MasteringParams parseMasteringJson(const json& mj) {
    MasteringParams mp;
    mp.bypassAll = mj.value("bypassAll", false);
    if (mj.contains("eq") && mj["eq"].is_object()) {
        mp.eq = parseEqJson(mj["eq"]);
    }
    if (mj.contains("multiband") && mj["multiband"].is_object()) {
        const auto& mb = mj["multiband"];
        mp.multiband.enabled = mb.value("enabled", false);
        auto parseBand = [&](const char* key, MultibandBandParams& b) {
            if (mb.contains(key) && mb[key].is_object()) {
                b.thresholdDb = mb[key].value("thresholdDb", b.thresholdDb);
                b.ratio = mb[key].value("ratio", b.ratio);
                b.makeupGainDb = mb[key].value("makeupGainDb", b.makeupGainDb);
            }
        };
        parseBand("low", mp.multiband.low);
        parseBand("mid", mp.multiband.mid);
        parseBand("high", mp.multiband.high);
    }
    if (mj.contains("imager") && mj["imager"].is_object()) {
        const auto& im = mj["imager"];
        mp.imager.enabled = im.value("enabled", false);
        mp.imager.width = im.value("width", 1.0f);
        mp.imager.monoBassHz = im.value("monoBassHz", 120.0f);
    }
    if (mj.contains("limiter") && mj["limiter"].is_object()) {
        const auto& lm = mj["limiter"];
        mp.limiter.enabled = lm.value("enabled", true);
        mp.limiter.ceilingDb = lm.value("ceilingDb", -1.0f);
        mp.limiter.driveDb = lm.value("driveDb", 0.0f);
        mp.limiter.releaseMs = lm.value("releaseMs", 60.0f);
    }
    return mp;
}

json songAnalysisToJson(const SongAnalysisResult& r) {
    return {
        {"estimatedBpm", r.estimatedBpm},
        {"detectedKeyRoot", r.detectedKeyRoot},
        {"detectedIsMinor", r.detectedIsMinor},
        {"integratedLufs", r.integratedLufs},
        {"maxShortTermLufs", r.maxShortTermLufs},
        {"truePeakDb", r.truePeakDb},
        {"crestFactorDb", r.crestFactorDb},
        {"stereoCorrelation", r.stereoCorrelation},
        {"bandSubDb", r.bandSubDb},
        {"bandLowMidDb", r.bandLowMidDb},
        {"bandHighMidDb", r.bandHighMidDb},
        {"bandAirDb", r.bandAirDb},
        {"hum5060RatioDb", r.hum5060RatioDb},
        {"sibilanceRatioDb", r.sibilanceRatioDb},
        {"clippingSamples", r.clippingSamples},
        {"suggestedMasterPreset", r.suggestedMasterPreset},
        {"warnings", r.warnings}
    };
}

json telemetryToJson(const EngineTelemetry& t) {
    json tracks = json::array();
    for (uint32_t i = 0; i < t.activeTrackCount && i < kMaxTelemetryTracks; ++i) {
        const auto& m = t.trackMeters[i];
        tracks.push_back({
            {"trackId", m.trackId},
            {"peakL", m.peakL},
            {"peakR", m.peakR},
            {"rmsL", m.rmsL},
            {"rmsR", m.rmsR},
            {"gainReductionDb", m.gainReductionDb}
        });
    }

    json wave = json::array();
    for (size_t i = 0; i < kLiveWaveBins; ++i) {
        const size_t idx = (t.liveWaveWritePos + i) % kLiveWaveBins;
        wave.push_back({ t.liveWave[idx].minVal, t.liveWave[idx].maxVal });
    }

    return {
        {"playheadSamples", t.playheadSamples},
        {"sampleRate", t.sampleRate},
        {"bufferSizeFrames", t.bufferSizeFrames},
        {"isPlaying", t.isPlaying},
        {"isRecording", t.isRecording},
        {"isLooping", t.isLooping},
        {"loopStartSamples", t.loopStartSamples},
        {"loopEndSamples", t.loopEndSamples},
        {"recordedFrames", t.recordedFrames},
        {"masterPeakL", t.masterPeakL},
        {"masterPeakR", t.masterPeakR},
        {"masterRmsL", t.masterRmsL},
        {"masterRmsR", t.masterRmsR},
        {"masterMomentaryLufs", t.masterMomentaryLufs},
        {"masterShortTermLufs", t.masterShortTermLufs},
        {"masterTruePeakDb", t.masterTruePeakDb},
        {"masterLimiterGrDb", t.masterLimiterGrDb},
        {"masterClipping", t.masterClipping},
        {"inputPeakL", t.inputPeakL},
        {"inputPeakR", t.inputPeakR},
        {"inputClipping", t.inputClipping},
        {"deviceConnected", t.deviceConnected},
        {"audioCpuLoadPercent", t.audioCpuLoadPercent},
        {"estimatedLatencyMs", t.estimatedLatencyMs},
        {"xrunCount", t.xrunCount},
        {"trackMeters", tracks},
        {"liveWave", wave}
    };
}

} // namespace

LocalRpcServer::LocalRpcServer(AudioEngine& engine) : engine_(engine) {}

LocalRpcServer::~LocalRpcServer() {
    requestShutdown();
#ifdef _WIN32
    if (listenSocket_ != INVALID_SOCKET) {
        closesocket(static_cast<SOCKET>(listenSocket_));
        listenSocket_ = INVALID_SOCKET;
    }
    WSACleanup();
#endif
}

std::string LocalRpcServer::generateSessionToken() {
    std::array<uint8_t, 32> bytes{};
#ifdef _WIN32
    BCryptGenRandom(nullptr, bytes.data(), static_cast<ULONG>(bytes.size()), BCRYPT_USE_SYSTEM_PREFERRED_RNG);
#endif
    static constexpr char kHex[] = "0123456789abcdef";
    std::string out;
    out.reserve(64);
    for (uint8_t b : bytes) {
        out.push_back(kHex[(b >> 4) & 0xF]);
        out.push_back(kHex[b & 0xF]);
    }
    return out;
}

bool LocalRpcServer::start(std::string& errorOut) {
#ifdef _WIN32
    WSADATA wsa{};
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
        errorOut = "WSAStartup failed.";
        return false;
    }

    SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (s == INVALID_SOCKET) {
        errorOut = "Failed to create TCP listen socket.";
        return false;
    }

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons(0);

    if (bind(s, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == SOCKET_ERROR) {
        closesocket(s);
        errorOut = "Failed to bind loopback TCP socket.";
        return false;
    }

    int addrLen = sizeof(addr);
    if (getsockname(s, reinterpret_cast<sockaddr*>(&addr), &addrLen) == SOCKET_ERROR) {
        closesocket(s);
        errorOut = "getsockname failed.";
        return false;
    }

    if (listen(s, 8) == SOCKET_ERROR) {
        closesocket(s);
        errorOut = "listen failed.";
        return false;
    }

    port_ = ntohs(addr.sin_port);
    token_ = generateSessionToken();
    listenSocket_ = static_cast<uintptr_t>(s);
    return true;
#else
    errorOut = "Unsupported OS";
    return false;
#endif
}

void LocalRpcServer::requestShutdown() {
    shutdownRequested_.store(true, std::memory_order_release);
#ifdef _WIN32
    if (listenSocket_ != INVALID_SOCKET) {
        closesocket(static_cast<SOCKET>(listenSocket_));
        listenSocket_ = INVALID_SOCKET;
    }
#endif
}

void LocalRpcServer::runUntilShutdown() {
    json ready = {
        {"ready", true},
        {"port", port_},
        {"token", token_},
        {"version", "0.1.0"}
    };
    std::cout << ready.dump() << std::endl;
    std::cout.flush();

#ifdef _WIN32
    std::vector<std::thread> workers;
    while (!shutdownRequested_.load(std::memory_order_acquire)) {
        SOCKET ls = static_cast<SOCKET>(listenSocket_);
        if (ls == INVALID_SOCKET) break;
        SOCKET client = accept(ls, nullptr, nullptr);
        if (client == INVALID_SOCKET) {
            if (shutdownRequested_.load(std::memory_order_acquire)) break;
            continue;
        }

        workers.emplace_back([this, client]() {
            std::string buffer;
            char chunk[4096];
            while (!shutdownRequested_.load(std::memory_order_acquire)) {
                const int recvd = recv(client, chunk, sizeof(chunk), 0);
                if (recvd <= 0) break;
                buffer.append(chunk, static_cast<size_t>(recvd));

                size_t nl = std::string::npos;
                while ((nl = buffer.find('\n')) != std::string::npos) {
                    std::string line = buffer.substr(0, nl);
                    buffer.erase(0, nl + 1);
                    if (!line.empty() && line.back() == '\r') line.pop_back();
                    if (line.empty()) continue;

                    std::string reply = handleRequestLine(line);
                    reply.push_back('\n');
                    send(client, reply.data(), static_cast<int>(reply.size()), 0);
                }
            }
            closesocket(client);
        });
    }

    for (auto& t : workers) {
        if (t.joinable()) t.join();
    }
#endif
}

std::string LocalRpcServer::handleVocalRpc(const std::string& method, const std::string& paramsJson, const std::string& idJson) {
    const json id = json::parse(idJson);
    const json params = json::parse(paramsJson);
    auto okResp = [&](const json& res) {
        return json({{"id", id}, {"ok", true}, {"result", res}}).dump();
    };
    auto errResp = [&](const std::string& code, const std::string& msg) {
        return json({{"id", id}, {"ok", false}, {"error", {{"code", code}, {"message", msg}}}}).dump();
    };

    if (method == "vocal.analyzePitch") {
        const std::string sourceId = params.value("sourceId", "");
        PitchAnalysisResult analysis;
        std::string err;
        if (!engine_.analyzeSourcePitch(sourceId, analysis, err)) {
            return errResp("pitch_analysis_error", err);
        }
        json notes = json::array();
        for (const auto& n : analysis.notes) {
            notes.push_back({
                {"id", n.id},
                {"startSample", n.startSample},
                {"endSample", n.endSample},
                {"meanMidiNote", n.meanMidiNote},
                {"pitchDriftCents", n.pitchDriftCents},
                {"vibratoRateHz", n.vibratoRateHz},
                {"vibratoDepthCents", n.vibratoDepthCents},
                {"confidence", n.confidence}
            });
        }
        json curve = json::array();
        const size_t step = std::max<size_t>(1, analysis.frames.size() / 600);
        for (size_t i = 0; i < analysis.frames.size(); i += step) {
            const auto& f = analysis.frames[i];
            curve.push_back({
                {"samplePos", f.samplePos},
                {"freqHz", f.freqHz},
                {"midiNote", f.midiNote},
                {"confidence", f.confidence},
                {"voiced", f.voiced}
            });
        }
        return okResp({
            {"sampleRate", analysis.sampleRate},
            {"detectedKeyRoot", analysis.detectedKeyRoot},
            {"detectedIsMinor", analysis.detectedIsMinor},
            {"notes", notes},
            {"pitchCurve", curve}
        });
    }
    if (method == "vocal.renderPitchCorrection") {
        const std::string sourceId = params.value("sourceId", "");
        const std::string outputPath = params.value("outputPath", "");
        const json cfgJ = params.contains("config") && params["config"].is_object() ? params["config"] : json::object();
        PitchCorrectionConfig cfg;
        cfg.keyRoot = cfgJ.value("keyRoot", 0);
        cfg.scaleMask = static_cast<uint16_t>(cfgJ.value("scaleMask", static_cast<int>(scale_masks::kChromatic)));
        cfg.strength = cfgJ.value("strength", 0.85f);
        cfg.retuneSpeedMs = cfgJ.value("retuneSpeedMs", 25.0f);
        cfg.humanize = cfgJ.value("humanize", 0.25f);
        cfg.formantShiftSemitones = cfgJ.value("formantShiftSemitones", 0.0f);
        cfg.preserveFormants = cfgJ.value("preserveFormants", true);
        cfg.vibratoScale = cfgJ.value("vibratoScale", 1.0f);
        if (cfgJ.contains("noteEdits") && cfgJ["noteEdits"].is_array()) {
            for (const auto& ej : cfgJ["noteEdits"]) {
                NoteEditOverride ed;
                ed.noteId = ej.value("noteId", 0u);
                ed.pitchShiftSemitones = ej.value("pitchShiftSemitones", 0.0f);
                ed.fineCents = ej.value("fineCents", 0.0f);
                ed.vibratoDepthScale = ej.value("vibratoDepthScale", 1.0f);
                ed.formantShiftSemitones = ej.value("formantShiftSemitones", 0.0f);
                ed.bypass = ej.value("bypass", false);
                cfg.noteEdits.push_back(ed);
            }
        }
        size_t framesOut = 0;
        std::string err;
        if (!engine_.renderPitchCorrectedWav(sourceId, outputPath, cfg, framesOut, err)) {
            return errResp("pitch_render_error", err);
        }
        return okResp({{"outputPath", outputPath}, {"frameCount", framesOut}});
    }
    if (method == "vocal.timeStretch") {
        const std::string sourceId = params.value("sourceId", "");
        const std::string outputPath = params.value("outputPath", "");
        const double ratio = params.value("stretchRatio", 1.0);
        const bool preservePitch = params.value("preservePitch", true);
        size_t framesOut = 0;
        std::string err;
        if (!engine_.timeStretchWav(sourceId, outputPath, ratio, preservePitch, framesOut, err)) {
            return errResp("timestretch_error", err);
        }
        return okResp({{"outputPath", outputPath}, {"frameCount", framesOut}});
    }
    if (method == "vocal.alignToReference") {
        const std::string tgt = params.value("targetSourceId", "");
        const std::string ref = params.value("referenceSourceId", "");
        const std::string out = params.value("outputPath", "");
        double shiftMs = 0.0;
        size_t framesOut = 0;
        std::string err;
        if (!engine_.alignSourceToReferenceWav(tgt, ref, out, shiftMs, framesOut, err)) {
            return errResp("align_error", err);
        }
        return okResp({{"outputPath", out}, {"frameCount", framesOut}, {"estimatedShiftMs", shiftMs}});
    }
    if (method == "vocal.generateHarmony") {
        const std::string sourceId = params.value("sourceId", "");
        const std::string outputPath = params.value("outputPath", "");
        const std::string mode = params.value("mode", "harmony");
        const float spread = params.value("spread", 0.85f);
        const float humanize = params.value("humanize", 0.6f);
        const int choirCount = params.value("choirCount", 6);
        const int keyRoot = params.value("keyRoot", 0);
        const uint16_t scaleMask = static_cast<uint16_t>(params.value("scaleMask", static_cast<int>(scale_masks::kMajor)));
        std::vector<HarmonyVoiceConfig> voices;
        if (params.contains("voices") && params["voices"].is_array()) {
            for (const auto& vj : params["voices"]) {
                HarmonyVoiceConfig hv;
                hv.intervalSemitones = vj.value("intervalSemitones", 4);
                hv.scaleAware = vj.value("scaleAware", true);
                hv.keyRoot = vj.value("keyRoot", keyRoot);
                hv.scaleMask = static_cast<uint16_t>(vj.value("scaleMask", static_cast<int>(scaleMask)));
                hv.gainDb = vj.value("gainDb", -4.0f);
                hv.pan = vj.value("pan", 0.0f);
                hv.timingOffsetMs = vj.value("timingOffsetMs", 12.0f);
                hv.detuneCents = vj.value("detuneCents", 6.0f);
                hv.formantShiftSemitones = vj.value("formantShiftSemitones", 0.35f);
                voices.push_back(hv);
            }
        }
        size_t framesOut = 0;
        std::string err;
        if (!engine_.generateHarmonyWav(sourceId, outputPath, mode, voices, spread, humanize, choirCount, framesOut, err)) {
            return errResp("harmony_error", err);
        }
        return okResp({{"outputPath", outputPath}, {"frameCount", framesOut}});
    }
    if (method == "vocal.generateWarmupWav") {
        WarmupConfig cfg;
        cfg.rootMidi = params.value("rootMidi", 60);
        cfg.pattern = params.value("pattern", "five_tone");
        cfg.tempoBpm = params.value("tempoBpm", 100.0);
        cfg.sampleRate = params.value("sampleRate", 48000u);
        const std::string outputPath = params.value("outputPath", "");
        size_t framesOut = 0;
        std::string err;
        if (!engine_.generateWarmupWav(cfg, outputPath, framesOut, err)) {
            return errResp("warmup_error", err);
        }
        return okResp({{"outputPath", outputPath}, {"frameCount", framesOut}});
    }
    return errResp("unknown_method", "Unknown vocal RPC method: " + method);
}

std::string LocalRpcServer::handleMasteringAndAnalysisRpc(
    const std::string& method,
    const std::string& paramsJson,
    const std::string& idJson
) {
    const json id = json::parse(idJson);
    const json params = json::parse(paramsJson);
    auto okResp = [&](const json& res) {
        return json({{"id", id}, {"ok", true}, {"result", res}}).dump();
    };
    auto errResp = [&](const std::string& code, const std::string& msg) {
        return json({{"id", id}, {"ok", false}, {"error", {{"code", code}, {"message", msg}}}}).dump();
    };

    if (method == "audio.analyzeSong") {
        const std::string sourceId = params.value("sourceId", "");
        SongAnalysisResult res;
        std::string err;
        if (!engine_.analyzeSongSource(sourceId, res, err)) {
            return errResp("song_analysis_error", err);
        }
        return okResp(songAnalysisToJson(res));
    }
    if (method == "audio.measureMixLoudness") {
        SongAnalysisResult res;
        std::string err;
        if (!engine_.measureMixLoudness(res, err)) {
            return errResp("mix_measure_error", err);
        }
        return okResp(songAnalysisToJson(res));
    }
    if (method == "audio.exportMastered") {
        ExportWavRequest er;
        er.outputPath = params.value("outputPath", "");
        er.sampleRate = params.value("sampleRate", 48000u);
        er.bitDepth = parseBitDepth(params.value("bitDepth", 24));
        er.channels = params.value("channels", 2u);
        er.applyDither = params.value("applyDither", true);
        er.startSample = params.value("startSample", int64_t{0});
        er.endSample = params.value("endSample", int64_t{-1});
        er.targetLufs = params.value("targetLufs", 0.0f);
        er.ceilingDb = params.value("ceilingDb", -1.0f);

        const auto res = engine_.exportWav(er, nullptr);
        if (!res.ok) return errResp("export_error", res.errorMessage);
        return okResp({
            {"outputPath", res.outputPath},
            {"framesExported", res.framesExported},
            {"durationSeconds", res.durationSeconds}
        });
    }
    return errResp("unknown_method", "Unknown RPC method: " + method);
}

std::string LocalRpcServer::handleMidiAndBatchRpc(
    const std::string& method,
    const std::string& paramsJson,
    const std::string& idJson
) {
    const json id = json::parse(idJson);
    const json params = json::parse(paramsJson);
    auto okResp = [&](const json& res) {
        return json({{"id", id}, {"ok", true}, {"result", res}}).dump();
    };
    auto errResp = [&](const std::string& code, const std::string& msg) {
        return json({{"id", id}, {"ok", false}, {"error", {{"code", code}, {"message", msg}}}}).dump();
    };

    if (method == "midi.extractFromSource") {
        const std::string sourceId = params.value("sourceId", "");
        const std::string outputMidiPath = params.value("outputMidiPath", "");
        const double tempoBpm = params.value("tempoBpm", 120.0);
        std::vector<MidiNoteEvent> notes;
        std::string err;
        if (!engine_.extractMidiFromSource(sourceId, outputMidiPath, tempoBpm, notes, err)) {
            return errResp("midi_extract_error", err);
        }
        json arr = json::array();
        for (const auto& n : notes) {
            arr.push_back({
                {"noteNumber", n.noteNumber},
                {"velocity", n.velocity},
                {"startSec", n.startSec},
                {"durationSec", n.durationSec}
            });
        }
        return okResp({{"outputMidiPath", outputMidiPath}, {"notes", arr}});
    }
    if (method == "midi.renderToWav") {
        const std::string instrument = params.value("instrument", "piano");
        const uint32_t sr = params.value("sampleRate", 48000u);
        const std::string outputPath = params.value("outputPath", "");
        std::vector<MidiNoteEvent> notes;
        if (params.contains("notes") && params["notes"].is_array()) {
            for (const auto& nj : params["notes"]) {
                MidiNoteEvent ev;
                ev.noteNumber = nj.value("noteNumber", 60);
                ev.velocity = nj.value("velocity", 100);
                ev.startSec = nj.value("startSec", 0.0);
                ev.durationSec = nj.value("durationSec", 0.5);
                notes.push_back(ev);
            }
        }
        size_t framesOut = 0;
        std::string err;
        if (!engine_.renderMidiToWav(notes, instrument, sr, outputPath, framesOut, err)) {
            return errResp("midi_render_error", err);
        }
        return okResp({{"outputPath", outputPath}, {"frameCount", framesOut}});
    }
    if (method == "audio.batchExportStems") {
        const std::string outputDir = params.value("outputDir", "");
        const uint32_t sr = params.value("sampleRate", 48000u);
        const BitDepth bd = parseBitDepth(params.value("bitDepth", 24));
        const float targetLufs = params.value("targetLufs", 0.0f);
        std::vector<std::string> files;
        std::string err;
        if (!engine_.batchExportStems(outputDir, sr, bd, targetLufs, files, err)) {
            return errResp("batch_export_error", err);
        }
        return okResp({{"outputDir", outputDir}, {"exportedFiles", files}});
    }
    return errResp("unknown_method", "Unknown MIDI/batch RPC method: " + method);
}

std::string LocalRpcServer::handleRequestLine(const std::string& line) {
    json req;
    try {
        req = json::parse(line);
    } catch (const std::exception& e) {
        return json({{"id", nullptr}, {"ok", false}, {"error", {{"code", "parse_error"}, {"message", e.what()}}}}).dump();
    }

    const json id = req.contains("id") ? req["id"] : json(nullptr);
    const std::string tok = req.value("token", "");
    if (tok != token_) {
        return json({{"id", id}, {"ok", false}, {"error", {{"code", "unauthorized"}, {"message", "Invalid session token"}}}}).dump();
    }

    const std::string method = req.value("method", "");
    const json params = req.contains("params") && req["params"].is_object() ? req["params"] : json::object();

    auto okResp = [&](const json& res) {
        return json({{"id", id}, {"ok", true}, {"result", res}}).dump();
    };
    auto errResp = [&](const std::string& code, const std::string& msg) {
        return json({{"id", id}, {"ok", false}, {"error", {{"code", code}, {"message", msg}}}}).dump();
    };

    try {
        if (method == "engine.ping") {
            return okResp({{"pong", true}, {"version", "0.1.0"}});
        }
        if (method == "engine.shutdown") {
            requestShutdown();
            return okResp({{"shuttingDown", true}});
        }
        if (method == "telemetry.get") {
            return okResp(telemetryToJson(engine_.getTelemetry()));
        }
        if (method == "device.list") {
            const AudioApi api = parseApi(params.value("api", "wasapi_shared"));
            const auto res = engine_.listDevices(api);
            json inputs = json::array();
            for (const auto& d : res.inputs) {
                inputs.push_back({{"id", d.id}, {"name", d.name}, {"api", apiToString(d.api)}, {"isDefault", d.isDefault}, {"maxChannels", d.maxChannels}});
            }
            json outputs = json::array();
            for (const auto& d : res.outputs) {
                outputs.push_back({{"id", d.id}, {"name", d.name}, {"api", apiToString(d.api)}, {"isDefault", d.isDefault}, {"maxChannels", d.maxChannels}});
            }
            json asio = json::array();
            for (const auto& a : res.asioDrivers) {
                asio.push_back({{"name", a.name}, {"clsid", a.clsid}});
            }
            return okResp({
                {"inputs", inputs},
                {"outputs", outputs},
                {"asioDrivers", asio},
                {"asioSdkBound", res.asioSdkBound},
                {"note", res.note}
            });
        }
        if (method == "device.configure" || method == "device.test") {
            AudioDeviceConfig cfg;
            cfg.api = parseApi(params.value("api", "wasapi_shared"));
            cfg.inputDeviceId = params.value("inputDeviceId", "");
            cfg.outputDeviceId = params.value("outputDeviceId", "");
            cfg.sampleRate = params.value("sampleRate", 48000u);
            cfg.bufferSizeFrames = params.value("bufferSizeFrames", 256u);
            cfg.inputChannels = params.value("inputChannels", 1u);
            cfg.outputChannels = params.value("outputChannels", 2u);
            cfg.enableInput = params.value("enableInput", true);

            if (method == "device.configure") {
                std::string err;
                if (!engine_.configureDevice(cfg, err)) {
                    return errResp("device_error", err);
                }
                return okResp({{"configured", true}, {"latencyMs", engine_.getTelemetry().estimatedLatencyMs}});
            } else {
                const auto tr = engine_.testDevice(cfg);
                return okResp({
                    {"ok", tr.ok},
                    {"api", apiToString(tr.api)},
                    {"sampleRate", tr.sampleRate},
                    {"bufferSizeFrames", tr.bufferSizeFrames},
                    {"measuredLatencyMs", tr.measuredLatencyMs},
                    {"avgCallbackIntervalMs", tr.avgCallbackIntervalMs},
                    {"maxJitterMs", tr.maxJitterMs},
                    {"callbacksObserved", tr.callbacksObserved},
                    {"xrunsObserved", tr.xrunsObserved},
                    {"recommendation", tr.recommendation},
                    {"errorMessage", tr.errorMessage}
                });
            }
        }
        if (method == "transport.play") {
            engine_.play();
            return okResp({{"isPlaying", true}});
        }
        if (method == "transport.pause") {
            engine_.pause();
            return okResp({{"isPlaying", false}});
        }
        if (method == "transport.stop") {
            engine_.stop();
            return okResp({{"isPlaying", false}, {"playheadSamples", 0}});
        }
        if (method == "transport.seek") {
            engine_.seek(params.value("samplePos", int64_t{0}));
            return okResp({{"playheadSamples", engine_.getTelemetry().playheadSamples}});
        }
        if (method == "transport.setLoop") {
            engine_.setLoop(
                params.value("enabled", false),
                params.value("startSamples", int64_t{0}),
                params.value("endSamples", int64_t{0})
            );
            return okResp({{"updated", true}});
        }
        if (method == "transport.setMetronome") {
            engine_.setMetronome(
                params.value("enabled", false),
                params.value("volumeDb", -6.0f),
                params.value("tempoBpm", 120.0)
            );
            return okResp({{"updated", true}});
        }
        if (method == "record.start") {
            const std::string wavPath = params.value("outputPath", "");
            const uint64_t trackId = params.value("trackId", uint64_t{0});
            std::string err;
            if (!engine_.startRecording(wavPath, trackId, err)) {
                return errResp("record_error", err);
            }
            return okResp({{"recording", true}, {"outputPath", wavPath}});
        }
        if (method == "record.stop") {
            const bool loadSource = params.value("loadIntoSourceCache", true);
            const std::string newSourceId = params.value("sourceId", "");
            const auto res = engine_.stopRecording(loadSource, newSourceId);
            if (!res.ok) return errResp("record_stop_error", res.errorMessage);
            return okResp({
                {"filePath", res.filePath},
                {"framesWritten", res.framesWritten},
                {"droppedFrames", res.droppedFrames}
            });
        }
        if (method == "audio.loadSource") {
            const std::string sourceId = params.value("sourceId", "");
            const std::string filePath = params.value("filePath", "");
            std::string err;
            size_t frames = 0;
            uint32_t origRate = 0;
            if (!engine_.loadSource(sourceId, filePath, err, frames, origRate)) {
                return errResp("load_source_error", err);
            }
            return okResp({{"sourceId", sourceId}, {"frameCount", frames}, {"originalSampleRate", origRate}});
        }
        if (method == "audio.getPeaks") {
            const std::string sourceId = params.value("sourceId", "");
            const int64_t startSample = params.value("startSample", int64_t{0});
            const int64_t endSample = params.value("endSample", int64_t{-1});
            const uint32_t numBins = params.value("numBins", 512u);
            std::vector<PeakPair> peaks;
            if (!engine_.getPeaks(sourceId, startSample, endSample, numBins, peaks)) {
                return errResp("source_not_found", "Source not loaded: " + sourceId);
            }
            json arr = json::array();
            for (const auto& p : peaks) {
                arr.push_back({ p.min, p.max });
            }
            return okResp({{"peaks", arr}});
        }
        if (method == "project.syncGraph") {
            const uint32_t sr = params.value("sampleRate", 48000u);
            const double bpm = params.value("tempoBpm", 120.0);
            const bool metroOn = params.value("metronomeEnabled", false);
            const float metroDb = params.value("metronomeVolumeDb", -6.0f);
            const bool loopOn = params.value("loopEnabled", false);
            const int64_t loopStart = params.value("loopStartSamples", int64_t{0});
            const int64_t loopEnd = params.value("loopEndSamples", int64_t{0});
            const float masterDb = params.value("masterVolumeDb", 0.0f);
            const bool refAudition = params.value("referenceAuditionActive", false);
            const MasteringParams mastering = (params.contains("mastering") && params["mastering"].is_object())
                ? parseMasteringJson(params["mastering"])
                : MasteringParams{};

            std::vector<TrackState> tracks;
            if (params.contains("tracks") && params["tracks"].is_array()) {
                for (const auto& tj : params["tracks"]) {
                    TrackState t;
                    t.id = tj.value("id", uint64_t{0});
                    t.name = tj.value("name", "");
                    t.volumeDb = tj.value("volumeDb", 0.0f);
                    t.pan = tj.value("pan", 0.0f);
                    t.mute = tj.value("mute", false);
                    t.solo = tj.value("solo", false);
                    t.armed = tj.value("armed", false);
                    t.monitorInput = tj.value("monitorInput", false);
                    t.isReference = tj.value("isReference", false);
                    t.inputGainDb = tj.value("inputGainDb", 0.0f);
                    t.sendReverb = tj.value("sendReverb", 0.0f);
                    t.sendDelay = tj.value("sendDelay", 0.0f);
                    if (tj.contains("automation") && tj["automation"].is_array()) {
                        for (const auto& aj : tj["automation"]) {
                            AutomationLane lane;
                            lane.param = aj.value("param", "");
                            if (aj.contains("points") && aj["points"].is_array()) {
                                for (const auto& pj : aj["points"]) {
                                    AutomationPoint pt;
                                    pt.samplePos = pj.value("samplePos", int64_t{0});
                                    pt.value = pj.value("value", 0.0f);
                                    lane.points.push_back(pt);
                                }
                            }
                            t.automation.push_back(std::move(lane));
                        }
                    }
                    if (tj.contains("effects") && tj["effects"].is_object()) {
                        const auto& ej = tj["effects"];
                        t.effects.bypassAll = ej.value("bypassAll", false);
                        if (ej.contains("gate") && ej["gate"].is_object()) {
                            const auto& g = ej["gate"];
                            t.effects.gate.enabled = g.value("enabled", false);
                            t.effects.gate.thresholdDb = g.value("thresholdDb", -48.0f);
                            t.effects.gate.attackMs = g.value("attackMs", 2.0f);
                            t.effects.gate.holdMs = g.value("holdMs", 60.0f);
                            t.effects.gate.releaseMs = g.value("releaseMs", 140.0f);
                            t.effects.gate.rangeDb = g.value("rangeDb", -36.0f);
                        }
                        if (ej.contains("eq") && ej["eq"].is_object()) {
                            const auto& q = ej["eq"];
                            t.effects.eq.enabled = q.value("enabled", false);
                            auto parseBand = [&](const char* key, EqBandParams& b) {
                                if (q.contains(key) && q[key].is_object()) {
                                    b.enabled = q[key].value("enabled", true);
                                    b.freqHz = q[key].value("freqHz", b.freqHz);
                                    b.gainDb = q[key].value("gainDb", 0.0);
                                    b.q = q[key].value("q", b.q);
                                }
                            };
                            parseBand("hpf", t.effects.eq.hpf);
                            parseBand("lowShelf", t.effects.eq.lowShelf);
                            parseBand("mid1", t.effects.eq.mid1);
                            parseBand("mid2", t.effects.eq.mid2);
                            parseBand("highShelf", t.effects.eq.highShelf);
                        }
                        if (ej.contains("deEsser") && ej["deEsser"].is_object()) {
                            const auto& d = ej["deEsser"];
                            t.effects.deEsser.enabled = d.value("enabled", false);
                            t.effects.deEsser.freqHz = d.value("freqHz", 6500.0f);
                            t.effects.deEsser.q = d.value("q", 2.2f);
                            t.effects.deEsser.thresholdDb = d.value("thresholdDb", -22.0f);
                            t.effects.deEsser.maxReductionDb = d.value("maxReductionDb", 8.0f);
                        }
                        if (ej.contains("compressor") && ej["compressor"].is_object()) {
                            const auto& c = ej["compressor"];
                            t.effects.compressor.enabled = c.value("enabled", false);
                            t.effects.compressor.thresholdDb = c.value("thresholdDb", -18.0f);
                            t.effects.compressor.ratio = c.value("ratio", 3.2f);
                            t.effects.compressor.attackMs = c.value("attackMs", 8.0f);
                            t.effects.compressor.releaseMs = c.value("releaseMs", 95.0f);
                            t.effects.compressor.kneeDb = c.value("kneeDb", 4.0f);
                            t.effects.compressor.makeupGainDb = c.value("makeupGainDb", 2.5f);
                            t.effects.compressor.wetDryMix = c.value("wetDryMix", 1.0f);
                        }
                        if (ej.contains("saturation") && ej["saturation"].is_object()) {
                            const auto& s = ej["saturation"];
                            t.effects.saturation.enabled = s.value("enabled", false);
                            t.effects.saturation.driveDb = s.value("driveDb", 3.0f);
                            t.effects.saturation.warmth = s.value("warmth", 0.3f);
                            t.effects.saturation.toneHz = s.value("toneHz", 14000.0f);
                            t.effects.saturation.wetDryMix = s.value("wetDryMix", 0.45f);
                        }
                        if (ej.contains("delay") && ej["delay"].is_object()) {
                            const auto& dl = ej["delay"];
                            t.effects.delay.enabled = dl.value("enabled", false);
                            t.effects.delay.delayMsL = dl.value("delayMsL", 240.0f);
                            t.effects.delay.delayMsR = dl.value("delayMsR", 360.0f);
                            t.effects.delay.pingPong = dl.value("pingPong", true);
                            t.effects.delay.feedback = dl.value("feedback", 0.25f);
                            t.effects.delay.lowCutHz = dl.value("lowCutHz", 250.0f);
                            t.effects.delay.highCutHz = dl.value("highCutHz", 5500.0f);
                            t.effects.delay.wetDryMix = dl.value("wetDryMix", 0.16f);
                        }
                        if (ej.contains("reverb") && ej["reverb"].is_object()) {
                            const auto& r = ej["reverb"];
                            t.effects.reverb.enabled = r.value("enabled", false);
                            t.effects.reverb.roomSize = r.value("roomSize", 0.55f);
                            t.effects.reverb.damping = r.value("damping", 0.45f);
                            t.effects.reverb.preDelayMs = r.value("preDelayMs", 22.0f);
                            t.effects.reverb.lowCutHz = r.value("lowCutHz", 180.0f);
                            t.effects.reverb.width = r.value("width", 0.85f);
                            t.effects.reverb.wetDryMix = r.value("wetDryMix", 0.20f);
                        }
                    }
                    if (tj.contains("clips") && tj["clips"].is_array()) {
                        for (const auto& cj : tj["clips"]) {
                            AudioClip c;
                            c.id = cj.value("id", uint64_t{0});
                            c.sourceId = cj.value("sourceId", "");
                            c.sourceOffsetSamples = cj.value("sourceOffsetSamples", int64_t{0});
                            c.timelineStartSamples = cj.value("timelineStartSamples", int64_t{0});
                            c.durationSamples = cj.value("durationSamples", int64_t{0});
                            c.gainDb = cj.value("gainDb", 0.0f);
                            c.fadeInSamples = cj.value("fadeInSamples", int64_t{0});
                            c.fadeOutSamples = cj.value("fadeOutSamples", int64_t{0});
                            c.fadeCurve = (cj.value("fadeCurve", "equal_power") == "linear")
                                ? ClipFadeCurve::Linear
                                : ClipFadeCurve::EqualPower;
                            c.muted = cj.value("muted", false);
                            t.clips.push_back(std::move(c));
                        }
                    }
                    tracks.push_back(std::move(t));
                }
            }

            engine_.updateProjectGraph(
                sr,
                bpm,
                metroOn,
                metroDb,
                loopOn,
                loopStart,
                loopEnd,
                masterDb,
                std::move(tracks),
                mastering,
                refAudition
            );
            return okResp({{"synced", true}});
        }
        if (method == "audio.analyzeSong" || method == "audio.measureMixLoudness" || method == "audio.exportMastered") {
            return handleMasteringAndAnalysisRpc(method, params.dump(), id.dump());
        }
        if (method == "audio.exportWav") {
            ExportWavRequest er;
            er.outputPath = params.value("outputPath", "");
            er.sampleRate = params.value("sampleRate", 48000u);
            er.bitDepth = parseBitDepth(params.value("bitDepth", 24));
            er.channels = params.value("channels", 2u);
            er.applyDither = params.value("applyDither", true);
            er.startSample = params.value("startSample", int64_t{0});
            er.endSample = params.value("endSample", int64_t{-1});

            const auto res = engine_.exportWav(er, nullptr);
            if (!res.ok) return errResp("export_error", res.errorMessage);
            return okResp({
                {"outputPath", res.outputPath},
                {"framesExported", res.framesExported},
                {"durationSeconds", res.durationSeconds}
            });
        }
        if (method == "audio.analyzeClipMetrics") {
            const std::string sourceId = params.value("sourceId", "");
            const int64_t startSample = params.value("startSample", int64_t{0});
            const int64_t endSample = params.value("endSample", int64_t{-1});
            ClipAnalysisMetrics m;
            if (!engine_.analyzeClipMetrics(sourceId, startSample, endSample, m)) {
                return errResp("source_not_found", "Source not loaded: " + sourceId);
            }
            return okResp({
                {"peakDb", m.peakDb},
                {"rmsDb", m.rmsDb},
                {"clippingSamples", m.clippingSamples},
                {"noiseFloorDb", m.estimatedNoiseFloorDb},
                {"silenceRatio", m.silenceRatio}
            });
        }
        if (method == "audio.denoiseWav") {
            const std::string inputPath = params.value("inputPath", "");
            const std::string outputPath = params.value("outputPath", "");
            const int64_t noiseStart = params.value("noiseStartSample", int64_t{0});
            const int64_t noiseEnd = params.value("noiseEndSample", int64_t{0});
            const float strength = params.value("strength", 0.7f);
            const float floorDb = params.value("floorDb", -28.0f);
            std::string err;
            const auto res = engine_.denoiseWavFile(inputPath, outputPath, noiseStart, noiseEnd, strength, floorDb, err);
            if (!res.ok) return errResp("denoise_error", err);
            return okResp({
                {"outputPath", outputPath},
                {"frameCount", res.cleanedBuffer.frameCount},
                {"inputNoiseFloorDb", res.estimatedInputNoiseFloorDb},
                {"outputNoiseFloorDb", res.estimatedOutputNoiseFloorDb},
                {"snrImprovementDb", res.estimatedSnrImprovementDb}
            });
        }
        if (method.rfind("vocal.", 0) == 0) {
            return handleVocalRpc(method, params.dump(), id.dump());
        }
        if (method.rfind("midi.", 0) == 0 || method == "audio.batchExportStems") {
            return handleMidiAndBatchRpc(method, params.dump(), id.dump());
        }
        return errResp("unknown_method", "Unknown RPC method: " + method);
    } catch (const std::exception& e) {
        return errResp("internal_error", e.what());
    }
}

} // namespace vb
