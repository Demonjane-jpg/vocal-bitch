"""Milestone F local SFX/loop synthesis, offline Windows SpeechSynthesizer TTS, and visuals timeline."""

from __future__ import annotations

import base64
from bisect import bisect_right
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import soundfile as sf

from ..model_manager import ModelManager

VALID_SFX_PRESETS = {"drum_loop", "sub_drop", "riser", "vinyl_crackle", "ambient_drone"}
VALID_SFX_MODES = {"procedural_dsp", "neural"}
VALID_TTS_MODES = {"system_tts", "neural"}

_LRC_TS_RE = re.compile(r"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]")
_LRC_OFFSET_RE = re.compile(r"^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$", re.IGNORECASE)
_LRC_META_RE = re.compile(r"^\s*\[(?:ti|ar|al|au|lr|length|by|re|tool|ve):[^\]]*\]\s*$", re.IGNORECASE)
_MAX_VISUAL_FRAMES = 72000  # Up to 2 hours at 10 fps

# Completely static PowerShell script (no string interpolation of user text or paths!).
# Text arrives over UTF-8 stdin; output path and rate arrive via environment variables.
_STATIC_TTS_PS = (
    "$ErrorActionPreference = 'Stop'\n"
    "[Console]::InputEncoding = [System.Text.Encoding]::UTF8\n"
    "$text = [Console]::In.ReadToEnd()\n"
    "Add-Type -AssemblyName System.Speech\n"
    "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer\n"
    "try {\n"
    "  $s.Rate = [int]$env:VB_TTS_RATE\n"
    "  $s.SetOutputToWaveFile($env:VB_TTS_OUT)\n"
    "  $s.Speak($text)\n"
    "} finally {\n"
    "  $s.Dispose()\n"
    "}\n"
)
_STATIC_TTS_PS_B64 = base64.b64encode(_STATIC_TTS_PS.encode("utf-16le")).decode("ascii")


def _parse_lrc_timeline(lyrics_text: str) -> List[Tuple[float, str]]:
    """Parse LRC timestamps into sorted (start_sec, text) pairs; returns [] if untimed."""
    offset_sec = 0.0
    entries: List[Tuple[float, str]] = []
    for raw_line in (lyrics_text or "").splitlines():
        off_m = _LRC_OFFSET_RE.match(raw_line)
        if off_m:
            try:
                offset_sec = float(int(off_m.group(1))) / 1000.0
            except ValueError:
                pass
            continue
        if _LRC_META_RE.match(raw_line):
            continue
        ts_matches = list(_LRC_TS_RE.finditer(raw_line))
        if not ts_matches:
            continue
        lyric_body = _LRC_TS_RE.sub("", raw_line).strip()
        for m in ts_matches:
            mins = int(m.group(1))
            secs = int(m.group(2))
            frac_str = m.group(3)
            if frac_str is None:
                frac = 0.0
            elif len(frac_str) == 1:
                frac = int(frac_str) / 10.0
            elif len(frac_str) == 2:
                frac = int(frac_str) / 100.0
            else:
                frac = int(frac_str) / 1000.0
            entries.append((mins * 60.0 + secs + frac, lyric_body))

    if not entries:
        return []
    # LRC spec: positive [offset:+ms] makes lyrics appear earlier (subtract from tag time).
    shifted = [(max(0.0, t - offset_sec), txt) for t, txt in entries]
    shifted.sort(key=lambda item: item[0])
    return shifted


def generate_sound_effect(
    mgr: ModelManager,
    preset: str,
    duration_sec: float,
    tempo_bpm: float,
    output_path: str,
    mode: str = "procedural_dsp",
    seed: Optional[int] = None,
) -> Dict[str, Any]:
    _ = mgr  # Reserved for future neural SFX catalog gating.
    clean_mode = (mode or "procedural_dsp").strip().lower()
    if clean_mode not in VALID_SFX_MODES:
        raise ValueError(f"Unsupported SFX mode '{mode}'. Use one of {sorted(VALID_SFX_MODES)}.")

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

    if not isinstance(output_path, str) or not output_path.strip() or "\x00" in output_path:
        raise ValueError("Invalid output WAV path.")
    kind = (preset or "drum_loop").strip().lower()
    if kind not in VALID_SFX_PRESETS:
        raise ValueError(f"Unsupported SFX preset '{preset}'. Choose from {sorted(VALID_SFX_PRESETS)}.")

    raw_dur = float(duration_sec)
    if not math.isfinite(raw_dur) or raw_dur <= 0.0:
        raise ValueError("duration_sec must be a positive finite number.")
    raw_bpm = float(tempo_bpm)
    if not math.isfinite(raw_bpm) or raw_bpm <= 0.0:
        raise ValueError("tempo_bpm must be a positive finite number.")

    sr = 48000
    dur = max(0.25, min(30.0, raw_dur))
    n = max(1, int(round(sr * dur)))
    # Use float64 time/phase accumulation to eliminate float32 cumsum frequency quantization jitter.
    t64 = np.arange(n, dtype=np.float64) / float(sr)
    rng = np.random.default_rng(seed)

    stereo = np.zeros((n, 2), dtype=np.float32)
    if kind == "drum_loop":
        bpm = max(50.0, min(220.0, raw_bpm))
        step_sec = 60.0 / (bpm * 2.0)  # 8th-note grid
        step_frames = max(1, int(round(step_sec * sr)))
        total_steps = max(1, math.ceil(n / step_frames))
        for s_idx in range(total_steps):
            start = s_idx * step_frames
            if start >= n:
                break
            pos = s_idx % 8
            # Kick on steps 0, 3, 4
            if pos in (0, 3, 4):
                k_len = min(n - start, int(0.18 * sr))
                kt = np.arange(k_len, dtype=np.float64) / float(sr)
                f_inst = 48.0 + 110.0 * np.exp(-kt * 28.0)
                phase = np.mod(2.0 * np.pi * np.cumsum(f_inst, dtype=np.float64) / float(sr), 2.0 * np.pi)
                kick = (0.72 * np.sin(phase) * np.exp(-kt * 16.0)).astype(np.float32)
                stereo[start : start + k_len, 0] += kick
                stereo[start : start + k_len, 1] += kick
            # Snare on steps 2, 6
            if pos in (2, 6):
                sn_len = min(n - start, int(0.16 * sr))
                st = np.arange(sn_len, dtype=np.float64) / float(sr)
                body = (0.28 * np.sin(2.0 * np.pi * 190.0 * st) * np.exp(-st * 22.0)).astype(np.float32)
                noise = (rng.normal(0.0, 0.22, size=sn_len) * np.exp(-st * 18.0)).astype(np.float32)
                sn = body + noise
                stereo[start : start + sn_len, 0] += sn
                stereo[start : start + sn_len, 1] += sn
            # Hi-hat on every 8th note with slight stereo spread
            hh_len = min(n - start, int(0.05 * sr))
            ht = np.arange(hh_len, dtype=np.float64) / float(sr)
            hh = (rng.normal(0.0, 0.14, size=hh_len) * np.exp(-ht * 65.0)).astype(np.float32)
            hh = np.diff(hh, prepend=0.0).astype(np.float32)
            pan = 0.85 if (s_idx % 2 == 0) else 1.15
            stereo[start : start + hh_len, 0] += hh * pan
            stereo[start : start + hh_len, 1] += hh * (2.0 - pan)
    elif kind == "sub_drop":
        freq = 110.0 * np.exp(-t64 * 1.4) + 28.0
        phase = np.mod(2.0 * np.pi * np.cumsum(freq, dtype=np.float64) / float(sr), 2.0 * np.pi)
        sig = (0.75 * np.sin(phase) * np.exp(-t64 * 0.9)).astype(np.float32)
        stereo[:, 0] = sig
        stereo[:, 1] = sig
    elif kind == "riser":
        freq = 160.0 + (2200.0 - 160.0) * (t64 / dur) ** 2
        phase = np.mod(2.0 * np.pi * np.cumsum(freq, dtype=np.float64) / float(sr), 2.0 * np.pi)
        env = np.clip(t64 / dur, 0.0, 1.0)
        noise = (rng.normal(0.0, 0.18, size=n) * env).astype(np.float32)
        tone = (0.35 * np.sin(phase) * env).astype(np.float32)
        stereo[:, 0] = tone + noise
        stereo[:, 1] = tone - 0.8 * noise
    elif kind == "vinyl_crackle":
        hiss = rng.normal(0.0, 0.015, size=(n, 2)).astype(np.float32)
        pops = np.zeros((n, 2), dtype=np.float32)
        n_pops = max(4, int(dur * 12))
        hi = max(1, n - 4)
        indices = rng.integers(0, hi, size=n_pops)
        for idx in indices:
            amp = float(rng.uniform(0.08, 0.25))
            pops[idx : min(n, idx + 2), 0] += amp
            pops[idx : min(n, idx + 2), 1] += amp * 0.85
        stereo = hiss + pops
    else:
        # ambient_drone
        drone_l = (
            0.22 * np.sin(np.mod(2.0 * np.pi * 110.0 * t64, 2.0 * np.pi))
            + 0.16 * np.sin(np.mod(2.0 * np.pi * 164.81 * t64, 2.0 * np.pi))
            + 0.10 * np.sin(np.mod(2.0 * np.pi * 220.4 * t64, 2.0 * np.pi))
        )
        drone_r = (
            0.22 * np.sin(np.mod(2.0 * np.pi * 110.3 * t64, 2.0 * np.pi))
            + 0.16 * np.sin(np.mod(2.0 * np.pi * 165.1 * t64, 2.0 * np.pi))
            + 0.10 * np.sin(np.mod(2.0 * np.pi * 219.8 * t64, 2.0 * np.pi))
        )
        fade_len = min(0.1, dur * 0.5)
        fade = np.minimum(1.0, np.minimum(t64 / max(fade_len, 1e-6), np.maximum(0.0, (dur - t64) / max(fade_len, 1e-6))))
        stereo[:, 0] = (drone_l * fade).astype(np.float32)
        stereo[:, 1] = (drone_r * fade).astype(np.float32)

    out = Path(output_path)
    if out.exists() and out.is_dir():
        raise ValueError(f"Output path is a directory: {output_path}")
    out_abs = out.resolve()
    out_abs.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".vb_sfx_", suffix=".wav", dir=str(out_abs.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        sf.write(str(tmp_path), np.clip(stereo, -0.98, 0.98), sr, format="WAV", subtype="PCM_24")
        os.replace(str(tmp_path), str(out_abs))
    except sf.SoundFileError as exc:
        tmp_path.unlink(missing_ok=True)
        raise ValueError(f"Failed to write generated WAV: {exc}") from exc
    except BaseException:
        tmp_path.unlink(missing_ok=True)
        raise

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
    _ = mgr  # Reserved for future neural TTS catalog gating.
    if not isinstance(text, str) or "\x00" in text:
        raise ValueError("Spoken text contains invalid characters.")
    clean_text = text.strip()
    if not clean_text:
        raise ValueError("Spoken text must not be empty.")
    if len(clean_text) > 20000:
        raise ValueError("Spoken text exceeds maximum length (20,000 characters).")

    clean_mode = (mode or "system_tts").strip().lower()
    if clean_mode not in VALID_TTS_MODES:
        raise ValueError(f"Unsupported TTS mode '{mode}'. Use one of {sorted(VALID_TTS_MODES)}.")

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

    if not isinstance(output_path, str) or not output_path.strip() or "\x00" in output_path:
        raise ValueError("Invalid output WAV path.")

    if sys.platform != "win32":
        raise RuntimeError("Offline System.Speech TTS is only supported on Windows.")
    ps_exe = shutil.which("powershell") or shutil.which("powershell.exe")
    if not ps_exe:
        raise RuntimeError("Windows PowerShell was not found on PATH for System.Speech TTS.")

    out = Path(output_path)
    if out.exists() and out.is_dir():
        raise ValueError(f"Output path is a directory: {output_path}")
    out_abs = out.resolve()
    out_abs.parent.mkdir(parents=True, exist_ok=True)
    safe_rate = max(-10, min(10, int(rate)))

    # Write to a temp WAV inside out_abs.parent and atomically replace on success.
    fd, tmp_name = tempfile.mkstemp(prefix=".vb_tts_", suffix=".wav", dir=str(out_abs.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)

    env = dict(os.environ)
    env["VB_TTS_OUT"] = str(tmp_path)
    env["VB_TTS_RATE"] = str(safe_rate)

    timeout_sec = max(25, min(180, 20 + len(clean_text) // 40))
    try:
        res = subprocess.run(
            [ps_exe, "-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", _STATIC_TTS_PS_B64],
            input=clean_text.encode("utf-8"),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
            timeout=timeout_sec,
        )
        if res.returncode != 0 or not tmp_path.is_file() or tmp_path.stat().st_size == 0:
            err_msg = res.stderr.decode("utf-8", errors="replace").strip()
            raise RuntimeError(f"Offline Windows SpeechSynthesizer failed: {err_msg or f'exit {res.returncode}'}")
        os.replace(str(tmp_path), str(out_abs))
    except subprocess.TimeoutExpired as exc:
        tmp_path.unlink(missing_ok=True)
        raise RuntimeError(f"Offline Windows SpeechSynthesizer timed out after {timeout_sec}s.") from exc
    except OSError as exc:
        tmp_path.unlink(missing_ok=True)
        raise RuntimeError(f"Failed to run offline Windows SpeechSynthesizer: {exc}") from exc
    except BaseException:
        tmp_path.unlink(missing_ok=True)
        raise

    return {
        "accepted": True,
        "status": "completed",
        "mode": "system_tts",
        "output_path": str(out),
        "bytes": out_abs.stat().st_size,
    }


def build_lyric_visual_timeline(wav_path: str, lyrics_text: str = "") -> Dict[str, Any]:
    if not isinstance(wav_path, str) or not wav_path.strip() or "\x00" in wav_path:
        raise ValueError("Invalid audio file path.")
    p = Path(wav_path)
    if not p.is_file():
        raise FileNotFoundError(f"Audio file not found: {wav_path}")

    try:
        data, sr = sf.read(str(p), dtype="float32", always_2d=True)
    except sf.SoundFileError as exc:
        raise ValueError(f"Invalid or unsupported audio file: {exc}") from exc

    if data.size == 0 or sr <= 0:
        raise ValueError("Audio file contains no samples.")
    if not np.all(np.isfinite(data)):
        raise ValueError("Audio file contains NaN or Inf samples.")

    mono = np.mean(data.astype(np.float64), axis=1)
    n = int(mono.shape[0])
    dur = float(n / float(sr))
    fps = 10
    hop = max(1, int(round(sr / float(fps))))
    if n // hop > _MAX_VISUAL_FRAMES:
        hop = max(1, math.ceil(n / float(_MAX_VISUAL_FRAMES)))
        fps = max(1, int(round(sr / float(hop))))

    lrc_entries = _parse_lrc_timeline(lyrics_text or "")
    lrc_times = [item[0] for item in lrc_entries]
    plain_lines = [ln.strip() for ln in (lyrics_text or "").splitlines() if ln.strip()]

    frames: List[Dict[str, Any]] = []
    for start in range(0, n, hop):
        seg = mono[start : min(n, start + hop)]
        if seg.size == 0:
            continue
        rms = float(np.sqrt(np.mean(seg * seg)))
        energy = round(max(0.0, min(1.0, rms * 3.2)), 3)
        if seg.size > 1:
            diff = np.diff(seg, prepend=seg[0])
            diff_rms = float(np.sqrt(np.mean(diff * diff)))
        else:
            diff_rms = 0.0
        brightness = round(max(0.0, min(1.0, (diff_rms / max(1e-4, rms)) * 0.55)), 3)
        time_sec = round(float(start) / float(sr), 3)

        lyric_line = ""
        if lrc_entries:
            idx = bisect_right(lrc_times, time_sec) - 1
            if idx >= 0:
                lyric_line = lrc_entries[idx][1]
        elif plain_lines and dur > 0.0:
            line_idx = min(len(plain_lines) - 1, int(math.floor((time_sec / dur) * len(plain_lines))))
            lyric_line = plain_lines[line_idx]

        frames.append(
            {
                "time_sec": time_sec,
                "energy": energy,
                "brightness": brightness,
                "lyric": lyric_line,
            }
        )

    return {
        "duration_sec": round(dur, 3),
        "fps": fps,
        "timed_lrc": bool(lrc_entries),
        "frames": frames,
    }
