$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$EngineExe = Join-Path $RepoRoot "engine\build\Release\vb-engine.exe"
$AiPy = Join-Path $RepoRoot "ai-worker\.venv\Scripts\python.exe"
$AiSrc = Join-Path $RepoRoot "ai-worker\src"

if (-not (Test-Path $EngineExe)) { throw "Missing $EngineExe" }
if (-not (Test-Path $AiPy)) { throw "Missing $AiPy" }

$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("vb_e2e_" + [System.Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $TmpDir | Out-Null

Write-Host "=== Vocal Bitch Stage 1 End-to-End Integration Check ==="
Write-Host "Temp dir: $TmpDir"

$PyCheck = @"
import json, math, os, socket, struct, subprocess, sys, time, wave
import urllib.request

tmp = r"$TmpDir"
engine_exe = r"$EngineExe"
ai_py = r"$AiPy"
ai_src = r"$AiSrc"

def write_sine_wav(path, freq, amp, seconds=1.0, sr=48000):
    n = int(sr * seconds)
    with wave.open(path, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        frames = bytearray()
        for i in range(n):
            v = int(max(-1.0, min(1.0, amp * math.sin(2.0 * math.pi * freq * i / sr))) * 32767)
            frames += struct.pack("<hh", v, v)
        wf.writeframes(bytes(frames))

inst_wav = os.path.join(tmp, "instrumental.wav")
voc_wav = os.path.join(tmp, "vocal.wav")
mix_wav = os.path.join(tmp, "mixdown_24bit.wav")
write_sine_wav(inst_wav, 220.0, 0.25, 1.0)
write_sine_wav(voc_wav, 440.0, 0.35, 1.0)

# --- Part A: vb-engine.exe real-time RPC + offline bounce ---
proc = subprocess.Popen([engine_exe], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
ready_line = proc.stdout.readline().strip()
ready = json.loads(ready_line)
assert ready["ready"] is True
port, token = ready["port"], ready["token"]
print(f"[vb-engine] ready on 127.0.0.1:{port}")

sock = socket.create_connection(("127.0.0.1", port), timeout=5)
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

devs = rpc("device.list", {"api": "wasapi_shared"})
print(f"[vb-engine] inputs={len(devs['inputs'])}, outputs={len(devs['outputs'])}, asio_discovered={len(devs['asioDrivers'])}")

s1 = rpc("audio.loadSource", {"sourceId": "inst", "filePath": inst_wav})
s2 = rpc("audio.loadSource", {"sourceId": "voc", "filePath": voc_wav})
assert s1["frameCount"] == 48000 and s2["frameCount"] == 48000

peaks = rpc("audio.getPeaks", {"sourceId": "voc", "startSample": 0, "endSample": 48000, "numBins": 64})
assert len(peaks["peaks"]) == 64
assert peaks["peaks"][10][1] > 0.30

rpc("project.syncGraph", {
    "sampleRate": 48000,
    "tempoBpm": 120.0,
    "masterVolumeDb": 0.0,
    "tracks": [
        {
            "id": 1, "name": "Instrumental", "volumeDb": 0.0, "pan": 0.0,
            "mute": False, "solo": False, "armed": False, "monitorInput": False,
            "clips": [{
                "id": 1, "sourceId": "inst", "sourceOffsetSamples": 0,
                "timelineStartSamples": 0, "durationSamples": 48000,
                "gainDb": 0.0, "fadeInSamples": 480, "fadeOutSamples": 480,
                "fadeCurve": "equal_power", "muted": False
            }]
        },
        {
            "id": 2, "name": "Lead Vocal", "volumeDb": 0.0, "pan": 0.0,
            "mute": False, "solo": False, "armed": True, "monitorInput": False,
            "clips": [{
                "id": 2, "sourceId": "voc", "sourceOffsetSamples": 12000,
                "timelineStartSamples": 12000, "durationSamples": 36000,
                "gainDb": -3.0, "fadeInSamples": 240, "fadeOutSamples": 240,
                "fadeCurve": "linear", "muted": False
            }]
        }
    ]
})

exp = rpc("audio.exportWav", {
    "outputPath": mix_wav,
    "sampleRate": 48000,
    "bitDepth": 24,
    "channels": 2,
    "applyDither": True
})
assert exp["framesExported"] == 48000
assert os.path.getsize(mix_wav) > 48000 * 6
print(f"[vb-engine] exported 24-bit mixdown: {exp['framesExported']} frames ({exp['durationSeconds']:.2f}s)")

rpc("engine.shutdown")
sock.close()
proc.wait(timeout=5)
print("[vb-engine] clean shutdown OK")

# --- Part B: vb-ai-worker real NVML/CUDA/ModelManager IPC ---
ai_env = os.environ.copy()
ai_env["PYTHONPATH"] = ai_src
ai_proc = subprocess.Popen(
    [ai_py, "-m", "vb_ai.server"],
    stdout=subprocess.PIPE,
    stderr=subprocess.PIPE,
    text=True,
    env=ai_env,
)
try:
    ai_ready_line = ai_proc.stdout.readline().strip()
    ai_ready = json.loads(ai_ready_line)
    assert ai_ready["ready"] is True
    ai_port, ai_tok = ai_ready["port"], ai_ready["token"]
    print(f"[vb-ai-worker] ready on 127.0.0.1:{ai_port}")

    def ai_get(path):
        req = urllib.request.Request(
            f"http://127.0.0.1:{ai_port}{path}",
            headers={"Authorization": f"Bearer {ai_tok}"}
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            return json.loads(resp.read().decode("utf-8"))

    health = ai_get("/health")
    assert health["ok"] is True
    hw = ai_get("/hardware")
    assert hw["cuda_available"] is True
    assert "4090" in (hw["gpu_name"] or "")
    print(f"[vb-ai-worker] GPU={hw['gpu_name']}, VRAM={hw['vram_used_mb']}/{hw['vram_total_mb']} MiB, Temp={hw['gpu_temp_c']}C")

    mods = ai_get("/models")
    assert len(mods["models"]) >= 6
    print(f"[vb-ai-worker] catalog={len(mods['models'])} models, installed={sum(1 for m in mods['models'] if m['installed'])}")
finally:
    ai_proc.terminate()
    ai_proc.wait(timeout=5)
print("[vb-ai-worker] clean shutdown OK")
"@

$PyScriptPath = Join-Path $TmpDir "e2e_check.py"
[System.IO.File]::WriteAllText($PyScriptPath, $PyCheck, [System.Text.Encoding]::UTF8)

try {
    & $AiPy $PyScriptPath
    if ($LASTEXITCODE -ne 0) { throw "E2E Python check failed" }
} finally {
    if (Test-Path $TmpDir) { Remove-Item -Recurse -Force $TmpDir }
}

Write-Host "=== Stage 1 E2E Integration Check PASSED ==="
