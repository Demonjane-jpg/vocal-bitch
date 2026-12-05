#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#endif

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>
#include <nlohmann/json.hpp>

#include "vb/core/SpscRingBuffer.h"
#include "vb/core/Types.h"
#include "vb/core/Utf8Path.h"
#include "vb/dsp/AlgorithmicReverb.h"
#include "vb/dsp/MasteringChain.h"
#include "vb/dsp/StereoDelay.h"
#include "vb/dsp/TrackEffectsChain.h"
#include "vb/io/WavIO.h"
#include "vb/ipc/LocalRpcServer.h"
#include "vb/midi/MidiEngine.h"
#include "vb/pitch/PitchDetector.h"
#include "vb/pitch/VocalPitchProcessor.h"
#include "vb/pitch/VocalTimeStretcher.h"
#include "vb/timeline/AudioEngine.h"
#include "vb/timeline/OfflineRenderer.h"
#include "vb/timeline/TimelineRenderer.h"

#include <atomic>
#include <chrono>
#include <cmath>
#include <filesystem>
#include <limits>
#include <string>
#include <thread>
#include <vector>

using namespace vb;

namespace {

bool allFinite(const std::vector<float>& v) {
    for (float x : v) {
        if (!std::isfinite(x)) return false;
    }
    return true;
}

AudioBuffer makeSine(uint32_t sr, uint32_t ch, size_t frames, double freqHz, float amp = 0.5f) {
    AudioBuffer b;
    b.sampleRate = sr;
    b.channels = ch;
    b.frameCount = frames;
    b.samples.resize(frames * ch);
    for (size_t i = 0; i < frames; ++i) {
        const float s = amp * static_cast<float>(std::sin(2.0 * kPiD * freqHz * static_cast<double>(i) / static_cast<double>(sr)));
        for (uint32_t c = 0; c < ch; ++c) {
            b.samples[i * ch + c] = s;
        }
    }
    return b;
}

std::filesystem::path makeTempDir(const std::string& tag) {
    const auto base = std::filesystem::temp_directory_path() / ("vb_stress_" + tag + "_" +
        std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
    std::filesystem::create_directories(base);
    return base;
}

#ifdef _WIN32
SOCKET connectLoopback(uint16_t port) {
    SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (s == INVALID_SOCKET) return INVALID_SOCKET;
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons(port);
    if (connect(s, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == SOCKET_ERROR) {
        closesocket(s);
        return INVALID_SOCKET;
    }
    DWORD timeoutMs = 4000;
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&timeoutMs), sizeof(timeoutMs));
    return s;
}

std::string sendLineAndRecv(SOCKET s, const std::string& line) {
    const std::string payload = line + "\n";
    send(s, payload.data(), static_cast<int>(payload.size()), 0);
    std::string out;
    char ch = 0;
    while (recv(s, &ch, 1, 0) == 1) {
        if (ch == '\n') break;
        out.push_back(ch);
    }
    return out;
}
#endif

} // namespace

TEST_CASE("SpscRingBuffer honors exact usable capacity and null pointers", "[stress][ring]") {
    for (size_t req : { size_t{1}, size_t{2}, size_t{4}, size_t{16}, size_t{1024} }) {
        SpscRingBuffer<float> rb(req);
        REQUIRE(rb.capacity() >= req);
        std::vector<float> in(req, 1.25f);
        std::vector<float> out(req, 0.0f);
        REQUIRE(rb.push(nullptr, 4) == 0);
        REQUIRE(rb.pop(nullptr, 4) == 0);
        REQUIRE(rb.push(in.data(), req) == req);
        REQUIRE(rb.availableToRead() == req);
        REQUIRE(rb.pop(out.data(), req) == req);
        REQUIRE(out.front() == Catch::Approx(1.25f));
        REQUIRE(out.back() == Catch::Approx(1.25f));
    }
}

TEST_CASE("DSP chains sanitize NaN/Inf/subnormals across all rates and oversized blocks", "[stress][dsp]") {
    const float qnan = std::numeric_limits<float>::quiet_NaN();
    const float pinf = std::numeric_limits<float>::infinity();
    const float ninf = -std::numeric_limits<float>::infinity();
    const float subn = 1e-40f;

    for (uint32_t sr : { 44100u, 48000u, 96000u, 192000u }) {
        TrackEffectsChain fx;
        fx.prepare(sr);
        TrackEffectsParams p;
        p.gate.enabled = true;
        p.eq.enabled = true;
        p.eq.hpf.enabled = true;
        p.eq.lowShelf.gainDb = 3.0;
        p.eq.mid1.gainDb = -2.5;
        p.eq.highShelf.gainDb = 4.0;
        p.deEsser.enabled = true;
        p.compressor.enabled = true;
        p.saturation.enabled = true;
        p.saturation.driveDb = 12.0f;
        p.delay.enabled = true;
        p.reverb.enabled = true;
        fx.setParams(p);

        MasteringChain mc;
        mc.prepare(sr);
        MasteringParams mp;
        mp.eq.enabled = true;
        mp.multiband.enabled = true;
        mp.imager.enabled = true;
        mp.imager.width = 1.4f;
        mp.limiter.enabled = true;
        mp.limiter.ceilingDb = -1.0f;
        mp.limiter.driveDb = 6.0f;
        mc.setParams(mp);

        for (size_t n : { size_t{0}, size_t{1}, size_t{137}, size_t{12000} }) {
            std::vector<float> buf(n * 2, 0.25f);
            if (n > 0) {
                buf[0] = qnan;
                buf[1] = pinf;
            }
            if (n > 4) {
                buf[4] = ninf;
                buf[5] = subn;
            }
            float gr = 0.0f;
            fx.processBlock(buf.data(), n, gr);
            REQUIRE(std::isfinite(gr));
            REQUIRE(allFinite(buf));

            float limGr = 0.0f, tp = -90.0f, mL = -70.0f, sL = -70.0f;
            mc.processBlock(buf.data(), n, limGr, tp, mL, sL);
            REQUIRE(std::isfinite(limGr));
            REQUIRE(std::isfinite(tp));
            REQUIRE(std::isfinite(mL));
            REQUIRE(std::isfinite(sL));
            REQUIRE(allFinite(buf));
        }
    }
}

TEST_CASE("Aux 100% wet reverb and delay have zero dry impulse leak", "[stress][dsp]") {
    constexpr uint32_t sr = 48000;
    AlgorithmicReverb rev;
    rev.prepare(sr);
    AlgorithmicReverbParams rp;
    rp.enabled = true;
    rp.preDelayMs = 20.0f;
    rp.wetDryMix = 1.0f;
    rev.setParams(rp);

    std::vector<float> imp(128 * 2, 0.0f);
    imp[0] = 1.0f;
    imp[1] = 1.0f;
    rev.processBlock(imp.data(), 128);
    // First sample must be strictly silent (20 ms pre-delay = 960 samples)
    REQUIRE(std::abs(imp[0]) < 1e-6f);
    REQUIRE(std::abs(imp[1]) < 1e-6f);

    StereoDelay dly;
    dly.prepare(sr);
    StereoDelayParams dp;
    dp.enabled = true;
    dp.delayMsL = 50.0f;
    dp.delayMsR = 75.0f;
    dp.wetDryMix = 1.0f;
    dly.setParams(dp);

    std::vector<float> imp2(128 * 2, 0.0f);
    imp2[0] = 1.0f;
    imp2[1] = 1.0f;
    dly.processBlock(imp2.data(), 128);
    REQUIRE(std::abs(imp2[0]) < 1e-6f);
    REQUIRE(std::abs(imp2[1]) < 1e-6f);
}

TEST_CASE("MasteringChain LR4 crossover is magnitude-flat and lookahead catches spikes", "[stress][mastering]") {
    constexpr uint32_t sr = 48000;
    MasteringChain mc;
    mc.prepare(sr);
    MasteringParams mp;
    mp.multiband.enabled = true;
    mp.multiband.low = { 0.0f, 1.0f, 0.0f };
    mp.multiband.mid = { 0.0f, 1.0f, 0.0f };
    mp.multiband.high = { 0.0f, 1.0f, 0.0f };
    mc.setParams(mp);

    // Check near both crossover frequencies (220 Hz and 3200 Hz)
    for (double f : { 100.0, 220.0, 1000.0, 3200.0, 8000.0 }) {
        mc.reset();
        AudioBuffer sine = makeSine(sr, 2, 8192, f, 0.25f);
        float gr = 0.0f, tp = -90.0f, mL = -70.0f, sL = -70.0f;
        mc.processBlock(sine.samples.data(), sine.frameCount, gr, tp, mL, sL);
        double sq = 0.0;
        for (size_t i = 4096; i < 8192; ++i) {
            sq += static_cast<double>(sine.samples[i * 2]) * sine.samples[i * 2];
        }
        const double outRms = std::sqrt(sq / 4096.0);
        const double inRms = 0.25 / std::sqrt(2.0);
        const double errDb = std::abs(20.0 * std::log10(outRms / inRms));
        REQUIRE(errDb < 0.75);
    }

    // Lookahead limiter catches sudden +12 dB spike cleanly
    MasteringChain lim;
    lim.prepare(sr);
    MasteringParams lp;
    lp.limiter.enabled = true;
    lp.limiter.ceilingDb = -1.0f;
    lim.setParams(lp);
    REQUIRE(lim.latencySamples() > 0);

    std::vector<float> burst(2048 * 2, 0.0f);
    for (size_t i = 400; i < 420; ++i) {
        burst[i * 2 + 0] = 4.0f;
        burst[i * 2 + 1] = -4.0f;
    }
    float gr = 0.0f, tp = -90.0f, mL = -70.0f, sL = -70.0f;
    lim.processBlock(burst.data(), 2048, gr, tp, mL, sL);
    const float ceilLin = dbToLinear(-1.0f);
    float maxOut = 0.0f;
    for (float s : burst) maxOut = std::max(maxOut, std::abs(s));
    REQUIRE(maxOut <= ceilLin * 1.02f);
    REQUIRE(gr > 6.0f);
}

TEST_CASE("PitchDetector YIN parabolic interpolation accuracy and edge guards", "[stress][pitch]") {
    constexpr uint32_t sr = 48000;
    // 1000 Hz at 48 kHz gives lag 48.0; pick 1013.5 Hz (fractional lag ~47.36) to exercise parabolic fit!
    AudioBuffer tone = makeSine(sr, 1, 24000, 1013.5, 0.6f);
    const auto res = PitchDetector::analyzePitch(tone);
    REQUIRE(!res.frames.empty());
    double sumHz = 0.0;
    int cnt = 0;
    for (const auto& f : res.frames) {
        if (f.voiced) {
            sumHz += f.freqHz;
            cnt++;
        }
    }
    REQUIRE(cnt > 10);
    const double meanHz = sumHz / cnt;
    const double errCents = std::abs(1200.0 * std::log2(meanHz / 1013.5));
    REQUIRE(errCents < 3.5);

    // Tiny / zero windowSamples & hopSamples must not crash or hang
    const auto tiny0 = PitchDetector::analyzePitch(tone, 0, 0);
    const auto tiny2 = PitchDetector::analyzePitch(tone, 1, 2);
    REQUIRE(tiny0.sampleRate == sr);
    REQUIRE(tiny2.sampleRate == sr);
}

TEST_CASE("VocalPitchProcessor and VocalTimeStretcher handle NaN, bad FFT size, and silence", "[stress][pitch]") {
    AudioBuffer tone = makeSine(48000, 1, 4096, 220.0, 0.4f);
    const float qnan = std::numeric_limits<float>::quiet_NaN();
    std::vector<float> badPitch(32, qnan);
    std::vector<float> badFormant(32, -5.0f);
    // Non-power-of-2 fftSize (1500) and NaN ratios must stay safe and finite
    const AudioBuffer shifted = VocalPitchProcessor::renderWithRatioCurves(tone, badPitch, badFormant, 256, 1500);
    REQUIRE(allFinite(shifted.samples));

    const AudioBuffer stretched = VocalTimeStretcher::timeStretch(tone, static_cast<double>(qnan), true);
    REQUIRE(stretched.frameCount > 0);
    REQUIRE(allFinite(stretched.samples));

    // Silent alignVocalToReference must report 0 ms shift (not -500 ms boundary)
    AudioBuffer silence1 = makeSine(48000, 1, 24000, 220.0, 0.0f);
    AudioBuffer silence2 = makeSine(48000, 1, 24000, 220.0, 0.0f);
    const auto aligned = VocalTimeStretcher::alignVocalToReference(silence1, silence2);
    REQUIRE(aligned.ok);
    REQUIRE(std::abs(aligned.estimatedGlobalShiftMs) < 0.01);
}

TEST_CASE("TimelineRenderer reclaims FX slots past 64 tracks and decays aux reverb tail", "[stress][timeline]") {
    TimelineRenderer renderer(48000);
    auto src = std::make_shared<AudioBuffer>(makeSine(48000, 2, 48000, 440.0, 0.5f));
    MetronomeState metro{};
    RenderBlockStats stats{};
    std::vector<float> out(512 * 2, 0.0f);

    // Churn 100 distinct track IDs sequentially (> kMaxTelemetryTracks = 64)
    for (uint64_t tid = 1; tid <= 100; ++tid) {
        EngineSnapshot snap;
        snap.version = tid;
        snap.sampleRate = 48000;
        snap.sources["s1"] = src;
        TrackState tr;
        tr.id = tid;
        tr.effects.eq.enabled = true;
        tr.effects.eq.lowShelf.gainDb = 3.0;
        AudioClip c;
        c.id = tid;
        c.sourceId = "s1";
        c.durationSamples = 48000;
        tr.clips.push_back(c);
        snap.tracks.push_back(tr);
        renderer.renderBlock(snap, 0, out.data(), 512, stats, metro, false);
        REQUIRE(allFinite(out));
        REQUIRE(stats.masterPeakL > 0.1f);
    }

    // Aux reverb tail decay: drive sendReverb=1.0 for 4096 frames, then drop sendReverb=0.0 and mute clips
    TimelineRenderer tailRenderer(48000);
    EngineSnapshot sendSnap;
    sendSnap.version = 1;
    sendSnap.sampleRate = 48000;
    sendSnap.sources["s1"] = src;
    TrackState t;
    t.id = 1;
    t.sendReverb = 1.0f;
    AudioClip c;
    c.id = 1;
    c.sourceId = "s1";
    c.durationSamples = 48000;
    t.clips.push_back(c);
    sendSnap.tracks.push_back(t);

    std::vector<float> bigOut(4096 * 2, 0.0f);
    tailRenderer.renderBlock(sendSnap, 0, bigOut.data(), 4096, stats, metro, false);

    // Drop send to 0 and remove clip: reverb tail must continue ringing smoothly instead of hard-cutting to 0
    sendSnap.version = 2;
    sendSnap.tracks[0].sendReverb = 0.0f;
    sendSnap.tracks[0].clips.clear();
    tailRenderer.renderBlock(sendSnap, 4096, out.data(), 512, stats, metro, false);
    REQUIRE(stats.masterPeakL > 1e-4f);

    // Oversized block (> 8192 frames) renders cleanly without truncation
    std::vector<float> hugeOut(12000 * 2, 0.0f);
    sendSnap.version = 3;
    sendSnap.tracks[0].clips.push_back(c);
    tailRenderer.renderBlock(sendSnap, 0, hugeOut.data(), 12000, stats, metro, false);
    REQUIRE(allFinite(hugeOut));
    // Verify tail beyond frame 8192 is non-zero
    float tailPeak = 0.0f;
    for (size_t i = 9000 * 2; i < 12000 * 2; ++i) tailPeak = std::max(tailPeak, std::abs(hugeOut[i]));
    REQUIRE(tailPeak > 0.1f);
}

TEST_CASE("Unicode UTF-8 WAV and MIDI round-trip plus duplicate stem disambiguation", "[stress][io]") {
    const auto dir = makeTempDir("unicode");
    const std::string wavPath = pathToUtf8(dir / pathFromUtf8("caf\xC3\xA9_\xE6\x97\xA5\xE6\x9C\xAC\xE8\xAA\x9E.wav"));
    const std::string midPath = pathToUtf8(dir / pathFromUtf8("m\xC3\xA9lodie_\xE6\xAD\x8C.mid"));

    AudioBuffer tone = makeSine(48000, 2, 4800, 330.0, 0.4f);
    const auto wr = writeWavFile(wavPath, tone, BitDepth::Int24, false);
    REQUIRE(wr.ok);
    const auto rd = readWavFile(wavPath, 48000);
    REQUIRE(rd.ok);
    REQUIRE(rd.buffer.frameCount == 4800);

    // Short synth_pad note (< attackFrames) + MIDI write round-trip
    std::vector<MidiNoteEvent> notes = {
        { 60, 100, 0.0, 0.02 }, // shorter than pad attack
        { 64, 90, 0.1, 0.25 }
    };
    std::string err;
    REQUIRE(MidiEngine::writeStandardMidiFile(midPath, notes, 120.0, err));
    const AudioBuffer pad = MidiEngine::synthesizeMidiNotes(notes, "synth_pad", 48000);
    REQUIRE(pad.frameCount > 0);
    REQUIRE(allFinite(pad.samples));

    // Batch export disambiguates duplicate names & reserved MASTER name
    AudioEngine eng;
    size_t loadedFrames = 0;
    uint32_t origRate = 0;
    REQUIRE(eng.loadSource("u1", wavPath, err, loadedFrames, origRate));
    TrackState t1, t2, t3;
    t1.id = 1; t1.name = "Vocal"; t1.clips.push_back({1, "u1", 0, 0, 4800, 0.0f, 0, 0, ClipFadeCurve::EqualPower, false});
    t2.id = 2; t2.name = "Vocal"; t2.clips.push_back({2, "u1", 0, 0, 4800, 0.0f, 0, 0, ClipFadeCurve::EqualPower, false});
    t3.id = 3; t3.name = "MASTER"; t3.clips.push_back({3, "u1", 0, 0, 4800, 0.0f, 0, 0, ClipFadeCurve::EqualPower, false});
    eng.updateProjectGraph(48000, 120.0, false, -6.0f, false, 0, 0, 0.0f, {t1, t2, t3});

    const std::string stemDir = pathToUtf8(dir / pathFromUtf8("stems_caf\xC3\xA9"));
    std::vector<std::string> exported;
    REQUIRE(eng.batchExportStems(stemDir, 48000, BitDepth::Int24, 0.0f, exported, err));
    REQUIRE(exported.size() == 4); // Vocal.wav, Vocal_2.wav, MASTER_track.wav, MASTER.wav

    std::error_code ec;
    std::filesystem::remove_all(dir, ec);
}

#ifdef _WIN32
TEST_CASE("LocalRpcServer handles malformed/unauthenticated payloads and shuts down with idle client", "[stress][rpc]") {
    AudioEngine eng;
    LocalRpcServer server(eng);
    std::string err;
    REQUIRE(server.start(err));
    REQUIRE(server.port() > 0);
    REQUIRE(server.token().size() == 64);

    std::thread srvThread([&]() { server.runUntilShutdown(); });
    SOCKET idleSock = INVALID_SOCKET;
    SOCKET sock = INVALID_SOCKET;
    struct RpcTestCleanup {
        LocalRpcServer& srv;
        std::thread& thr;
        SOCKET& s1;
        SOCKET& s2;
        ~RpcTestCleanup() {
            srv.requestShutdown();
            if (thr.joinable()) thr.join();
            if (s1 != INVALID_SOCKET) closesocket(s1);
            if (s2 != INVALID_SOCKET) closesocket(s2);
        }
    } cleanup{ server, srvThread, sock, idleSock };

    std::this_thread::sleep_for(std::chrono::milliseconds(30));

    // Keep an idle client connected across shutdown to prove zero deadlock!
    idleSock = connectLoopback(server.port());
    REQUIRE(idleSock != INVALID_SOCKET);

    sock = connectLoopback(server.port());
    REQUIRE(sock != INVALID_SOCKET);

    // 1. Unauthenticated / non-object / wrong-typed JSON must return structured errors (never terminate!)
    for (const std::string& bad : {
             std::string("not-json"),
             std::string("null"),
             std::string("[1,2,3]"),
             std::string("{\"token\":123,\"method\":true}"),
             std::string("{\"token\":\"wrong\",\"method\":\"engine.ping\",\"id\":1}"),
             std::string("{\"token\":\"\xFF\xFE\",\"method\":\"engine.ping\",\"id\":2}")
         }) {
        const std::string raw = sendLineAndRecv(sock, bad);
        REQUIRE(!raw.empty());
        const auto j = nlohmann::json::parse(raw);
        REQUIRE(j["ok"] == false);
    }

    // 2. Valid ping + version 1.0.0
    const auto ping = nlohmann::json::parse(sendLineAndRecv(
        sock,
        nlohmann::json({{"id", 10}, {"token", server.token()}, {"method", "engine.ping"}}).dump()
    ));
    REQUIRE(ping["ok"] == true);
    REQUIRE(ping["result"]["pong"] == true);
    REQUIRE(ping["result"]["version"] == "1.0.0");

    // 3. Explicit JSON null fields (from JS NaN/Infinity) must not throw type_error.302
    const auto syncResp = nlohmann::json::parse(sendLineAndRecv(
        sock,
        nlohmann::json({
            {"id", 11},
            {"token", server.token()},
            {"method", "project.syncGraph"},
            {"params", {
                {"sampleRate", nullptr},
                {"tempoBpm", nullptr},
                {"masterVolumeDb", nullptr},
                {"tracks", {
                    nullptr,
                    {{"id", 1}, {"name", nullptr}, {"volumeDb", nullptr}, {"pan", nullptr}}
                }}
            }}
        }).dump()
    ));
    REQUIRE(syncResp["ok"] == true);

    // 4. Seek returns clamped sought sample immediately
    const auto seekResp = nlohmann::json::parse(sendLineAndRecv(
        sock,
        nlohmann::json({
            {"id", 12},
            {"token", server.token()},
            {"method", "transport.seek"},
            {"params", {{"samplePos", 12345}}}
        }).dump()
    ));
    REQUIRE(seekResp["ok"] == true);
    REQUIRE(seekResp["result"]["playheadSamples"] == 12345);

    // 5. Shutdown while idleSock is STILL OPEN and blocked in recv()
    const auto shutResp = nlohmann::json::parse(sendLineAndRecv(
        sock,
        nlohmann::json({{"id", 13}, {"token", server.token()}, {"method", "engine.shutdown"}}).dump()
    ));
    REQUIRE(shutResp["ok"] == true);

    srvThread.join();
    closesocket(sock);
    sock = INVALID_SOCKET;
    closesocket(idleSock);
    idleSock = INVALID_SOCKET;
}
#endif
