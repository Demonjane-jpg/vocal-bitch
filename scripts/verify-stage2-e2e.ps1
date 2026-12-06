$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$EngineExe = Join-Path $RepoRoot "engine\build\Release\vb-engine.exe"
$AiPy = Join-Path $RepoRoot "ai-worker\.venv\Scripts\python.exe"
$AiSrc = Join-Path $RepoRoot "ai-worker\src"

if (-not (Test-Path $EngineExe)) { throw "Missing $EngineExe" }
if (-not (Test-Path $AiPy)) { throw "Missing $AiPy" }

$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("vb_s2_e2e_" + [System.Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $TmpDir | Out-Null

Write-Host "=== Vocal Bitch Stage 2 End-to-End Verification ==="

$PyScript = @"
import json, math, os, random, socket, struct, subprocess, urllib.request, wave

tmp = r"$TmpDir"
engine_exe = r"$EngineExe"
ai_py = r"$AiPy"
ai_src = r"$AiSrc"

def write_noisy_vocal_wav(path, sr=48000):
    # 0.5s noise only, then 1.0s 440Hz tone + noise
    n = int(sr * 1.5)
    rng = random.Random(123)
    with wave.open(path, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        frames = bytearray()
        for i in range(n):
            n_val = rng.gauss(0.0, 0.03)
            tone = 0.45 * math.sin(2.0 * math.pi * 440.0 * i / sr) if i >= int(sr * 0.5) else 0.0
            v = int(max(-1.0, min(1.0, n_val + tone)) * 32767)
            frames += struct.pack("<hh", v, v)
        wf.writeframes(bytes(frames))

def read_wav_rms_tail(path, skip_frames=48000):
    with wave.open(path, "rb") as wf:
        raw = wf.readframes(wf.getnframes())
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        total = wf.getnframes()
        sq = 0.0
        count = 0
        for i in range(skip_frames, total):
            off = i * ch * sw
            if sw == 3:
                b = raw[off:off+3]
                val = int.from_bytes(b, "little", signed=True) / 8388607.0
            else:
                val = struct.unpack_from("<h", raw, off)[0] / 32767.0
            sq += val * val
            count += 1
        return math.sqrt(sq / max(1, count))

src_wav = os.path.join(tmp, "noisy_vocal.wav")
dry_wav = os.path.join(tmp, "dry_mix.wav")
wet_wav = os.path.join(tmp, "wet_mix.wav")
clean_wav = os.path.join(tmp, "cleaned_vocal.wav")
write_noisy_vocal_wav(src_wav)
orig_mtime = os.path.getmtime(src_wav)
orig_size = os.path.getsize(src_wav)

proc = subprocess.Popen([engine_exe], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
ready = json.loads(proc.stdout.readline().strip())
port, token = ready["port"], ready["token"]
sock = socket.create_connection(("127.0.0.1", port), timeout=10)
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

# 1. Load source & measure objective metrics
rpc("audio.loadSource", {"sourceId": "v1", "filePath": src_wav})
metrics = rpc("audio.analyzeClipMetrics", {"sourceId": "v1", "startSample": 24000, "endSample": 72000})
assert metrics["rmsDb"] > -15.0 and metrics["clippingSamples"] == 0
print(f"[vb-engine] clip metrics: peak={metrics['peakDb']:.1f} dBFS, rms={metrics['rmsDb']:.1f} dBFS")

# 2. Non-destructive spectral denoise
dn = rpc("audio.denoiseWav", {
    "inputPath": src_wav, "outputPath": clean_wav,
    "noiseStartSample": 0, "noiseEndSample": 23000,
    "strength": 0.8, "floorDb": -28.0
})
assert dn["snrImprovementDb"] >= 3.0
assert os.path.getmtime(src_wav) == orig_mtime and os.path.getsize(src_wav) == orig_size
print(f"[vb-engine] non-destructive denoise SNR improvement: +{dn['snrImprovementDb']:.1f} dB")

# 3. Export dry vs wet mixdown (with EQ + Compressor + Reverb + Delay)
base_track = {
    "id": 1, "name": "Lead", "volumeDb": 0.0, "pan": 0.0,
    "mute": False, "solo": False, "armed": True, "monitorInput": False,
    "clips": [{
        "id": 1, "sourceId": "v1", "sourceOffsetSamples": 0,
        "timelineStartSamples": 0, "durationSamples": 72000,
        "gainDb": 0.0, "fadeInSamples": 0, "fadeOutSamples": 0,
        "fadeCurve": "equal_power", "muted": False
    }]
}
rpc("project.syncGraph", {"sampleRate": 48000, "tempoBpm": 120.0, "tracks": [base_track]})
rpc("audio.exportWav", {"outputPath": dry_wav, "sampleRate": 48000, "bitDepth": 24, "channels": 2})

wet_track = dict(base_track)
wet_track["effects"] = {
    "bypassAll": False,
    "eq": {"enabled": True, "hpf": {"enabled": True, "freqHz": 100, "gainDb": 0, "q": 0.707},
           "mid1": {"enabled": True, "freqHz": 440, "gainDb": 4.0, "q": 1.2}},
    "compressor": {"enabled": True, "thresholdDb": -18, "ratio": 4.0, "attackMs": 4, "releaseMs": 80, "kneeDb": 2, "makeupGainDb": 0, "wetDryMix": 1.0},
    "delay": {"enabled": True, "delayMsL": 120, "delayMsR": 180, "pingPong": True, "feedback": 0.25, "wetDryMix": 0.2},
    "reverb": {"enabled": True, "roomSize": 0.6, "damping": 0.4, "preDelayMs": 15, "lowCutHz": 180, "width": 0.9, "wetDryMix": 0.25}
}
rpc("project.syncGraph", {"sampleRate": 48000, "tempoBpm": 120.0, "tracks": [wet_track]})
rpc("audio.exportWav", {"outputPath": wet_wav, "sampleRate": 48000, "bitDepth": 24, "channels": 2})

dry_rms = read_wav_rms_tail(dry_wav, 26000)
wet_rms = read_wav_rms_tail(wet_wav, 26000)
assert abs(dry_rms - wet_rms) > 0.01
print(f"[vb-engine] dry RMS={dry_rms:.4f} vs wet DSP RMS={wet_rms:.4f} (audible processing verified)")

rpc("engine.shutdown")
sock.close()
proc.wait(timeout=5)

# 4. Verify vb-ai-worker Stage 2 endpoints against an isolated empty models dir
empty_models = os.path.join(os.path.dirname(dry_wav), "empty_models")
os.makedirs(empty_models, exist_ok=True)
ai_env = os.environ.copy()
ai_env["PYTHONPATH"] = ai_src
ai_env["VB_MODELS_DIR"] = empty_models
ai_proc = subprocess.Popen([ai_py, "-m", "vb_ai.server"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=ai_env)
try:
    ai_ready = json.loads(ai_proc.stdout.readline().strip())
    ai_port, ai_tok = ai_ready["port"], ai_ready["token"]

    def ai_post(path, body):
        req = urllib.request.Request(
            f"http://127.0.0.1:{ai_port}{path}",
            data=json.dumps(body).encode("utf-8"),
            headers={"Authorization": f"Bearer {ai_tok}", "Content-Type": "application/json"},
            method="POST"
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            return json.loads(resp.read().decode("utf-8"))

    lyr = ai_post("/lyrics/analyze", {"lyrics": "[Whispered intro]\nShadows fall tonight"})
    assert lyr["performance_tags"] == ["Whispered intro"]
    gen = ai_post("/generate/song", {"model_id": "acestep-v15-xl-turbo", "prompt": "Dark pop"})
    assert gen["status"] == "model_not_installed"
    print("[vb-ai-worker] Stage 2 lyrics & honest generation gating verified")
finally:
    ai_proc.terminate()
    ai_proc.wait(timeout=5)
"@

$PyPath = Join-Path $TmpDir "s2_e2e.py"
[System.IO.File]::WriteAllText($PyPath, $PyScript, [System.Text.Encoding]::UTF8)

try {
    & $AiPy $PyPath
    if ($LASTEXITCODE -ne 0) { throw "Stage 2 E2E failed" }
} finally {
    if (Test-Path $TmpDir) { Remove-Item -Recurse -Force $TmpDir }
}

Write-Host "=== Stage 2 End-to-End Verification PASSED ==="
