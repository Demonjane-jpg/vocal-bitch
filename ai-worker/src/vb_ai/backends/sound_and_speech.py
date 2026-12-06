"""Studio SFX/beat synthesis, Kokoro-82M neural TTS (+ Windows SAPI fallback), and lyric visuals timeline."""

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
import threading
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import soundfile as sf

from ..model_manager import ModelManager

KOKORO_MODEL_ID = "kokoro-v1-onnx"
NEURAL_SFX_MODEL_ID = "acestep-v15-xl-turbo"

VALID_SFX_PRESETS = {
    "drum_loop",
    "trap_beat",
    "lofi_beat",
    "pop_chords",
    "synth_bass",
    "sub_drop",
    "riser",
    "vinyl_crackle",
    "ambient_drone",
}
VALID_SFX_MODES = {"procedural_dsp", "neural"}
VALID_TTS_MODES = {"system_tts", "neural", "auto"}

KOKORO_VOICES: List[Dict[str, str]] = [
    {"id": "af_heart", "name": "Heart (US Female · Warm Expressive)", "lang": "en-us"},
    {"id": "af_bella", "name": "Bella (US Female · Bright Clear)", "lang": "en-us"},
    {"id": "af_nova", "name": "Nova (US Female · Modern Pop)", "lang": "en-us"},
    {"id": "af_sarah", "name": "Sarah (US Female · Smooth Narrator)", "lang": "en-us"},
    {"id": "af_sky", "name": "Sky (US Female · Soft Airy)", "lang": "en-us"},
    {"id": "af_nicole", "name": "Nicole (US Female · Intimate Whisper)", "lang": "en-us"},
    {"id": "am_michael", "name": "Michael (US Male · Studio Warm)", "lang": "en-us"},
    {"id": "am_adam", "name": "Adam (US Male · Deep Broadcast)", "lang": "en-us"},
    {"id": "am_echo", "name": "Echo (US Male · Clean Natural)", "lang": "en-us"},
    {"id": "am_fenrir", "name": "Fenrir (US Male · Bold Dramatic)", "lang": "en-us"},
    {"id": "am_onyx", "name": "Onyx (US Male · Velvet Low)", "lang": "en-us"},
    {"id": "bf_emma", "name": "Emma (UK Female · Crisp Studio)", "lang": "en-gb"},
    {"id": "bf_isabella", "name": "Isabella (UK Female · Poised)", "lang": "en-gb"},
    {"id": "bm_george", "name": "George (UK Male · Classic Baritone)", "lang": "en-gb"},
    {"id": "bm_lewis", "name": "Lewis (UK Male · Expressive)", "lang": "en-gb"},
]

_KOKORO_LOCK = threading.Lock()
_CACHED_KOKORO: Dict[str, Any] = {}

_LRC_TS_RE = re.compile(r"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]")
_LRC_OFFSET_RE = re.compile(r"^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$", re.IGNORECASE)
_LRC_META_RE = re.compile(r"^\s*\[(?:ti|ar|al|au|lr|length|by|re|tool|ve):[^\]]*\]\s*$", re.IGNORECASE)
_MAX_VISUAL_FRAMES = 72000  # Up to 2 hours at 10 fps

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


def _soft_sat(x: np.ndarray, drive: float = 1.6) -> np.ndarray:
    return np.tanh(x * drive) / math.tanh(drive)


def _butter_filter(x: np.ndarray, sr: int, cutoff: float | Tuple[float, float], btype: str, order: int = 2) -> np.ndarray:
    try:
        from scipy import signal

        nyq = 0.5 * float(sr)
        if isinstance(cutoff, tuple):
            wn = (max(0.001, min(0.98, cutoff[0] / nyq)), max(0.002, min(0.99, cutoff[1] / nyq)))
        else:
            wn = max(0.001, min(0.99, float(cutoff) / nyq))
        sos = signal.butter(order, wn, btype=btype, output="sos")
        return signal.sosfilt(sos, x, axis=0).astype(np.float32)
    except Exception:
        return x.astype(np.float32)


def _synth_kick(length: int, sr: int, base_hz: float = 44.0, click: float = 0.25, decay: float = 10.5) -> np.ndarray:
    kt = np.arange(length, dtype=np.float64) / float(sr)
    f_inst = base_hz + 150.0 * np.exp(-kt * 42.0) + 28.0 * np.exp(-kt * 11.0)
    phase = 2.0 * np.pi * np.cumsum(f_inst) / float(sr)
    body = np.sin(phase) * np.exp(-kt * decay)
    beater = click * np.sin(2.0 * np.pi * 1650.0 * kt * np.exp(-kt * 120.0)) * np.exp(-kt * 210.0)
    env_atk = np.minimum(1.0, kt / 0.0012)
    return _soft_sat((body * 0.85 + beater) * env_atk, 1.9).astype(np.float32)


def _synth_snare(length: int, sr: int, rng: np.random.Generator, bright: float = 1.0) -> Tuple[np.ndarray, np.ndarray]:
    st = np.arange(length, dtype=np.float64) / float(sr)
    f_body = 178.0 + 95.0 * np.exp(-st * 65.0)
    body = 0.42 * np.sin(2.0 * np.pi * np.cumsum(f_body) / float(sr)) * np.exp(-st * 21.0)
    snap = 0.18 * np.sin(2.0 * np.pi * 340.0 * st) * np.exp(-st * 48.0)
    n_l = rng.normal(0.0, 0.34 * bright, size=length).astype(np.float32)
    n_r = rng.normal(0.0, 0.34 * bright, size=length).astype(np.float32)
    n_l = _butter_filter(n_l, sr, (950.0, 9500.0), "bandpass", 2)
    n_r = _butter_filter(n_r, sr, (950.0, 9500.0), "bandpass", 2)
    wire_env = (np.exp(-st * 15.0) + 0.25 * np.exp(-st * 6.5)).astype(np.float32)
    # Multi-tap clap transient layer at 0, 11, 21 ms for studio width
    clap_env = (np.exp(-st * 45.0) + 0.55 * np.exp(-np.maximum(0.0, st - 0.011) * 52.0) * (st >= 0.011)).astype(np.float32)
    out_l = _soft_sat(body + snap + n_l * wire_env * 0.85 + n_r * clap_env * 0.22, 1.5)
    out_r = _soft_sat(body + snap + n_r * wire_env * 0.85 + n_l * clap_env * 0.22, 1.5)
    return out_l.astype(np.float32), out_r.astype(np.float32)


def _synth_hat(length: int, sr: int, rng: np.random.Generator, open_hat: bool = False) -> np.ndarray:
    ht = np.arange(length, dtype=np.float64) / float(sr)
    # Classic 6-oscillator TR-808 inharmonic metallic cluster + high-passed crisp air
    ratios = (304.0, 449.0, 622.0, 773.0, 918.0, 1285.0)
    metal = np.zeros(length, dtype=np.float64)
    for f in ratios:
        metal += np.sign(np.sin(2.0 * np.pi * f * ht))
    metal *= 0.03
    air = rng.normal(0.0, 0.22, size=length)
    raw = _butter_filter((metal + air).astype(np.float32), sr, 6800.0, "highpass", 3)
    decay = 7.5 if open_hat else 58.0
    env = (np.minimum(1.0, ht / 0.0008) * np.exp(-ht * decay)).astype(np.float32)
    return (raw * env * 0.55).astype(np.float32)


def _synth_chord_pad(n: int, sr: int, bpm: float, rng: np.random.Generator, warm_lofi: bool = False) -> np.ndarray:
    t = np.arange(n, dtype=np.float64) / float(sr)
    # Lush Am9 -> Fmaj7 -> Cmaj9 -> G6 progression (1 bar per chord)
    chords = [
        (220.00, 261.63, 329.63, 392.00, 493.88),
        (174.61, 220.00, 261.63, 329.63, 392.00),
        (130.81, 196.00, 246.94, 293.66, 329.63),
        (196.00, 246.94, 293.66, 329.63, 392.00),
    ]
    bar_sec = 4.0 * 60.0 / bpm
    bar_n = max(1, int(round(bar_sec * sr)))
    out = np.zeros((n, 2), dtype=np.float64)
    detunes = (-0.006, -0.0025, 0.0, 0.0028, 0.0063)
    num_bars = max(1, math.ceil(n / bar_n))
    for b in range(num_bars):
        st = b * bar_n
        en = min(n, st + bar_n)
        ln = en - st
        bt = np.arange(ln, dtype=np.float64) / float(sr)
        chord = chords[b % len(chords)]
        # Smooth crossfade envelope per chord bar + gentle quarter-note sidechain pump for pop_chords
        env = np.minimum(1.0, bt / 0.045) * np.minimum(1.0, np.maximum(0.0, (bar_sec - bt) / 0.06))
        if not warm_lofi:
            beat_phase = np.mod(bt * (bpm / 60.0), 1.0)
            env *= 0.62 + 0.38 * np.minimum(1.0, beat_phase / 0.28)
        for ni, freq in enumerate(chord):
            ph0 = float(rng.uniform(0.0, 2.0 * np.pi))
            for di, dt in enumerate(detunes):
                f = freq * (1.0 + dt)
                # Band-limited warm saw/triangle blend (1st..5th harmonics)
                w = (
                    np.sin(2.0 * np.pi * f * bt + ph0)
                    + 0.42 * np.sin(4.0 * np.pi * f * bt + ph0)
                    + 0.22 * np.sin(6.0 * np.pi * f * bt + ph0)
                    + (0.10 if not warm_lofi else 0.03) * np.sin(8.0 * np.pi * f * bt + ph0)
                )
                pan = 0.22 + 0.56 * ((ni + di) % 5) / 4.0
                out[st:en, 0] += w * env * (1.0 - pan) * 0.035
                out[st:en, 1] += w * env * pan * 0.035
    cut = 1650.0 if warm_lofi else 4200.0
    filtered = _butter_filter(out.astype(np.float32), sr, cut, "lowpass", 2)
    filtered = _butter_filter(filtered, sr, 95.0, "highpass", 1)
    # Gentle stereo chorus shimmer via 11 ms delay modulation
    lfo = 1.0 + 0.06 * np.sin(2.0 * np.pi * 0.35 * t)[:, None]
    return _soft_sat(filtered * lfo.astype(np.float32), 1.25).astype(np.float32)


def _parse_lrc_timeline(lyrics_text: str) -> List[Tuple[float, str]]:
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
    shifted = [(max(0.0, t - offset_sec), txt) for t, txt in entries]
    shifted.sort(key=lambda item: item[0])
    return shifted


def _write_wav_atomic(out_path: Path, stereo: np.ndarray, sr: int) -> None:
    out_abs = out_path.resolve()
    out_abs.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".vb_snd_", suffix=".wav", dir=str(out_abs.parent))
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


def generate_sound_effect(
    mgr: ModelManager,
    preset: str,
    duration_sec: float,
    tempo_bpm: float,
    output_path: str,
    mode: str = "procedural_dsp",
    seed: Optional[int] = None,
    prompt: Optional[str] = None,
) -> Dict[str, Any]:
    clean_mode = (mode or "procedural_dsp").strip().lower()
    if clean_mode not in VALID_SFX_MODES:
        raise ValueError(f"Unsupported SFX mode '{mode}'. Use one of {sorted(VALID_SFX_MODES)}.")

    if not isinstance(output_path, str) or not output_path.strip() or "\x00" in output_path:
        raise ValueError("Invalid output WAV path.")
    out = Path(output_path)
    if out.exists() and out.is_dir():
        raise ValueError(f"Output path is a directory: {output_path}")

    raw_dur = float(duration_sec)
    if not math.isfinite(raw_dur) or raw_dur <= 0.0:
        raise ValueError("duration_sec must be a positive finite number.")
    raw_bpm = float(tempo_bpm)
    if not math.isfinite(raw_bpm) or raw_bpm <= 0.0:
        raise ValueError("tempo_bpm must be a positive finite number.")

    kind = (preset or "drum_loop").strip().lower()
    if clean_mode == "neural":
        if not mgr.is_installed(NEURAL_SFX_MODEL_ID):
            return {
                "accepted": False,
                "status": "model_not_installed",
                "model_id": NEURAL_SFX_MODEL_ID,
                "fallback_available": True,
                "message": (
                    f"Neural audio generator ('{NEURAL_SFX_MODEL_ID}') is not installed locally. "
                    "Download it in AI Model Manager or use mode='procedural_dsp' for instant local WAV synthesis."
                ),
            }
        from .music_router import generate_sfx_with_acestep_sync

        preset_prompts = {
            "drum_loop": f"punchy modern studio pop drum groove loop, crisp snare, tight kick, hi-hats, {raw_bpm:.0f} bpm, instrumental only",
            "trap_beat": f"hard modern trap drum beat with deep 808 bass, rolling crisp hi-hats, punchy clap, {raw_bpm:.0f} bpm, instrumental",
            "lofi_beat": f"warm lofi chillhop beat with dusty Rhodes chords, soft swung drums, subtle vinyl warmth, {raw_bpm:.0f} bpm, instrumental",
            "pop_chords": f"lush glossy modern pop synth chord progression pad in A minor, wide stereo, radio-ready, {raw_bpm:.0f} bpm, instrumental",
            "synth_bass": f"warm analog Moog synth bassline groove in A minor, punchy sub low-end, {raw_bpm:.0f} bpm, instrumental",
            "sub_drop": "cinematic deep sub bass drop impact sound effect, clean low-end sweep, studio mastering quality",
            "riser": "modern electronic tension riser sweep sound effect building into drop, wide stereo synth and noise",
            "vinyl_crackle": "subtle warm vintage vinyl record crackle and gentle analog tape room texture loop",
            "ambient_drone": "lush ethereal cinematic ambient pad drone in A minor, wide shimmering cathedral texture",
        }
        sfx_prompt = (prompt or "").strip() or preset_prompts.get(kind, f"studio instrumental {kind} loop, {raw_bpm:.0f} bpm")
        res = generate_sfx_with_acestep_sync(mgr, sfx_prompt, raw_dur, raw_bpm, out, seed=seed)
        return {
            "accepted": True,
            "status": "completed",
            "mode": "neural",
            "model_id": NEURAL_SFX_MODEL_ID,
            "preset": kind,
            "output_path": str(out),
            "duration_sec": res["duration_sec"],
            "sample_rate": res["sample_rate"],
        }

    if kind not in VALID_SFX_PRESETS:
        raise ValueError(f"Unsupported SFX preset '{preset}'. Choose from {sorted(VALID_SFX_PRESETS)}.")

    sr = 48000
    dur = max(0.25, min(30.0, raw_dur))
    bpm = max(50.0, min(220.0, raw_bpm))
    n = max(1, int(round(sr * dur)))
    t64 = np.arange(n, dtype=np.float64) / float(sr)
    rng = np.random.default_rng(seed)

    stereo = np.zeros((n, 2), dtype=np.float32)

    if kind in ("drum_loop", "trap_beat", "lofi_beat"):
        step16_sec = 60.0 / (bpm * 4.0)  # 16th-note grid
        step16 = max(1, int(round(step16_sec * sr)))
        total_steps = max(1, math.ceil(n / step16))
        swing_frac = 0.22 if kind == "lofi_beat" else (0.08 if kind == "drum_loop" else 0.04)

        if kind == "lofi_beat":
            stereo += _synth_chord_pad(n, sr, bpm, rng, warm_lofi=True) * 0.55

        kick_steps = {0, 6, 8, 14} if kind == "drum_loop" else ({0, 3, 10, 14} if kind == "trap_beat" else {0, 7, 10})
        snare_steps = {4, 12} if kind != "trap_beat" else {8}
        open_hat_steps = {14} if kind == "drum_loop" else ({6, 14} if kind == "trap_beat" else set())

        for s_idx in range(total_steps):
            swing_off = int(step16 * swing_frac) if (s_idx % 2 == 1) else 0
            start = s_idx * step16 + swing_off
            if start >= n:
                break
            pos = s_idx % 16
            if pos in kick_steps:
                decay = 5.2 if kind == "trap_beat" else (12.0 if kind == "lofi_beat" else 9.5)
                base_f = 38.0 if kind == "trap_beat" else 46.0
                k_len = min(n - start, int((0.42 if kind == "trap_beat" else 0.24) * sr))
                k = _synth_kick(k_len, sr, base_hz=base_f, click=0.14 if kind == "lofi_beat" else 0.28, decay=decay)
                vel = 1.0 if pos == 0 else 0.84
                stereo[start : start + k_len, 0] += k * 0.78 * vel
                stereo[start : start + k_len, 1] += k * 0.78 * vel
            if pos in snare_steps:
                sn_len = min(n - start, int(0.24 * sr))
                sl, sr_ch = _synth_snare(sn_len, sr, rng, bright=0.65 if kind == "lofi_beat" else 1.05)
                stereo[start : start + sn_len, 0] += sl * 0.72
                stereo[start : start + sn_len, 1] += sr_ch * 0.72
            # Crisp hats (+ trap 32nd-note rolls!)
            play_hat = (kind == "trap_beat") or (pos % 2 == 0) or (kind == "drum_loop" and pos in (11, 15))
            if play_hat:
                is_open = pos in open_hat_steps
                hh_len = min(n - start, int((0.18 if is_open else 0.055) * sr))
                hh = _synth_hat(hh_len, sr, rng, open_hat=is_open)
                vel = 0.95 if (pos % 4 == 0) else (0.68 if pos % 2 == 0 else 0.45)
                pan_l = 0.88 if (s_idx % 2 == 0) else 1.12
                stereo[start : start + hh_len, 0] += hh * vel * pan_l * (0.45 if kind == "lofi_beat" else 0.65)
                stereo[start : start + hh_len, 1] += hh * vel * (2.0 - pan_l) * (0.45 if kind == "lofi_beat" else 0.65)
                if kind == "trap_beat" and pos in (13, 15):
                    sub_st = start + step16 // 2
                    if sub_st < n:
                        rl = min(n - sub_st, int(0.035 * sr))
                        rh = _synth_hat(rl, sr, rng, open_hat=False) * 0.42
                        stereo[sub_st : sub_st + rl, 0] += rh * 1.1
                        stereo[sub_st : sub_st + rl, 1] += rh * 0.9
        if kind == "lofi_beat":
            # Subtle warm dust + tape lowpass
            crackle = _butter_filter(rng.normal(0.0, 0.008, size=(n, 2)).astype(np.float32), sr, (1200.0, 6200.0), "bandpass", 2)
            stereo = _butter_filter(stereo, sr, 8800.0, "lowpass", 2) + crackle
        stereo = _soft_sat(stereo, 1.35)
    elif kind == "pop_chords":
        stereo = _synth_chord_pad(n, sr, bpm, rng, warm_lofi=False)
    elif kind == "synth_bass":
        # Punchy 8th-note analog synth bassline (A1 -> F1 -> C2 -> G1)
        notes = (55.0, 43.65, 65.41, 49.0)
        bar_sec = 4.0 * 60.0 / bpm
        step_n = max(1, int(round((60.0 / (bpm * 2.0)) * sr)))
        for s_idx in range(math.ceil(n / step_n)):
            st = s_idx * step_n
            if st >= n:
                break
            en = min(n, st + step_n)
            ln = en - st
            bt = np.arange(ln, dtype=np.float64) / float(sr)
            bar_i = int((st / float(sr)) / bar_sec)
            f0 = notes[bar_i % len(notes)]
            accent = 1.0 if (s_idx % 4 == 0) else 0.72
            env = np.minimum(1.0, bt / 0.004) * np.exp(-bt * (5.0 if s_idx % 2 == 0 else 8.5))
            wave = (
                0.75 * np.sin(2.0 * np.pi * f0 * bt)
                + 0.36 * np.sin(4.0 * np.pi * f0 * bt)
                + 0.18 * np.sin(6.0 * np.pi * f0 * bt)
                + 0.09 * np.sin(8.0 * np.pi * f0 * bt)
            ) * env * accent
            stereo[st:en, 0] += wave.astype(np.float32)
            stereo[st:en, 1] += wave.astype(np.float32)
        stereo = _soft_sat(_butter_filter(stereo, sr, 620.0, "lowpass", 2), 1.8)
    elif kind == "sub_drop":
        freq = 115.0 * np.exp(-t64 * 1.9) + 30.0
        phase = 2.0 * np.pi * np.cumsum(freq) / float(sr)
        sub = np.sin(phase) * np.exp(-t64 * (2.2 / max(0.5, dur)))
        harm = 0.22 * np.sin(2.0 * phase) * np.exp(-t64 * 4.5)
        impact = _butter_filter(rng.normal(0.0, 0.35, size=(n, 2)).astype(np.float32), sr, 480.0, "lowpass", 2) * np.exp(-t64 * 18.0)[:, None].astype(np.float32)
        atk = np.minimum(1.0, t64 / 0.003)
        sig = _soft_sat(((sub + harm) * atk * 0.82).astype(np.float32), 1.5)
        stereo[:, 0] = sig + impact[:, 0]
        stereo[:, 1] = sig + impact[:, 1]
    elif kind == "riser":
        u = np.clip(t64 / dur, 0.0, 1.0)
        freq = 110.0 * (2.0 ** (4.2 * (u ** 1.7)))
        p1 = 2.0 * np.pi * np.cumsum(freq) / float(sr)
        p2 = 2.0 * np.pi * np.cumsum(freq * 1.007) / float(sr)
        p3 = 2.0 * np.pi * np.cumsum(freq * 0.993) / float(sr)
        env = (u ** 1.6) * np.minimum(1.0, np.maximum(0.0, (dur - t64) / 0.025))
        saw_l = (np.sin(p1) + 0.5 * np.sin(2 * p1) + 0.6 * np.sin(p2)) * 0.16 * env
        saw_r = (np.sin(p1) + 0.5 * np.sin(2 * p1) + 0.6 * np.sin(p3)) * 0.16 * env
        nl = _butter_filter(rng.normal(0.0, 0.28, size=n).astype(np.float32), sr, (400.0, 9500.0), "bandpass", 2)
        nr = _butter_filter(rng.normal(0.0, 0.28, size=n).astype(np.float32), sr, (400.0, 9500.0), "bandpass", 2)
        stereo[:, 0] = _soft_sat((saw_l + nl * env * 0.7).astype(np.float32), 1.3)
        stereo[:, 1] = _soft_sat((saw_r + nr * env * 0.7).astype(np.float32), 1.3)
    elif kind == "vinyl_crackle":
        hiss = _butter_filter(rng.normal(0.0, 0.022, size=(n, 2)).astype(np.float32), sr, (750.0, 7200.0), "bandpass", 2)
        warm_hum = (0.008 * np.sin(2.0 * np.pi * 60.0 * t64)).astype(np.float32)[:, None]
        pops = np.zeros((n, 2), dtype=np.float32)
        n_pops = max(6, int(dur * 16))
        hi = max(1, n - 16)
        for idx in rng.integers(0, hi, size=n_pops):
            amp = float(rng.uniform(0.05, 0.22)) * float(rng.choice([-1.0, 1.0]))
            plen = min(14, n - int(idx))
            pt = np.arange(plen, dtype=np.float32)
            pop_w = amp * np.exp(-pt * 0.55) * np.cos(pt * 1.4)
            pan = float(rng.uniform(0.25, 0.75))
            pops[idx : idx + plen, 0] += pop_w * (1.0 - pan)
            pops[idx : idx + plen, 1] += pop_w * pan
        stereo = hiss + warm_hum + _butter_filter(pops, sr, 900.0, "highpass", 1)
    else:
        # ambient_drone — lush evolving stereo pad with slow filter & pitch motion
        freqs = (110.0, 164.81, 220.0, 261.63, 329.63, 493.88)
        acc_l = np.zeros(n, dtype=np.float64)
        acc_r = np.zeros(n, dtype=np.float64)
        for idx, f in enumerate(freqs):
            lfo = 0.003 * np.sin(2.0 * np.pi * (0.11 + 0.04 * idx) * t64)
            amp = (0.16 / (1.0 + 0.28 * idx)) * (0.78 + 0.22 * np.sin(2.0 * np.pi * (0.08 + 0.03 * idx) * t64 + idx))
            ph_l = 2.0 * np.pi * np.cumsum(f * (1.0 + lfo)) / float(sr)
            ph_r = 2.0 * np.pi * np.cumsum(f * (1.0 - lfo + 0.0012)) / float(sr)
            acc_l += amp * (np.sin(ph_l) + 0.25 * np.sin(2.0 * ph_l))
            acc_r += amp * (np.sin(ph_r) + 0.25 * np.sin(2.0 * ph_r))
        fade_len = min(0.25, dur * 0.4)
        fade = np.minimum(1.0, np.minimum(t64 / max(fade_len, 1e-6), np.maximum(0.0, (dur - t64) / max(fade_len, 1e-6))))
        stereo[:, 0] = (acc_l * fade).astype(np.float32)
        stereo[:, 1] = (acc_r * fade).astype(np.float32)
        stereo = _butter_filter(stereo, sr, 3200.0, "lowpass", 2)

    # Normalize gently to -1.5 dBFS ceiling if loud, preserving vinyl subtlety
    peak = float(np.max(np.abs(stereo)))
    if kind != "vinyl_crackle" and peak > 1e-5:
        target = 10.0 ** (-1.5 / 20.0)
        if peak > target or peak < 0.35:
            stereo = stereo * min(3.0, target / peak)

    _write_wav_atomic(out, stereo, sr)
    return {
        "accepted": True,
        "status": "completed",
        "mode": "procedural_dsp",
        "preset": kind,
        "output_path": str(out),
        "duration_sec": round(dur, 3),
        "sample_rate": sr,
    }


def _synthesize_kokoro_sync(
    model_dir: Path,
    text: str,
    voice: str,
    rate: int,
    out_path: Path,
) -> Dict[str, Any]:
    from kokoro_onnx import Kokoro
    from scipy import signal

    onnx_path = model_dir / "kokoro-v1.0.onnx"
    voices_path = model_dir / "voices-v1.0.bin"
    if not onnx_path.is_file() or not voices_path.is_file():
        raise FileNotFoundError(f"Kokoro ONNX model files missing in {model_dir}")

    key = str(model_dir.resolve())
    with _KOKORO_LOCK:
        engine = _CACHED_KOKORO.get(key)
        if engine is None:
            engine = Kokoro(str(onnx_path), str(voices_path))
            _CACHED_KOKORO[key] = engine

    valid_ids = {v["id"]: v["lang"] for v in KOKORO_VOICES}
    clean_voice = voice if voice in valid_ids else "af_heart"
    lang = valid_ids[clean_voice]
    # Map rate (-10..+10) smoothly to Kokoro speaking speed (0.65..1.45)
    speed = max(0.65, min(1.45, 1.0 + float(rate) * 0.04))

    samples, src_sr = engine.create(text, voice=clean_voice, speed=speed, lang=lang)
    mono = np.asarray(samples, dtype=np.float32).reshape(-1)
    if mono.size == 0:
        raise RuntimeError("Kokoro TTS produced zero audio samples.")

    target_sr = 48000
    if int(src_sr) != target_sr:
        g = math.gcd(int(src_sr), target_sr)
        mono = signal.resample_poly(mono, target_sr // g, int(src_sr) // g).astype(np.float32)

    peak = float(np.max(np.abs(mono)))
    target_pk = 10.0 ** (-1.8 / 20.0)
    if peak > 1e-5:
        mono = mono * min(4.0, target_pk / peak)
    stereo = np.stack([mono, mono], axis=1).astype(np.float32)
    _write_wav_atomic(out_path, stereo, target_sr)
    return {
        "accepted": True,
        "status": "completed",
        "mode": "neural",
        "backend": "kokoro_onnx",
        "voice": clean_voice,
        "sample_rate": target_sr,
        "duration_sec": round(float(mono.shape[0]) / float(target_sr), 3),
        "output_path": str(out_path),
        "bytes": out_path.resolve().stat().st_size,
    }


def synthesize_speech(
    mgr: ModelManager,
    text: str,
    output_path: str,
    rate: int = 0,
    mode: str = "system_tts",
    voice: str = "af_heart",
) -> Dict[str, Any]:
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

    if not isinstance(output_path, str) or not output_path.strip() or "\x00" in output_path:
        raise ValueError("Invalid output WAV path.")
    out = Path(output_path)
    if out.exists() and out.is_dir():
        raise ValueError(f"Output path is a directory: {output_path}")

    safe_rate = max(-10, min(10, int(rate)))
    kokoro_installed = mgr.is_installed(KOKORO_MODEL_ID)

    if clean_mode == "neural" and not kokoro_installed:
        return {
            "accepted": False,
            "status": "model_not_installed",
            "model_id": KOKORO_MODEL_ID,
            "fallback_available": True,
            "message": (
                f"Neural expressive TTS weights ('{KOKORO_MODEL_ID}', 337 MB) are not installed locally. "
                "Download it in AI Model Manager or use mode='system_tts' for offline Windows speech."
            ),
        }

    if clean_mode in ("neural", "auto") and kokoro_installed:
        entry = mgr.get_entry(KOKORO_MODEL_ID)
        model_dir = mgr.models_dir / entry.local_subdir  # type: ignore[union-attr]
        return _synthesize_kokoro_sync(model_dir, clean_text, voice or "af_heart", safe_rate, out)

    if sys.platform != "win32":
        raise RuntimeError("Offline System.Speech TTS is only supported on Windows.")
    ps_exe = shutil.which("powershell") or shutil.which("powershell.exe")
    if not ps_exe:
        raise RuntimeError("Windows PowerShell was not found on PATH for System.Speech TTS.")

    out_abs = out.resolve()
    out_abs.parent.mkdir(parents=True, exist_ok=True)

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
