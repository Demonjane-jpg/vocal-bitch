$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$EngineExe = Join-Path $RepoRoot "engine\build\Release\vb-engine.exe"
$AiPy = Join-Path $RepoRoot "ai-worker\.venv\Scripts\python.exe"
$AiSrc = Join-Path $RepoRoot "ai-worker\src"

if (-not (Test-Path $EngineExe)) { throw "Missing $EngineExe" }
if (-not (Test-Path $AiPy)) { throw "Missing $AiPy" }

$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("vb_s5_e2e_" + [System.Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $TmpDir | Out-Null

Write-Host "=== Vocal Bitch Stage 5 End-to-End Verification ==="

$PyScript = @'
import json, os, shutil, socket, subprocess, urllib.error, urllib.request

tmp = os.environ["VB_E2E_TMP"]
engine_exe = os.environ["VB_E2E_ENGINE"]
ai_py = os.environ["VB_E2E_AI_PY"]
ai_src = os.environ["VB_E2E_AI_SRC"]

warmup_wav = os.path.join(tmp, "warmup_c4.wav")

# --- PART A: Real vb-engine.exe Vocal Warm-Up Scale Synthesizer ---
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

    res = rpc("vocal.generateWarmupWav", {
        "rootMidi": 60,
        "pattern": "five_tone",
        "tempoBpm": 110.0,
        "sampleRate": 48000,
        "outputPath": warmup_wav
    })
    assert os.path.isfile(warmup_wav) and res["frameCount"] > 48000 * 3
    rpc("audio.loadSource", {"sourceId": "warmup1", "filePath": warmup_wav})
    analysis = rpc("vocal.analyzePitch", {"sourceId": "warmup1"})
    notes = analysis["notes"]
    in_range = [n for n in notes if 59.4 <= n["meanMidiNote"] <= 67.6]
    assert len(in_range) >= 5, f"Expected >=5 notes in C4-G4, got {notes}"
    print(f"[vb-engine] vocal.generateWarmupWav: {res['frameCount']} frames, {len(in_range)} notes tracked in C4-G4")

    rpc("engine.shutdown")
    sock.close()
finally:
    proc.terminate()
    proc.wait(timeout=5)

# --- PART B: Real vb-ai-worker Milestone E (LoRA Studio & Conversational Producer) ---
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

    def http_json(method, path, payload=None):
        data = json.dumps(payload).encode("utf-8") if payload is not None else None
        req = urllib.request.Request(
            f"{base}{path}",
            data=data,
            method=method,
            headers={"Authorization": f"Bearer {ai_tok}", "Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))

    # 1. LoRA rights check (403 without rights)
    got_403 = False
    try:
        http_json("POST", "/lora", {"name": "Blocked LoRA", "rights_confirmed": False})
    except urllib.error.HTTPError as e:
        assert e.code == 403
        got_403 = True
    assert got_403

    # 2. Create LoRA, audit real warmup WAV with SHA-256, and check train gate
    c, cr = http_json("POST", "/lora", {"name": "My Stage 5 Adapter", "base_model_id": "acestep-v15-xl-sft", "rights_confirmed": True})
    assert c == 200
    lid = cr["project"]["id"]

    c, aud = http_json("POST", f"/lora/{lid}/audit-dataset", {"wav_paths": [warmup_wav]})
    assert c == 200
    manifest = aud["project"]["dataset_manifest"]
    assert manifest["file_count"] == 1 and len(manifest["files"][0]["sha256"]) == 64 and manifest["total_duration_sec"] > 3.0

    c, trn = http_json("POST", f"/lora/{lid}/train", {"epochs": 8, "rank": 16})
    assert c == 200 and trn["accepted"] is False and trn["status"] == "base_model_not_installed"
    print(f"[vb-ai-worker] LoRA dataset audit: {manifest['total_duration_sec']:.2f}s, sha256={manifest['files'][0]['sha256'][:12]}..., train={trn['status']}")

    # 3. Conversational AI Producer chat & executable actions
    c, prod = http_json("POST", "/producer/chat", {
        "message": "Set 128 BPM A minor, pop vocals, streaming master, and add harmonies",
        "project_context": {"tempoBpm": 120, "musicalKey": "C Minor"}
    })
    assert c == 200
    types = {a["type"] for a in prod["actions"]}
    assert "set_tempo_and_key" in types and "apply_vocal_preset" in types and "apply_mastering_preset" in types
    print(f"[vb-ai-worker] AI Producer planned {len(prod['actions'])} validated DAW actions: {sorted(types)}")
finally:
    ai_proc.terminate()
    ai_proc.wait(timeout=5)
    shutil.rmtree(tmp, ignore_errors=True)

print("ALL STAGE 5 E2E CHECKS PASSED")
'@

$PyFile = Join-Path $TmpDir "stage5_e2e.py"
Set-Content -Path $PyFile -Value $PyScript -Encoding UTF8
$env:VB_E2E_TMP = $TmpDir
$env:VB_E2E_ENGINE = $EngineExe
$env:VB_E2E_AI_PY = $AiPy
$env:VB_E2E_AI_SRC = $AiSrc
& $AiPy $PyFile
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
