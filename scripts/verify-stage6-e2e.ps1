$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$EngineExe = Join-Path $RepoRoot "engine\build\Release\vb-engine.exe"
$AiPy = Join-Path $RepoRoot "ai-worker\.venv\Scripts\python.exe"
$AiSrc = Join-Path $RepoRoot "ai-worker\src"

if (-not (Test-Path $EngineExe)) { throw "Missing $EngineExe" }
if (-not (Test-Path $AiPy)) { throw "Missing $AiPy" }

$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("vb_s6_e2e_" + [System.Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $TmpDir | Out-Null

Write-Host "=== Vocal Bitch Stage 6 End-to-End Verification ==="

$PyScript = @'
import json, os, shutil, socket, subprocess, urllib.request

tmp = os.environ["VB_E2E_TMP"]
engine_exe = os.environ["VB_E2E_ENGINE"]
ai_py = os.environ["VB_E2E_AI_PY"]
ai_src = os.environ["VB_E2E_AI_SRC"]

midi_wav = os.path.join(tmp, "midi_piano.wav")
midi_file = os.path.join(tmp, "transcribed.mid")
batch_dir = os.path.join(tmp, "batch_stems")

# --- PART A: Real vb-engine.exe MIDI & Batch Stem Export ---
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

    r_wav = rpc("midi.renderToWav", {
        "instrument": "piano",
        "sampleRate": 48000,
        "outputPath": midi_wav,
        "notes": [
            {"noteNumber": 60, "velocity": 100, "startSec": 0.0, "durationSec": 0.45},
            {"noteNumber": 64, "velocity": 100, "startSec": 0.5, "durationSec": 0.45},
            {"noteNumber": 67, "velocity": 110, "startSec": 1.0, "durationSec": 0.45},
        ],
    })
    assert os.path.isfile(midi_wav) and r_wav["frameCount"] > 48000

    rpc("audio.loadSource", {"sourceId": "m1", "filePath": midi_wav})
    r_mid = rpc("midi.extractFromSource", {"sourceId": "m1", "outputMidiPath": midi_file, "tempoBpm": 120.0})
    assert len(r_mid["notes"]) >= 3 and os.path.isfile(midi_file)
    with open(midi_file, "rb") as f:
        hdr = f.read(4)
        assert hdr == b"MThd", f"Invalid MIDI header: {hdr}"
    print(f"[vb-engine] midi.renderToWav + midi.extractFromSource: {len(r_mid['notes'])} notes -> SMF MThd")

    rpc("project.syncGraph", {
        "sampleRate": 48000,
        "tempoBpm": 120.0,
        "tracks": [
            {
                "id": 1, "name": "Lead Piano", "volumeDb": 0.0, "pan": 0.0,
                "mute": False, "solo": False, "armed": False, "monitorInput": False,
                "clips": [{"id": 1, "sourceId": "m1", "sourceOffsetSamples": 0, "timelineStartSamples": 0, "durationSamples": 72000, "gainDb": 0.0, "fadeInSamples": 0, "fadeOutSamples": 0, "fadeCurve": "equal_power", "muted": False}]
            },
            {
                "id": 2, "name": "Harmony Layer", "volumeDb": -3.0, "pan": 0.0,
                "mute": False, "solo": False, "armed": False, "monitorInput": False,
                "clips": [{"id": 2, "sourceId": "m1", "sourceOffsetSamples": 0, "timelineStartSamples": 0, "durationSamples": 72000, "gainDb": 0.0, "fadeInSamples": 0, "fadeOutSamples": 0, "fadeCurve": "equal_power", "muted": False}]
            }
        ]
    })
    r_batch = rpc("audio.batchExportStems", {"outputDir": batch_dir, "sampleRate": 48000, "bitDepth": 24, "targetLufs": 0.0})
    assert len(r_batch["exportedFiles"]) == 3
    for fp in r_batch["exportedFiles"]:
        assert os.path.isfile(fp) and os.path.getsize(fp) > 4096
    print(f"[vb-engine] audio.batchExportStems: exported {len(r_batch['exportedFiles'])} files cleanly")

    rpc("engine.shutdown")
    sock.close()
finally:
    proc.terminate()
    proc.wait(timeout=5)

# --- PART B: Real vb-ai-worker Milestone F (SFX/Loop, Offline TTS, Visuals) ---
models_dir = os.path.join(tmp, "models")
profiles_dir = os.path.join(tmp, "profiles")
lora_dir = os.path.join(tmp, "lora")
for d in (models_dir, profiles_dir, lora_dir):
    os.makedirs(d, exist_ok=True)

env = os.environ.copy()
env["PYTHONPATH"] = ai_src
env["VB_MODELS_DIR"] = models_dir
env["VB_VOICE_PROFILES_DIR"] = profiles_dir
env["VB_LORA_DIR"] = lora_dir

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
        with urllib.request.urlopen(req, timeout=25) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))

    loop_wav = os.path.join(tmp, "drum_loop.wav")
    tts_wav = os.path.join(tmp, "spoken.wav")

    c, sfx = http_json("POST", "/sounds/generate", {"preset": "drum_loop", "duration_sec": 2.0, "tempo_bpm": 120.0, "output_path": loop_wav, "mode": "procedural_dsp"})
    assert c == 200 and sfx["accepted"] is True and os.path.getsize(loop_wav) > 4096
    c, sfx_n = http_json("POST", "/sounds/generate", {"preset": "riser", "duration_sec": 2.0, "output_path": loop_wav, "mode": "neural"})
    assert c == 200 and sfx_n["status"] == "model_not_installed"

    c, tts = http_json("POST", "/speech/synthesize", {"text": "Stage six offline speech synthesis.", "output_path": tts_wav, "mode": "system_tts"})
    assert c == 200 and tts["accepted"] is True and os.path.getsize(tts_wav) > 2048
    c, tts_n = http_json("POST", "/speech/synthesize", {"text": "Hello", "output_path": tts_wav, "mode": "neural"})
    assert c == 200 and tts_n["status"] == "model_not_installed"

    c, vis = http_json("POST", "/visuals/timeline", {"wav_path": loop_wav, "lyrics_text": "Kick hits\nSnare cracks"})
    assert c == 200 and len(vis["frames"]) >= 18
    print(f"[vb-ai-worker] Milestone F SFX={sfx['duration_sec']}s, TTS={tts['bytes']}B, Visuals={len(vis['frames'])} frames")
finally:
    ai_proc.terminate()
    ai_proc.wait(timeout=5)
    shutil.rmtree(tmp, ignore_errors=True)

print("ALL STAGE 6 E2E CHECKS PASSED")
'@

$PyFile = Join-Path $TmpDir "stage6_e2e.py"
Set-Content -Path $PyFile -Value $PyScript -Encoding UTF8
$env:VB_E2E_TMP = $TmpDir
$env:VB_E2E_ENGINE = $EngineExe
$env:VB_E2E_AI_PY = $AiPy
$env:VB_E2E_AI_SRC = $AiSrc
& $AiPy $PyFile
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
