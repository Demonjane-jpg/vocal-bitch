"""Milestone F local SFX/loop synthesis, offline Windows SpeechSynthesizer TTS, and visuals timeline."""

from __future__ import annotations

import math
from pathlib import Path
import subprocess
from typing import Any, Dict, List

import numpy as np
import soundfile as sf

from ..model_manager import ModelManager


def generate_sound_effect(
    mgr: ModelManager,
    preset: str,
    duration_sec: float,
    tempo_bpm: float,
    output_path: str,
    mode: str = "procedural_dsp",
) -> Dict[str, Any]:
    clean_mode = (mode or "procedural_dsp").strip().lower()
    if clean_mode == "neural":
        return {
            "accepted": False,
            "status": "model_not_installed",
            "fallback_available": True,
            "message": (
                "Neural audio SFX weights (e.g., AudioLDM / TangoFlux) are not installed locally. "
                "Use mode='procedural_dsp' for immediate local WAV synthesis."
            ),
        }

    sr = 48000
    dur = max(0.25, min(30.0, float(duration_sec)))
    n = int(sr * dur)
    t = np.arange(n, dtype=np.float32) / float(sr)
    kind = (preset or "drum_loop").strip().lower()
    rng = np.random.default_rng(42)

    stereo = np.zeros((n, 2), dtype=np.float32)
    if kind == "drum_loop":
        bpm = max(50.0, min(220.0, float(tempo_bpm or 120.0)))
        step_sec = 60.0 / (bpm * 2.0) # 8th-note grid
        step_frames = max(1, int(step_sec * sr))
        total_steps = max(1, n // step_frames)
        for s_idx in range(total_steps):
            start = s_idx * step_frames
            pos = s_idx % 8
            # Kick on steps 0, 3, 4
            if pos in (0, 3, 4):
                k_len = min(n - start, int(0.18 * sr))
                kt = np.arange(k_len, dtype=np.float32) / float(sr)
                f_inst = 48.0 + 110.0 * np.exp(-kt * 28.0)
                phase = 2.0 * np.pi * np.cumsum(f_inst) / float(sr)
                kick = 0.72 * np.sin(phase) * np.exp(-kt * 16.0)
                stereo[start : start + k_len, 0] += kick
                stereo[start : start + k_len, 1] += kick
            # Snare on steps 2, 6
            if pos in (2, 6):
                sn_len = min(n - start, int(0.16 * sr))
                st = np.arange(sn_len, dtype=np.float32) / float(sr)
                body = 0.28 * np.sin(2.0 * np.pi * 190.0 * st) * np.exp(-st * 22.0)
                noise = rng.normal(0.0, 0.22, size=sn_len).astype(np.float32) * np.exp(-st * 18.0)
                sn = body + noise
                stereo[start : start + sn_len, 0] += sn
                stereo[start : start + sn_len, 1] += sn
            # Hi-hat on every 8th note with slight stereo spread
            hh_len = min(n - start, int(0.05 * sr))
            ht = np.arange(hh_len, dtype=np.float32) / float(sr)
            hh = rng.normal(0.0, 0.14, size=hh_len).astype(np.float32) * np.exp(-ht * 65.0)
            # 1-sample diff emphasizes crisp top end
            hh = np.diff(hh, prepend=0.0).astype(np.float32)
            pan = 0.85 if (s_idx % 2 == 0) else 1.15
            stereo[start : start + hh_len, 0] += hh * pan
            stereo[start : start + hh_len, 1] += hh * (2.0 - pan)
    elif kind == "sub_drop":
        freq = 110.0 * np.exp(-t * 1.4) + 28.0
        phase = 2.0 * np.pi * np.cumsum(freq) / float(sr)
        sig = 0.75 * np.sin(phase) * np.exp(-t * 0.9)
        stereo[:, 0] = sig
        stereo[:, 1] = sig
    elif kind == "riser":
        freq = 160.0 + (2200.0 - 160.0) * (t / dur) ** 2
        phase = 2.0 * np.pi * np.cumsum(freq) / float(sr)
        env = np.clip(t / dur, 0.0, 1.0)
        noise = rng.normal(0.0, 0.18, size=n).astype(np.float32) * env
        tone = 0.35 * np.sin(phase) * env
        stereo[:, 0] = tone + noise
        stereo[:, 1] = tone - 0.8 * noise
    elif kind == "vinyl_crackle":
        hiss = rng.normal(0.0, 0.015, size=(n, 2)).astype(np.float32)
        pops = np.zeros((n, 2), dtype=np.float32)
        n_pops = max(4, int(dur * 12))
        indices = rng.integers(0, max(1, n - 4), size=n_pops)
        for idx in indices:
            amp = float(rng.uniform(0.08, 0.25))
            pops[idx : idx + 2, 0] += amp
            pops[idx : idx + 2, 1] += amp * 0.85
        stereo = hiss + pops
    else:
        # ambient_drone
        drone_l = (
            0.22 * np.sin(2.0 * np.pi * 110.0 * t)
            + 0.16 * np.sin(2.0 * np.pi * 164.81 * t)
            + 0.10 * np.sin(2.0 * np.pi * 220.4 * t)
        )
        drone_r = (
            0.22 * np.sin(2.0 * np.pi * 110.3 * t)
            + 0.16 * np.sin(2.0 * np.pi * 165.1 * t)
            + 0.10 * np.sin(2.0 * np.pi * 219.8 * t)
        )
        fade = np.minimum(1.0, np.minimum(t / 0.1, (dur - t) / 0.1))
        stereo[:, 0] = drone_l * fade
        stereo[:, 1] = drone_r * fade

    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(out), np.clip(stereo, -0.98, 0.98), sr, subtype="PCM_24")

    return {
        "accepted": True,
        "status": "completed",
        "mode": "procedural_dsp",
        "preset": kind,
        "output_path": str(out),
        "duration_sec": round(dur, 3),
        "sample_rate": sr,
    }


def synthesize_speech(
    mgr: ModelManager,
    text: str,
    output_path: str,
    rate: int = 0,
    mode: str = "system_tts",
) -> Dict[str, Any]:
    clean_text = (text or "").strip()
    if not clean_text:
        raise ValueError("Spoken text must not be empty.")

    clean_mode = (mode or "system_tts").strip().lower()
    if clean_mode == "neural":
        return {
            "accepted": False,
            "status": "model_not_installed",
            "fallback_available": True,
            "message": (
                "Neural expressive TTS weights (e.g., Kokoro / Chatterbox) are not installed locally. "
                "Use mode='system_tts' for immediate offline Windows speech WAV generation."
            ),
        }

    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    safe_rate = max(-10, min(10, int(rate)))
    escaped_text = clean_text.replace("'", "''")
    escaped_out = str(out).replace("'", "''")

    ps_script = (
        "Add-Type -AssemblyName System.Speech; "
        "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
        f"$s.Rate = {safe_rate}; "
        f"$s.SetOutputToWaveFile('{escaped_out}'); "
        f"$s.Speak('{escaped_text}'); "
        "$s.Dispose()"
    )
    res = subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_script],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=20,
    )
    if res.returncode != 0 or not out.is_file() or out.stat().st_size == 0:
        raise RuntimeError(f"Offline Windows SpeechSynthesizer failed: {res.stderr.strip()}")

    return {
        "accepted": True,
        "status": "completed",
        "mode": "system_tts",
        "output_path": str(out),
        "bytes": out.stat().st_size,
    }


def build_lyric_visual_timeline(wav_path: str, lyrics_text: str = "") -> Dict[str, Any]:
    p = Path(wav_path)
    if not p.is_file():
        raise FileNotFoundError(f"Audio file not found: {wav_path}")

    data, sr = sf.read(str(p), dtype="float32", always_2d=True)
    if data.size == 0 or sr <= 0:
        raise ValueError("Audio file contains no samples.")

    mono = np.mean(data, axis=1)
    n = int(mono.shape[0])
    dur = float(n / sr)
    fps = 10
    hop = max(1, int(sr / fps))

    lines = [ln.strip() for ln in (lyrics_text or "").splitlines() if ln.strip()]
    frames: List[Dict[str, Any]] = []

    frame_idx = 0
    for start in range(0, n, hop):
        seg = mono[start : min(n, start + hop)]
        if seg.size == 0:
            continue
        rms = float(np.sqrt(np.mean(seg * seg)))
        energy = round(min(1.0, rms * 3.2), 3)
        diff_rms = float(np.sqrt(np.mean(np.diff(seg, prepend=seg[0]) ** 2))) if seg.size > 1 else 0.0
        brightness = round(min(1.0, (diff_rms / max(rms, 1e-4)) * 0.55), 3)
        time_sec = round(float(frame_idx) / float(fps), 2)

        lyric_line = ""
        if lines and dur > 0.0:
            line_idx = min(len(lines) - 1, int(math.floor((time_sec / dur) * len(lines))))
            lyric_line = lines[line_idx]

        frames.append(
            {
                "time_sec": time_sec,
                "energy": energy,
                "brightness": brightness,
                "lyric": lyric_line,
            }
        )
        frame_idx += 1

    return {"duration_sec": round(dur, 3), "fps": fps, "frames": frames}
