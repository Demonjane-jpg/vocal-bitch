$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$EngineExe = Join-Path $RepoRoot "engine\build\Release\vb-engine.exe"
$AiPy = Join-Path $RepoRoot "ai-worker\.venv\Scripts\python.exe"
$AiSrc = Join-Path $RepoRoot "ai-worker\src"

if (-not (Test-Path $EngineExe)) { throw "Missing $EngineExe" }
if (-not (Test-Path $AiPy)) { throw "Missing $AiPy" }

$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("vb_s3_e2e_" + [System.Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $TmpDir | Out-Null

Write-Host "=== Vocal Bitch Stage 3 End-to-End Verification ==="

$PyScript = @"
import json, math, os, shutil, socket, struct, subprocess, urllib.error, urllib.request, wave

tmp = os.environ["VB_E2E_TMP"]
engine_exe = os.environ["VB_E2E_ENGINE"]
ai_py = os.environ["VB_E2E_AI_PY"]
ai_src = os.environ["VB_E2E_AI_SRC"]

def write_harmonic_tone_wav(path, freq_hz=452.0, duration_sec=1.5, sr=48000):
    n = int(sr * duration_sec)
    with wave.open(path, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        frames = bytearray()
        for i in range(n):
            t = i / float(sr)
            env = 1.0
            if i < int(0.02 * sr):
                env = i / float(0.02 * sr)
            elif i > n - int(0.02 * sr):
                env = (n - i) / float(0.02 * sr)
            s = env * (
                0.50 * math.sin(2.0 * math.pi * freq_hz * t)
                + 0.22 * math.sin(2.0 * math.pi * 2.0 * freq_hz * t)
                + 0.10 * math.sin(2.0 * math.pi * 3.0 * freq_hz * t)
            )
            v = int(max(-1.0, min(1.0, s)) * 32767)
            frames += struct.pack("<hh", v, v)
        wf.writeframes(bytes(frames))

def measure_wav_rms(path):
    with wave.open(path, "rb") as wf:
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        n = wf.getnframes()
        raw = wf.readframes(n)
    if n == 0:
        return 0.0
    sq = 0.0
    total = n * ch
    if sw == 2:
        vals = struct.unpack("<" + "h" * total, raw)
        for v in vals:
            x = v / 32767.0
            sq += x * x
    elif sw == 3:
        for idx in range(0, len(raw), 3):
            x = int.from_bytes(raw[idx:idx+3], "little", signed=True) / 8388607.0
            sq += x * x
    else:
        return 0.0
    return math.sqrt(sq / max(1, total))

# --- PART A: Real vb-engine.exe Vocal DSP RPCs ---
src_452 = os.path.join(tmp, "vocal_452hz.wav")
tuned_wav = os.path.join(tmp, "vocal_tuned.wav")
stretch_wav = os.path.join(tmp, "vocal_stretch.wav")
doubler_wav = os.path.join(tmp, "vocal_doubler.wav")
harmony_wav = os.path.join(tmp, "vocal_harmony.wav")

write_harmonic_tone_wav(src_452, freq_hz=452.0, duration_sec=1.5, sr=48000)
orig_mtime = os.path.getmtime(src_452)
orig_size = os.path.getsize(src_452)
orig_frames = 48000 * 1.5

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

    rpc("audio.loadSource", {"sourceId": "v_sharp", "filePath": src_452})
    orig_analysis = rpc("vocal.analyzePitch", {"sourceId": "v_sharp"})
    assert len(orig_analysis["notes"]) >= 1, f"Expected >= 1 note, got {orig_analysis}"
    orig_midi = orig_analysis["notes"][0]["meanMidiNote"]
    expected_452_midi = 69.0 + 12.0 * math.log2(452.0 / 440.0)
    assert abs(orig_midi - expected_452_midi) < 0.35, f"Unexpected 452 Hz MIDI: {orig_midi}"
    print(f"[vb-engine] vocal.analyzePitch detected MIDI={orig_midi:.2f} (expected ~{expected_452_midi:.2f})")

    tuned_res = rpc("vocal.renderPitchCorrection", {
        "sourceId": "v_sharp",
        "outputPath": tuned_wav,
        "config": {
            "keyRoot": 9,
            "scaleMask": 0x0AB5,
            "strength": 1.0,
            "retuneSpeedMs": 5.0,
            "humanize": 0.0,
            "formantShiftSemitones": 0.0,
            "preserveFormants": True,
            "vibratoScale": 1.0,
            "noteEdits": []
        }
    })
    assert os.path.isfile(tuned_wav) and tuned_res["frameCount"] > 0
    assert os.path.getmtime(src_452) == orig_mtime and os.path.getsize(src_452) == orig_size

    rpc("audio.loadSource", {"sourceId": "v_tuned", "filePath": tuned_wav})
    tuned_analysis = rpc("vocal.analyzePitch", {"sourceId": "v_tuned"})
    assert len(tuned_analysis["notes"]) >= 1
    tuned_midi = tuned_analysis["notes"][0]["meanMidiNote"]
    assert abs(tuned_midi - 69.0) <= 0.15, f"Expected retuned MIDI near 69.0 (+/-0.15), got {tuned_midi}"
    print(f"[vb-engine] vocal.renderPitchCorrection pulled 452 Hz -> MIDI={tuned_midi:.2f} (target 69.00)")

    stretch_res = rpc("vocal.timeStretch", {
        "sourceId": "v_sharp",
        "outputPath": stretch_wav,
        "stretchRatio": 1.25,
        "preservePitch": True
    })
    expected_frames = orig_frames * 1.25
    assert abs(stretch_res["frameCount"] - expected_frames) / expected_frames <= 0.05, f"Stretch length off: {stretch_res}"
    rpc("audio.loadSource", {"sourceId": "v_stretch", "filePath": stretch_wav})
    stretch_analysis = rpc("vocal.analyzePitch", {"sourceId": "v_stretch"})
    assert len(stretch_analysis["notes"]) >= 1
    stretch_midi = stretch_analysis["notes"][0]["meanMidiNote"]
    assert abs(stretch_midi - orig_midi) <= 0.25, f"Time-stretch drifted pitch: {stretch_midi} vs {orig_midi}"
    print(f"[vb-engine] vocal.timeStretch 1.25x frames={stretch_res['frameCount']}, preserved MIDI={stretch_midi:.2f}")

    doub_res = rpc("vocal.generateHarmony", {
        "sourceId": "v_sharp",
        "outputPath": doubler_wav,
        "mode": "doubler",
        "spread": 0.85,
        "humanize": 0.6
    })
    assert os.path.isfile(doubler_wav) and doub_res["frameCount"] > 0
    doub_rms = measure_wav_rms(doubler_wav)
    assert doub_rms > 0.01, f"Doubler output too quiet: rms={doub_rms}"

    harm_res = rpc("vocal.generateHarmony", {
        "sourceId": "v_sharp",
        "outputPath": harmony_wav,
        "mode": "harmony",
        "keyRoot": 9,
        "scaleMask": 0x0AB5,
        "voices": [{
            "intervalSemitones": 4,
            "scaleAware": True,
            "gainDb": -3.0,
            "pan": -0.35,
            "timingOffsetMs": 10.0,
            "detuneCents": 4.0,
            "formantShiftSemitones": 0.3
        }]
    })
    assert os.path.isfile(harmony_wav) and harm_res["frameCount"] > 0
    harm_rms = measure_wav_rms(harmony_wav)
    assert harm_rms > 0.01, f"Harmony output too quiet: rms={harm_rms}"
    print(f"[vb-engine] vocal.generateHarmony doubler_rms={doub_rms:.3f}, +4st_harmony_rms={harm_rms:.3f}")

    rpc("engine.shutdown")
    sock.close()
finally:
    proc.terminate()
    proc.wait(timeout=5)

# --- PART B: Real vb-ai-worker Voice Profiles & Synthetic Vocalists HTTP E2E ---
profiles_dir = os.path.join(tmp, "profiles")
models_dir = os.path.join(tmp, "models")
os.makedirs(profiles_dir, exist_ok=True)
os.makedirs(models_dir, exist_ok=True)
src_220 = os.path.join(tmp, "vocal_220hz.wav")
write_harmonic_tone_wav(src_220, freq_hz=220.0, duration_sec=2.0, sr=48000)

env = os.environ.copy()
env["PYTHONPATH"] = ai_src
env["VB_VOICE_PROFILES_DIR"] = profiles_dir
env["VB_MODELS_DIR"] = models_dir

ai_proc = subprocess.Popen([ai_py, "-m", "vb_ai.server"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
try:
    ai_ready = json.loads(ai_proc.stdout.readline().strip())
    assert ai_ready.get("ready") is True
    ai_port, ai_tok = ai_ready["port"], ai_ready["token"]
    base = f"http://127.0.0.1:{ai_port}"

    def http_json(method, path, payload=None):
        data = json.dumps(payload).encode("utf-8") if payload is not None else None
        req = urllib.request.Request(
            f"{base}{path}",
            data=data,
            method=method,
            headers={
                "Authorization": f"Bearer {ai_tok}",
                "Content-Type": "application/json",
            },
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))

    # 1. Must reject without consent_confirmed=True (403)
    got_403 = False
    try:
        http_json("POST", "/voice-profiles", {"name": "No Consent", "style_variant": "natural", "consent_confirmed": False})
    except urllib.error.HTTPError as e:
        assert e.code == 403, f"Expected 403, got {e.code}"
        got_403 = True
    assert got_403, "Expected HTTP 403 without consent confirmation"

    # 2. Create with consent_confirmed=True
    code, created = http_json("POST", "/voice-profiles", {
        "name": "Stage 3 Vocalist",
        "style_variant": "rock",
        "consent_confirmed": True,
        "owner_declaration": "Self-recorded E2E test take"
    })
    assert code == 200
    pid = created["profile"]["id"]
    assert os.path.isfile(os.path.join(profiles_dir, f"{pid}.json"))

    # 3. Acoustic F0 profiling on real 220 Hz WAV
    code, analyzed = http_json("POST", f"/voice-profiles/{pid}/analyze-reference", {"wav_path": src_220})
    assert code == 200
    summary = analyzed["profile"]["acoustic_summary"]
    assert summary["median_f0_hz"] is not None and abs(summary["median_f0_hz"] - 220.0) < 6.0
    assert "A3" in (summary["midi_range"] or "")
    print(f"[vb-ai-worker] acoustic F0={summary['median_f0_hz']:.2f} Hz, range={summary['midi_range']}, SNR={summary['snr_estimate_db']:.1f} dB")

    # 4. Synthetic vocalists library
    code, synth = http_json("GET", "/synthetic-vocalists")
    assert code == 200 and len(synth["vocalists"]) >= 10
    techs = {t for v in synth["vocalists"] for t in v["techniques"]}
    assert "fry_scream" in techs and "false_cord_growl" in techs and "clean" in techs
    print(f"[vb-ai-worker] synthetic vocalists={len(synth['vocalists'])}, clean+harsh styles present")

    # 5. Honest gating when seed-vc-singing is not downloaded
    code, conv = http_json("POST", "/voice-profiles/convert", {
        "source_wav_path": src_220,
        "target_id": pid,
        "model_id": "seed-vc-singing"
    })
    assert code == 200 and conv["accepted"] is False and conv["status"] == "model_not_installed"
    print(f"[vb-ai-worker] conversion missing-weights check: {conv['status']}")
finally:
    ai_proc.terminate()
    ai_proc.wait(timeout=5)
    shutil.rmtree(tmp, ignore_errors=True)

print("ALL STAGE 3 E2E CHECKS PASSED")
"@

$PyFile = Join-Path $TmpDir "stage3_e2e.py"
Set-Content -Path $PyFile -Value $PyScript -Encoding UTF8
$env:VB_E2E_TMP = $TmpDir
$env:VB_E2E_ENGINE = $EngineExe
$env:VB_E2E_AI_PY = $AiPy
$env:VB_E2E_AI_SRC = $AiSrc
& $AiPy $PyFile
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
