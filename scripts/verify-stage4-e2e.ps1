$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$EngineExe = Join-Path $RepoRoot "engine\build\Release\vb-engine.exe"
$AiPy = Join-Path $RepoRoot "ai-worker\.venv\Scripts\python.exe"
$AiSrc = Join-Path $RepoRoot "ai-worker\src"

if (-not (Test-Path $EngineExe)) { throw "Missing $EngineExe" }
if (-not (Test-Path $AiPy)) { throw "Missing $AiPy" }

$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("vb_s4_e2e_" + [System.Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $TmpDir | Out-Null

Write-Host "=== Vocal Bitch Stage 4 End-to-End Verification ==="

$PyScript = @'
import json, math, os, shutil, socket, struct, subprocess, urllib.request, wave

tmp = os.environ["VB_E2E_TMP"]
engine_exe = os.environ["VB_E2E_ENGINE"]
ai_py = os.environ["VB_E2E_AI_PY"]
ai_src = os.environ["VB_E2E_AI_SRC"]

def write_hum_beat_wav(path, sr=48000, duration_sec=2.0):
    n = int(sr * duration_sec)
    with wave.open(path, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        frames = bytearray()
        for i in range(n):
            t = i / float(sr)
            hum = 0.55 * math.sin(2.0 * math.pi * 60.0 * t)
            # 120 BPM pulse every 0.5s (24000 samples)
            beat_pos = i % 24000
            pulse = 0.42 * math.exp(-beat_pos / 500.0) * math.sin(2.0 * math.pi * 240.0 * t)
            val = hum + pulse
            if 100 <= i < 120:
                val = 1.0  # Trigger deliberate clipping detection
            v = int(max(-1.0, min(1.0, val)) * 32767)
            frames += struct.pack("<hh", v, v)
        wf.writeframes(bytes(frames))

def write_sine_wav(path, freq_hz=1000.0, amp=0.1, duration_sec=2.0, sr=48000):
    n = int(sr * duration_sec)
    with wave.open(path, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        frames = bytearray()
        for i in range(n):
            s = amp * math.sin(2.0 * math.pi * freq_hz * i / float(sr))
            v = int(max(-1.0, min(1.0, s)) * 32767)
            frames += struct.pack("<hh", v, v)
        wf.writeframes(bytes(frames))

hum_wav = os.path.join(tmp, "hum_beat_clip.wav")
quiet_wav = os.path.join(tmp, "quiet_mix.wav")
ref_wav = os.path.join(tmp, "ref_track.wav")
mastered_wav = os.path.join(tmp, "mastered_14.wav")
ref_ab_wav = os.path.join(tmp, "ref_ab_out.wav")

write_hum_beat_wav(hum_wav)
write_sine_wav(quiet_wav, freq_hz=1000.0, amp=0.063, duration_sec=2.0)  # ~ -24 dBFS
write_sine_wav(ref_wav, freq_hz=880.0, amp=0.80, duration_sec=2.0)

# --- PART A: Real vb-engine.exe Stage 4 RPCs ---
proc = subprocess.Popen([engine_exe], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
try:
    ready = json.loads(proc.stdout.readline().strip())
    port, token = ready["port"], ready["token"]
    sock = socket.create_connection(("127.0.0.1", port), timeout=15)
    sock_file = sock.makefile("r", encoding="utf-8")
    rpc_id = 1

    def rpc(method, params=None):
        global rpc_id
        req = {"id": rpc_id, "token": token, "method": method, "params": params or {}}
        rpc_id += 1
        sock.sendall((json.dumps(req) + "\n").encode("utf-8"))
        resp = json.loads(sock_file.readline())
        if not resp.get("ok"):
            raise RuntimeError(f"RPC {method} failed: {resp}")
        return resp["result"]

    # 1. Song Diagnostics
    rpc("audio.loadSource", {"sourceId": "hum1", "filePath": hum_wav})
    diag = rpc("audio.analyzeSong", {"sourceId": "hum1"})
    assert diag["clippingSamples"] >= 15, f"Expected clipping detected: {diag}"
    assert diag["hum5060RatioDb"] > 6.0, f"Expected 60 Hz hum ratio > 6 dB: {diag}"
    assert abs(diag["estimatedBpm"] - 120.0) <= 3.0, f"Expected ~120 BPM: {diag}"
    print(f"[vb-engine] audio.analyzeSong: bpm={diag['estimatedBpm']}, humRatio={diag['hum5060RatioDb']:.1f}dB, clip={diag['clippingSamples']}, warnings={len(diag['warnings'])}")

    # 2. Mastering + -14 LUFS Normalization + Ceiling Limiter + Aux Sends + Automation
    rpc("audio.loadSource", {"sourceId": "quiet1", "filePath": quiet_wav})
    rpc("audio.loadSource", {"sourceId": "ref1", "filePath": ref_wav})

    sync_payload = {
        "sampleRate": 48000,
        "tempoBpm": 120.0,
        "referenceAuditionActive": False,
        "mastering": {
            "bypassAll": False,
            "eq": {"enabled": True, "highShelf": {"enabled": True, "freqHz": 10000, "gainDb": 1.0, "q": 0.707}},
            "multiband": {"enabled": True},
            "imager": {"enabled": True, "width": 1.1, "monoBassHz": 120},
            "limiter": {"enabled": True, "ceilingDb": -1.0, "driveDb": 6.0, "releaseMs": 50.0}
        },
        "tracks": [
            {
                "id": 1, "name": "Lead", "volumeDb": 0.0, "pan": 0.0,
                "mute": False, "solo": False, "armed": False, "monitorInput": False,
                "isReference": False, "sendReverb": 0.15, "sendDelay": 0.10,
                "clips": [{
                    "id": 1, "sourceId": "quiet1", "sourceOffsetSamples": 0,
                    "timelineStartSamples": 0, "durationSamples": 96000,
                    "gainDb": 0.0, "fadeInSamples": 0, "fadeOutSamples": 0,
                    "fadeCurve": "equal_power", "muted": False
                }]
            },
            {
                "id": 2, "name": "Ref", "volumeDb": 0.0, "pan": 0.0,
                "mute": False, "solo": False, "armed": False, "monitorInput": False,
                "isReference": True,
                "clips": [{
                    "id": 2, "sourceId": "ref1", "sourceOffsetSamples": 0,
                    "timelineStartSamples": 0, "durationSamples": 96000,
                    "gainDb": 0.0, "fadeInSamples": 0, "fadeOutSamples": 0,
                    "fadeCurve": "equal_power", "muted": False
                }]
            }
        ]
    }
    rpc("project.syncGraph", sync_payload)

    mix_diag = rpc("audio.measureMixLoudness")
    assert mix_diag["integratedLufs"] > -40.0
    print(f"[vb-engine] audio.measureMixLoudness: LUFS={mix_diag['integratedLufs']:.2f}, truePeak={mix_diag['truePeakDb']:.2f} dBTP")

    exp_res = rpc("audio.exportMastered", {
        "outputPath": mastered_wav,
        "sampleRate": 48000,
        "bitDepth": 24,
        "channels": 2,
        "targetLufs": -14.0,
        "ceilingDb": -1.0
    })
    assert os.path.isfile(mastered_wav) and exp_res["framesExported"] == 96000

    rpc("audio.loadSource", {"sourceId": "mast1", "filePath": mastered_wav})
    post_mast = rpc("audio.analyzeSong", {"sourceId": "mast1"})
    assert abs(post_mast["integratedLufs"] - (-14.0)) <= 1.2, f"Expected ~-14 LUFS, got {post_mast['integratedLufs']}"
    assert post_mast["truePeakDb"] <= -0.8, f"Expected true peak <= -0.8 dBTP, got {post_mast['truePeakDb']}"
    print(f"[vb-engine] audio.exportMastered (-14 LUFS): LUFS={post_mast['integratedLufs']:.2f}, truePeak={post_mast['truePeakDb']:.2f} dBTP")

    # 3. Reference A/B isolation & safe default export verification
    sync_payload["referenceAuditionActive"] = True
    rpc("project.syncGraph", sync_payload)
    # Default export MUST suppress reference audition so users don't accidentally export the reference track
    safe_mix_wav = os.path.join(tmp, "safe_mix_out.wav")
    rpc("audio.exportWav", {"outputPath": safe_mix_wav, "sampleRate": 48000, "bitDepth": 24, "channels": 2, "startSample": 0, "endSample": 96000})
    rpc("audio.loadSource", {"sourceId": "safe_mix", "filePath": safe_mix_wav})
    safe_analysis = rpc("audio.analyzeSong", {"sourceId": "safe_mix"})
    assert safe_analysis["truePeakDb"] < -12.0, f"Default export leaked reference audio: {safe_analysis['truePeakDb']}"
    # Explicit opt-in honorReferenceAudition=True verifies uncolored Reference A/B isolation
    rpc("audio.exportWav", {"outputPath": ref_ab_wav, "sampleRate": 48000, "bitDepth": 24, "channels": 2, "startSample": 0, "endSample": 96000, "honorReferenceAudition": True})
    rpc("audio.loadSource", {"sourceId": "ref_ab", "filePath": ref_ab_wav})
    ref_analysis = rpc("audio.analyzeSong", {"sourceId": "ref_ab"})
    assert ref_analysis["truePeakDb"] > -7.0, f"Expected unattenuated reference audio (> -7 dBTP), got {ref_analysis['truePeakDb']}"
    print(f"[vb-engine] Reference A/B isolation: safeDefault={safe_analysis['truePeakDb']:.2f} dBTP, uncoloredRef={ref_analysis['truePeakDb']:.2f} dBTP")

    rpc("engine.shutdown")
    sock.close()
finally:
    proc.terminate()
    proc.wait(timeout=5)

# --- PART B: Real vb-ai-worker Stems, FLAC/OGG Transcoding, and Milestone D ---
models_dir = os.path.join(tmp, "models")
profiles_dir = os.path.join(tmp, "profiles")
stems_dir = os.path.join(tmp, "stems")
os.makedirs(models_dir, exist_ok=True)
os.makedirs(profiles_dir, exist_ok=True)

env = os.environ.copy()
env["PYTHONPATH"] = ai_src
env["VB_MODELS_DIR"] = models_dir
env["VB_VOICE_PROFILES_DIR"] = profiles_dir

ai_proc = subprocess.Popen([ai_py, "-m", "vb_ai.server"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
try:
    ai_ready = json.loads(ai_proc.stdout.readline().strip())
    assert ai_ready.get("ready") is True
    ai_port, ai_tok = ai_ready["port"], ai_ready["token"]
    base = f"http://127.0.0.1:{ai_port}"

    def http_json(method, path, payload):
        req = urllib.request.Request(
            f"{base}{path}",
            data=json.dumps(payload).encode("utf-8"),
            method=method,
            headers={"Authorization": f"Bearer {ai_tok}", "Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))

    # 1. Local dsp_fast 4-stem separation + honest bs_roformer gate
    code, s_fast = http_json("POST", "/stems/separate", {"source_wav_path": hum_wav, "output_dir": stems_dir, "mode": "dsp_fast"})
    assert code == 200 and s_fast["accepted"] is True
    for k in ("vocals", "bass", "drums", "other"):
        assert os.path.isfile(s_fast["stems"][k]) and os.path.getsize(s_fast["stems"][k]) > 4096
    code, s_rof = http_json("POST", "/stems/separate", {"source_wav_path": hum_wav, "output_dir": stems_dir, "mode": "bs_roformer"})
    assert code == 200 and s_rof["accepted"] is False and s_rof["status"] == "model_not_installed"
    print("[vb-ai-worker] stems/separate: dsp_fast wrote 4 WAVs, bs_roformer gated honestly")

    # 2. Real FLAC and OGG Vorbis transcoding
    out_flac = os.path.join(tmp, "out.flac")
    out_ogg = os.path.join(tmp, "out.ogg")
    code, tr_f = http_json("POST", "/audio/transcode", {"input_wav_path": mastered_wav, "output_path": out_flac, "format": "flac"})
    assert code == 200 and tr_f["ok"] is True and os.path.getsize(out_flac) > 1000
    code, tr_o = http_json("POST", "/audio/transcode", {"input_wav_path": mastered_wav, "output_path": out_ogg, "format": "ogg"})
    assert code == 200 and tr_o["ok"] is True and os.path.getsize(out_ogg) > 1000
    print(f"[vb-ai-worker] audio/transcode: FLAC={tr_f['bytes']}B, OGG={tr_o['bytes']}B")

    # 3. Milestone D endpoints honest model gates
    for ep, body in (
        ("/generate/extend", {"model_id": "acestep-v15-xl-turbo", "source_wav_path": mastered_wav, "direction": "append", "duration_sec": 30}),
        ("/generate/inpaint", {"model_id": "acestep-v15-xl-turbo", "source_wav_path": mastered_wav, "start_sec": 0.2, "end_sec": 1.0}),
        ("/generate/cover", {"model_id": "acestep-v15-xl-turbo", "source_wav_path": mastered_wav, "style_strength": 0.65}),
    ):
        c, b = http_json("POST", ep, body)
        assert c == 200 and b["status"] == "model_not_installed"
    print("[vb-ai-worker] Milestone D /extend /inpaint /cover verified cleanly")
finally:
    ai_proc.terminate()
    ai_proc.wait(timeout=5)
    shutil.rmtree(tmp, ignore_errors=True)

print("ALL STAGE 4 E2E CHECKS PASSED")
'@

$PyFile = Join-Path $TmpDir "stage4_e2e.py"
Set-Content -Path $PyFile -Value $PyScript -Encoding UTF8
$env:VB_E2E_TMP = $TmpDir
$env:VB_E2E_ENGINE = $EngineExe
$env:VB_E2E_AI_PY = $AiPy
$env:VB_E2E_AI_SRC = $AiSrc
& $AiPy $PyFile
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
