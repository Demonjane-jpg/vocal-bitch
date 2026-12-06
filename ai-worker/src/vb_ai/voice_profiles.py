"""Consent-gated personal voice profile store, real WAV acoustic profiling, and synthetic vocalists."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
import json
import math
from pathlib import Path
import re
import threading
import time
from typing import Any, Dict, List, Optional
import uuid

import numpy as np
import soundfile as sf

from ._storage_utils import atomic_write_json, ensure_inside_dir, strip_env_path, validate_safe_id
from .job_queue import JobQueue
from .model_manager import ModelManager

_PROFILE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_VC_CAPABILITIES = {"voice_conversion", "singing_voice_conversion", "zero_shot_svc"}


def get_default_voice_profiles_dir() -> Path:
    override = strip_env_path("VB_VOICE_PROFILES_DIR")
    if override is not None:
        return override
    local_app = strip_env_path("LOCALAPPDATA")
    if local_app is not None:
        return local_app / "VocalBitch" / "voice_profiles"
    return Path.home() / ".vocalbitch" / "voice_profiles"


_NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


def _hz_to_note_name(hz: float) -> str:
    if not isinstance(hz, (int, float)) or not math.isfinite(hz) or hz <= 0.0:
        return "N/A"
    midi = int(round(69.0 + 12.0 * math.log2(hz / 440.0)))
    octave = (midi // 12) - 1
    return f"{_NOTE_NAMES[midi % 12]}{octave}"


def _safe_float_created(item: Dict[str, Any]) -> float:
    val = item.get("created_at", 0.0)
    try:
        f = float(val)
        return f if math.isfinite(f) else 0.0
    except (TypeError, ValueError):
        return 0.0


def analyze_vocal_reference(wav_path: str | Path) -> Dict[str, Any]:
    """Inspect a real WAV file with numpy + soundfile for pitch range, dynamics, clipping, and noise."""
    raw_str = str(wav_path)
    if not raw_str.strip() or "\x00" in raw_str:
        raise ValueError("Invalid reference audio file path.")
    path = Path(wav_path)
    if not path.is_file():
        raise FileNotFoundError(f"Reference audio file not found: {path}")

    try:
        data, sr = sf.read(str(path), dtype="float32", always_2d=True)
    except sf.SoundFileError as exc:
        raise ValueError(f"Invalid or unsupported audio file: {exc}") from exc

    if data.size == 0 or sr <= 0:
        raise ValueError("Reference WAV file contains no audio samples.")
    if not np.all(np.isfinite(data)):
        raise ValueError("Reference WAV file contains NaN or Inf samples.")

    data64 = data.astype(np.float64)
    mono = np.mean(data64, axis=1)
    n_samples = int(mono.shape[0])
    duration_sec = round(float(n_samples / float(sr)), 3)

    peak_amp = float(np.max(np.abs(data64)))
    rms_amp = float(np.sqrt(np.mean(mono * mono)))
    peak_dbfs = round(20.0 * math.log10(max(1e-9, peak_amp)), 2)
    rms_dbfs = round(20.0 * math.log10(max(1e-9, rms_amp)), 2)
    clipping_count = int(np.sum(np.abs(data) >= 0.99))

    # Frame-level energy percentiles for honest SNR estimate (25 ms frames)
    frame_len = max(int(sr * 0.025), 64)
    hop_len = max(frame_len // 2, 32)
    frame_dbs: List[float] = []
    for start in range(0, max(1, n_samples - frame_len + 1), hop_len):
        seg = mono[start : start + frame_len]
        r = float(np.sqrt(np.mean(seg * seg)))
        frame_dbs.append(20.0 * math.log10(max(1e-9, r)))

    if frame_dbs:
        noise_floor_db = float(np.percentile(frame_dbs, 10))
        active_db = float(np.percentile(frame_dbs, 90))
        snr_estimate_db = round(max(0.0, active_db - noise_floor_db), 2)
    else:
        snr_estimate_db = 0.0

    # Window-normalized FFT autocorrelation F0 estimation across 40 ms windows (65 Hz .. 1000 Hz)
    # Normalizing by the Hann window's autocorrelation + requiring a strict local peak after
    # the first zero-crossing prevents bass/baritone vocals (65-110 Hz) from snapping to 1000 Hz
    # and reduces complexity from O(W^2) to O(W log W).
    win_len = max(int(sr * 0.040), 256)
    win_hop = max(int(sr * 0.020), 128)
    min_lag = max(2, int(sr / 1000.0))
    max_lag = min(win_len - 2, int(sr / 65.0))
    # Cap max_lag so window overlap remains well-conditioned (>= 25% of win_len)
    max_lag = min(max_lag, int(win_len * 0.72))
    f0_values: List[float] = []

    if max_lag > min_lag + 1 and n_samples >= win_len:
        window = np.hanning(win_len + 1)[:-1].astype(np.float64)
        nfft = 1 << (2 * win_len - 1).bit_length()
        wf = np.fft.rfft(window, n=nfft)
        win_acf = np.fft.irfft(wf * np.conj(wf), n=nfft)[:win_len]
        win_acf_norm = np.maximum(win_acf / max(win_acf[0], 1e-12), 1e-4)

        for start in range(0, n_samples - win_len + 1, win_hop):
            seg = mono[start : start + win_len]
            seg_rms = float(np.sqrt(np.mean(seg * seg)))
            if seg_rms < 0.005:  # Skip silence (~ -46 dBFS)
                continue
            w = (seg - float(np.mean(seg))) * window
            energy = float(np.dot(w, w))
            if energy <= 1e-12:
                continue
            spec = np.fft.rfft(w, n=nfft)
            raw_acf = np.fft.irfft(spec * np.conj(spec), n=nfft)[:win_len] / energy
            acf = raw_acf / win_acf_norm

            # Find first zero-crossing to skip the lag-0 main lobe (critical for bass F0 < 120 Hz)
            non_pos = np.flatnonzero(acf[1 : max_lag + 1] <= 0.0)
            if non_pos.size == 0:
                continue
            first_zero = int(non_pos[0]) + 1
            search_lo = max(min_lag, first_zero)
            if search_lo >= max_lag:
                continue

            sub = acf[search_lo - 1 : max_lag + 2]
            if sub.size < 3:
                continue
            mid = sub[1:-1]
            is_peak = (mid > sub[:-2]) & (mid >= sub[2:])
            peak_indices = np.flatnonzero(is_peak)
            if peak_indices.size == 0:
                continue

            best_rel = int(peak_indices[int(np.argmax(mid[peak_indices]))])
            best_val = float(mid[best_rel])
            if best_val >= 0.55:
                lag_int = search_lo + best_rel
                # Parabolic interpolation around peak for sub-sample frequency accuracy
                y0 = float(acf[lag_int - 1])
                y1 = float(acf[lag_int])
                y2 = float(acf[lag_int + 1])
                denom = y0 - 2.0 * y1 + y2
                delta = 0.5 * (y0 - y2) / denom if abs(denom) > 1e-12 else 0.0
                lag = lag_int + max(-0.5, min(0.5, delta))
                if lag > 0.0:
                    f0 = float(sr) / lag
                    if 60.0 <= f0 <= 1050.0:
                        f0_values.append(f0)

    if f0_values:
        min_f0 = round(float(min(f0_values)), 2)
        max_f0 = round(float(max(f0_values)), 2)
        median_f0 = round(float(np.median(f0_values)), 2)
        midi_range = f"{_hz_to_note_name(min_f0)}-{_hz_to_note_name(max_f0)}"
    else:
        min_f0 = None
        max_f0 = None
        median_f0 = None
        midi_range = None

    warnings: List[str] = []
    if duration_sec < 5.0:
        warnings.append("Reference take is under 5s; 15-60s of clean dry singing gives stronger timbre coverage.")
    if clipping_count > 0:
        warnings.append(f"Detected {clipping_count} clipped samples (>= -0.09 dBFS). Re-record with more headroom.")
    if snr_estimate_db < 18.0:
        warnings.append(f"Estimated SNR is low ({snr_estimate_db:.1f} dB). Apply spectral denoise before profiling.")
    if peak_dbfs < -24.0:
        warnings.append("Input level is very quiet (< -24 dBFS). Increase preamp gain or normalize cleanly.")

    return {
        "file_path": str(path),
        "sample_rate": int(sr),
        "duration_sec": duration_sec,
        "peak_dbfs": peak_dbfs,
        "rms_dbfs": rms_dbfs,
        "clipping_count": clipping_count,
        "snr_estimate_db": snr_estimate_db,
        "min_f0_hz": min_f0,
        "max_f0_hz": max_f0,
        "median_f0_hz": median_f0,
        "midi_range": midi_range,
        "voiced_frames": len(f0_values),
        "warnings": warnings,
    }


SYNTHETIC_VOCALISTS: List[Dict[str, Any]] = [
    {
        "id": "aurora_pop",
        "name": "Aurora Vela",
        "character": "Bright Modern Pop",
        "register": "Soprano (G3-E6)",
        "techniques": ["clean", "belt", "breathy_head"],
        "description": "Balanced glossy pop lead voice suited for choruses and harmonies.",
    },
    {
        "id": "iris_ethereal",
        "name": "Iris Nocturne",
        "character": "Airy Indie & Dream-Pop",
        "register": "Mezzo-Soprano (F3-D5)",
        "techniques": ["whisper", "falsetto", "intimate"],
        "description": "Delicate close-mic timbre built for ambient and shoegaze layers.",
    },
    {
        "id": "serena_soul",
        "name": "Serena Hale",
        "character": "Warm Neo-Soul & R&B",
        "register": "Alto (E3-C5)",
        "techniques": ["clean", "melisma", "chest_belt"],
        "description": "Rich low-mid resonance with agile vocal runs and stacked backing blends.",
    },
    {
        "id": "julian_tenore",
        "name": "Julian Vale",
        "character": "Lyric Pop-Rock",
        "register": "Tenor (C3-B4)",
        "techniques": ["clean", "mixed_voice", "light_grit"],
        "description": "Cutting upper-chest mix that sits cleanly over guitars and synths.",
    },
    {
        "id": "marcus_velvet",
        "name": "Marcus Thorne",
        "character": "Velvet Ballad & Jazz",
        "register": "Baritone (G2-F4)",
        "techniques": ["croon", "warm_chest", "spoken"],
        "description": "Deep relaxed baritone ideal for intimate verses and low octaves.",
    },
    {
        "id": "morgana_gothic",
        "name": "Morgana Ash",
        "character": "Gothic & Symphonic",
        "register": "Dramatic Contralto (D3-A5)",
        "techniques": ["operatic", "dark_clean", "vibrato"],
        "description": "Haunting classical-crossover color for darkwave and symphonic metal.",
    },
    {
        "id": "kael_arena",
        "name": "Kael Vance",
        "character": "Aggressive Arena Rock",
        "register": "High Baritone (A2-A4)",
        "techniques": ["raspy_belt", "drive", "clean"],
        "description": "Controlled vocal fold grit that sustains pitch under high-gain distortion.",
    },
    {
        "id": "nyx_industrial",
        "name": "Nyx Ferrum",
        "character": "Industrial & Darkwave",
        "register": "Mezzo (E3-C5)",
        "techniques": ["distorted_whisper", "cold_clean", "shout"],
        "description": "Edgy mechanical delivery suited for electronic rock and synth-metal.",
    },
    {
        "id": "ragnar_harsh",
        "name": "Ragnar Voss",
        "character": "Death & Low Guttural",
        "register": "Bass-Baritone (E2-G3)",
        "techniques": ["false_cord_growl", "guttural", "gang_chant"],
        "description": "Heavy low-end false-cord growl character for metal breakdowns.",
    },
    {
        "id": "raven_fry",
        "name": "Raven Kestrel",
        "character": "Metalcore Fry & Clean Switch",
        "register": "Tenor (B2-C5)",
        "techniques": ["fry_scream", "mid_scream", "soaring_clean"],
        "description": "High-definition fry scream paired with bright melodic chorus phrasing.",
    },
    {
        "id": "lilith_shriek",
        "name": "Lilith Crow",
        "character": "Black-Metal Rasp",
        "register": "High Alto (G3-D5)",
        "techniques": ["high_rasp", "shriek", "chant"],
        "description": "Sharp upper-harmonic extreme vocal texture for atmospheric metal.",
    },
    {
        "id": "atlas_choir",
        "name": "Atlas Ensemble",
        "character": "Cinematic Choir Lead",
        "register": "Baritone-Tenor (A2-G4)",
        "techniques": ["choral", "legato", "anthem"],
        "description": "Wide reverberant choral character designed for layered backing harmonies.",
    },
]


@dataclass
class VoiceProfile:
    id: str
    name: str
    style_variant: str
    consent_confirmed: bool
    owner_declaration: str
    created_at: float
    updated_at: float
    reference_wav_path: Optional[str] = None
    acoustic_summary: Optional[Dict[str, Any]] = None
    tags: List[str] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


class VoiceProfileManager:
    """Persistent, consent-enforced manager for personalized vocal profiles."""

    def __init__(self, profiles_dir: Path | None = None) -> None:
        self.profiles_dir = profiles_dir or get_default_voice_profiles_dir()
        self.profiles_dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()

    def _profile_path(self, profile_id: str) -> Path:
        safe_id = validate_safe_id(profile_id, _PROFILE_ID_RE, "voice profile id")
        return ensure_inside_dir(self.profiles_dir, self.profiles_dir / f"{safe_id}.json")

    def list_profiles(self) -> List[Dict[str, Any]]:
        profiles: List[Dict[str, Any]] = []
        with self._lock:
            for path in sorted(self.profiles_dir.glob("vp_*.json")):
                try:
                    parsed = json.loads(path.read_text(encoding="utf-8"))
                    if isinstance(parsed, dict):
                        profiles.append(parsed)
                except (OSError, json.JSONDecodeError, UnicodeDecodeError):
                    continue
        profiles.sort(key=_safe_float_created, reverse=True)
        return profiles

    def get_profile(self, profile_id: str) -> Optional[Dict[str, Any]]:
        try:
            path = self._profile_path(profile_id)
        except ValueError:
            return None
        with self._lock:
            if not path.is_file():
                return None
            try:
                parsed = json.loads(path.read_text(encoding="utf-8"))
                return parsed if isinstance(parsed, dict) else None
            except (OSError, json.JSONDecodeError, UnicodeDecodeError):
                return None

    def create_profile(
        self,
        name: str,
        style_variant: str = "natural",
        consent_confirmed: bool = False,
        owner_declaration: str = "",
        reference_wav_path: Optional[str] = None,
        tags: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        if not consent_confirmed:
            raise PermissionError(
                "Explicit voice-owner consent confirmation is required to create a personal voice profile."
            )
        clean_name = (name or "").strip()
        if not clean_name:
            raise ValueError("Voice profile name must not be empty.")

        clean_ref = (reference_wav_path or "").strip() or None
        now = time.time()
        pid = f"vp_{uuid.uuid4().hex[:16]}"
        summary = analyze_vocal_reference(clean_ref) if clean_ref else None

        profile = VoiceProfile(
            id=pid,
            name=clean_name,
            style_variant=(style_variant or "").strip() or "natural",
            consent_confirmed=True,
            owner_declaration=(owner_declaration or "").strip()
            or "Vocal owner consent recorded locally.",
            created_at=now,
            updated_at=now,
            reference_wav_path=clean_ref,
            acoustic_summary=summary,
            tags=[str(t).strip() for t in (tags or []) if str(t).strip()],
        )
        data = profile.to_dict()
        with self._lock:
            atomic_write_json(self._profile_path(pid), data)
        return data

    def attach_reference_analysis(self, profile_id: str, wav_path: str) -> Dict[str, Any]:
        path = self._profile_path(profile_id)
        if not self.get_profile(profile_id):
            raise KeyError(f"Voice profile '{profile_id}' not found.")
        summary = analyze_vocal_reference(wav_path)
        with self._lock:
            if not path.is_file():
                raise KeyError(f"Voice profile '{profile_id}' not found.")
            existing = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(existing, dict):
                raise KeyError(f"Voice profile '{profile_id}' is corrupted.")
            existing["reference_wav_path"] = str(wav_path).strip()
            existing["acoustic_summary"] = summary
            existing["updated_at"] = time.time()
            atomic_write_json(path, existing)
            return existing

    def delete_profile(self, profile_id: str) -> bool:
        try:
            path = self._profile_path(profile_id)
        except ValueError:
            return False
        with self._lock:
            if not path.is_file():
                return False
            path.unlink(missing_ok=True)
            return True


def submit_voice_conversion(
    mgr: ModelManager,
    jobs: JobQueue,
    profile_mgr: VoiceProfileManager,
    source_wav_path: str,
    target_id: str,
    model_id: str = "seed-vc-singing",
    pitch_shift_semitones: int = 0,
    acknowledge_non_commercial: bool = False,
) -> Dict[str, Any]:
    """Validate consent, target profile/synthetic vocalist, source audio, and installed conversion weights."""
    if not isinstance(pitch_shift_semitones, int) or isinstance(pitch_shift_semitones, bool):
        raise ValueError("pitch_shift_semitones must be an integer between -24 and 24.")
    if pitch_shift_semitones < -24 or pitch_shift_semitones > 24:
        raise ValueError("pitch_shift_semitones must be between -24 and 24.")

    if not isinstance(source_wav_path, str) or not source_wav_path.strip() or "\x00" in source_wav_path:
        raise ValueError("Invalid source WAV file path.")

    profile: Optional[Dict[str, Any]] = None
    is_synthetic = any(v["id"] == target_id for v in SYNTHETIC_VOCALISTS)
    if not is_synthetic:
        profile = profile_mgr.get_profile(target_id)
        if not profile:
            raise KeyError(f"Target voice profile '{target_id}' was not found.")
        if not profile.get("consent_confirmed"):
            raise PermissionError("Target personal voice profile lacks verified owner consent.")

    src = Path(source_wav_path)
    if not src.is_file():
        raise FileNotFoundError(f"Source WAV file not found: {source_wav_path}")

    entry = mgr.get_entry(model_id)
    if entry is None:
        return {
            "accepted": False,
            "status": "unknown_model",
            "model_id": model_id,
            "message": f"Unknown voice conversion model '{model_id}'.",
        }
    if not (_VC_CAPABILITIES & set(entry.capabilities)):
        return {
            "accepted": False,
            "status": "unsupported_capability",
            "model_id": model_id,
            "message": f"Model '{entry.name}' does not support singing voice conversion.",
        }

    if not mgr.is_installed(model_id):
        return {
            "accepted": False,
            "status": "model_not_installed",
            "model_id": model_id,
            "target_id": target_id,
            "message": (
                f"Voice conversion model '{model_id}' is not installed locally. "
                "Download it from AI Model Manager to run offline singing voice conversion."
            ),
        }

    if not entry.commercial_use_allowed and not acknowledge_non_commercial:
        return {
            "accepted": False,
            "status": "license_acknowledgment_required",
            "model_id": entry.id,
            "license": entry.weight_license,
            "message": entry.license_note,
        }

    if profile is not None:
        ref_path = (profile.get("reference_wav_path") or "").strip()
        if not ref_path or not Path(ref_path).is_file():
            raise ValueError(
                "Target personal voice profile needs an analyzed reference WAV file before conversion."
            )

    async def _run_conversion(rec: Any) -> Dict[str, Any]:
        rec.stage = f"Loading '{model_id}' ({target_id}, shift {pitch_shift_semitones:+d} st)"
        rec.progress = 0.15
        raise RuntimeError(
            "Seed-VC checkpoint files detected, but upstream neural Seed-VC runtime inference "
            "requires the Seed-VC Python package installed in this worker environment. "
            "Use 'Acoustic Character Transform' (/voice-profiles/transform) for immediate local formant & timbre shaping."
        )

    rec = jobs.submit(f"voice_convert:{model_id}", _run_conversion)
    return {"accepted": True, "status": rec.status.value, "job_id": rec.id}


# Acoustic timbre/formant presets for all 12 built-in synthetic vocalists (honestly labeled as DSP character shaping).
_VOCALIST_DSP_PROFILES: Dict[str, Dict[str, float]] = {
    "aurora_pop": {"formant_st": 1.6, "pitch_bias_st": 0.0, "drive": 1.15, "low_db": -2.0, "pres_db": 3.5, "air_db": 4.0, "width": 0.18},
    "iris_ethereal": {"formant_st": 1.2, "pitch_bias_st": 0.0, "drive": 1.0, "low_db": -3.0, "pres_db": 1.8, "air_db": 5.0, "width": 0.35},
    "serena_soul": {"formant_st": -0.6, "pitch_bias_st": 0.0, "drive": 1.35, "low_db": 2.2, "pres_db": 2.4, "air_db": 2.0, "width": 0.14},
    "julian_tenore": {"formant_st": -1.4, "pitch_bias_st": 0.0, "drive": 1.4, "low_db": 0.5, "pres_db": 3.6, "air_db": 2.2, "width": 0.12},
    "marcus_velvet": {"formant_st": -3.0, "pitch_bias_st": 0.0, "drive": 1.3, "low_db": 3.5, "pres_db": 1.5, "air_db": -0.5, "width": 0.15},
    "morgana_gothic": {"formant_st": -1.2, "pitch_bias_st": 0.0, "drive": 1.25, "low_db": 2.8, "pres_db": 2.5, "air_db": 1.5, "width": 0.40},
    "kael_arena": {"formant_st": -2.0, "pitch_bias_st": 0.0, "drive": 2.2, "low_db": 0.0, "pres_db": 4.2, "air_db": 2.5, "width": 0.22},
    "nyx_industrial": {"formant_st": 0.5, "pitch_bias_st": 0.0, "drive": 2.8, "low_db": -1.5, "pres_db": 4.8, "air_db": 3.0, "width": 0.30},
    "ragnar_harsh": {"formant_st": -5.0, "pitch_bias_st": 0.0, "drive": 3.6, "low_db": 4.5, "pres_db": 3.0, "air_db": 0.5, "width": 0.25},
    "raven_fry": {"formant_st": -0.8, "pitch_bias_st": 0.0, "drive": 3.1, "low_db": -2.5, "pres_db": 5.0, "air_db": 3.8, "width": 0.24},
    "lilith_shriek": {"formant_st": 2.4, "pitch_bias_st": 0.0, "drive": 3.4, "low_db": -4.0, "pres_db": 5.2, "air_db": 4.2, "width": 0.32},
    "atlas_choir": {"formant_st": -1.6, "pitch_bias_st": 0.0, "drive": 1.15, "low_db": 2.0, "pres_db": 2.2, "air_db": 3.0, "width": 0.55},
}


def transform_voice_character(
    profile_mgr: VoiceProfileManager,
    source_wav_path: str,
    target_id: str,
    output_path: str,
    pitch_shift_semitones: int = 0,
    formant_shift_override: Optional[float] = None,
) -> Dict[str, Any]:
    """Immediate local DSP formant/spectral-envelope & character transformation (distinct from neural Seed-VC)."""
    import os
    import tempfile
    from scipy import signal

    if not isinstance(source_wav_path, str) or not source_wav_path.strip() or "\x00" in source_wav_path:
        raise ValueError("Invalid source WAV path.")
    if not isinstance(output_path, str) or not output_path.strip() or "\x00" in output_path:
        raise ValueError("Invalid output WAV path.")
    if pitch_shift_semitones < -24 or pitch_shift_semitones > 24:
        raise ValueError("pitch_shift_semitones must be between -24 and 24.")

    src = Path(source_wav_path)
    if not src.is_file():
        raise FileNotFoundError(f"Source WAV file not found: {source_wav_path}")

    synth_match = next((v for v in SYNTHETIC_VOCALISTS if v["id"] == target_id), None)
    profile = None if synth_match else profile_mgr.get_profile(target_id)
    if synth_match is None and profile is None:
        raise KeyError(f"Target voice profile '{target_id}' was not found.")
    if profile is not None and not profile.get("consent_confirmed"):
        raise PermissionError("Target personal voice profile lacks verified owner consent.")

    data, sr = sf.read(str(src), dtype="float32", always_2d=True)
    if data.size == 0 or sr <= 0:
        raise ValueError("Source audio contains no samples.")
    mono = np.mean(data.astype(np.float64), axis=1)

    cfg = dict(_VOCALIST_DSP_PROFILES.get(target_id, {"formant_st": 0.0, "pitch_bias_st": 0.0, "drive": 1.2, "low_db": 0.0, "pres_db": 2.0, "air_db": 1.5, "width": 0.15}))
    if profile is not None:
        # Derive subtle formant/register shift from personal profile's analyzed median F0 & style variant
        style = str(profile.get("style_variant") or "natural").lower()
        if style == "intimate":
            cfg.update({"low_db": 1.8, "air_db": 3.5, "drive": 1.1, "width": 0.12})
        elif style == "gothic":
            cfg.update({"formant_st": -1.2, "low_db": 2.5, "air_db": 1.5, "width": 0.38})
        elif style == "rock":
            cfg.update({"drive": 2.1, "pres_db": 3.8, "air_db": 2.0, "width": 0.18})
        elif style == "metal_harsh":
            cfg.update({"formant_st": -1.8, "drive": 3.2, "pres_db": 4.6, "low_db": -1.0, "width": 0.24})
        ref_sum = profile.get("acoustic_summary") or {}
        target_f0 = ref_sum.get("median_f0_hz")
        if isinstance(target_f0, (int, float)) and target_f0 > 60.0:
            src_sum = analyze_vocal_reference(src)
            src_f0 = src_sum.get("median_f0_hz")
            if isinstance(src_f0, (int, float)) and src_f0 > 60.0:
                delta_st = 12.0 * math.log2(float(target_f0) / float(src_f0))
                cfg["formant_st"] = max(-4.5, min(4.5, delta_st * 0.35))

    formant_st = float(formant_shift_override) if formant_shift_override is not None else float(cfg["formant_st"])
    formant_st = max(-8.0, min(8.0, formant_st))
    f_ratio = 2.0 ** (formant_st / 12.0)
    p_ratio = 2.0 ** (float(pitch_shift_semitones) / 12.0)

    # Cepstral spectral-envelope formant shift (+ optional clean pitch-ratio phase vocoder shift)
    nfft = 2048
    hop = 512
    _, _, Z = signal.stft(mono, fs=sr, window="hann", nperseg=nfft, noverlap=nfft - hop, nfft=nfft)
    mag = np.abs(Z)
    phase = np.angle(Z)
    n_bins, n_frames = mag.shape

    max_mag = float(np.max(mag)) if mag.size else 1.0
    eps = max(1e-6, max_mag * 1e-4)
    log_mag = np.log(np.maximum(mag, eps))
    # Cepstral liftering cutoff (~0.75 ms) isolates smooth vocal tract formant envelope
    cep = np.fft.irfft(log_mag, n=nfft, axis=0)
    cutoff = max(6, min(nfft // 4, int(round(0.00075 * sr))))
    lifter = np.zeros(nfft, dtype=np.float64)
    lifter[:cutoff] = 1.0
    lifter[nfft - cutoff + 1 :] = 1.0
    env = np.exp(np.clip(np.fft.rfft(cep * lifter[:, None], axis=0).real, -14.0, 14.0))
    fine = mag / np.maximum(env, eps)

    bins_idx = np.arange(n_bins, dtype=np.float64)
    if abs(p_ratio - 1.0) > 1e-3:
        src_p = bins_idx / p_ratio
        fine_shifted = np.zeros_like(fine)
        phase_out = np.zeros_like(phase)
        dphi_exp = 2.0 * np.pi * bins_idx * hop / nfft
        prev_ph = np.zeros(n_bins, dtype=np.float64)
        synth_ph = np.zeros(n_bins, dtype=np.float64)
        for fi in range(n_frames):
            ph = phase[:, fi]
            dp = np.angle(np.exp(1j * (ph - prev_ph - dphi_exp)))
            omega = (2.0 * np.pi * bins_idx / nfft) + dp / hop
            prev_ph = ph
            fine_shifted[:, fi] = np.interp(src_p, bins_idx, fine[:, fi], left=0.0, right=0.0)
            omega_s = np.interp(src_p, bins_idx, omega, left=0.0, right=0.0) * p_ratio
            synth_ph = ph if fi == 0 else np.angle(np.exp(1j * (synth_ph + omega_s * hop)))
            phase_out[:, fi] = synth_ph
        fine = fine_shifted
        phase = phase_out

    env_src = bins_idx / f_ratio
    env_shifted = np.vstack([
        np.interp(env_src, bins_idx, env[:, fi], left=env[0, fi], right=0.0)
        for fi in range(n_frames)
    ]).T
    Z_out = (fine * env_shifted) * np.exp(1j * phase)
    _, y = signal.istft(Z_out, fs=sr, window="hann", nperseg=nfft, noverlap=nfft - hop, nfft=nfft)
    y = np.real(y[: mono.shape[0]])

    # Apply subtle character EQ + harmonic drive + optional stereo micro-doubler width
    from .backends.vocal_enhancer import _biquad_highshelf_sos, _biquad_peaking_sos

    if abs(cfg["low_db"]) > 0.1:
        y = signal.sosfilt(_biquad_peaking_sos(180.0, cfg["low_db"], 0.85, sr), y)
    if abs(cfg["pres_db"]) > 0.1:
        y = signal.sosfilt(_biquad_peaking_sos(3200.0, cfg["pres_db"], 1.1, sr), y)
    if abs(cfg["air_db"]) > 0.1:
        y = signal.sosfilt(_biquad_highshelf_sos(8500.0, cfg["air_db"], sr), y)

    # Normalize gently before drive so saturation responds consistently
    rms = float(np.sqrt(np.mean(y * y)))
    if rms > 1e-6:
        y = y * (0.14 / rms)
    drive = float(cfg["drive"])
    if drive > 1.05:
        sat = np.tanh(y * drive) / math.tanh(drive)
        wet = min(0.55, (drive - 1.0) * 0.22)
        y = (1.0 - wet) * y + wet * sat

    # Subtle Haas/chorus stereo width for choral/gothic/arena characters
    width = float(cfg["width"])
    delay_samp = max(1, int(sr * 0.011))
    y_l = y.copy()
    y_r = y.copy()
    if width > 0.05 and y.shape[0] > delay_samp + 4:
        delayed = np.concatenate([np.zeros(delay_samp), y[:-delay_samp]])
        y_l = y + delayed * (width * 0.22)
        y_r = y - delayed * (width * 0.22)
    stereo = np.stack([y_l, y_r], axis=1)
    pk = float(np.max(np.abs(stereo)))
    ceil = 10.0 ** (-1.5 / 20.0)
    if pk > ceil:
        stereo *= ceil / pk

    out = Path(output_path)
    out_abs = out.resolve()
    out_abs.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".vb_vxf_", suffix=".wav", dir=str(out_abs.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        sf.write(str(tmp_path), np.clip(stereo, -0.99, 0.99).astype(np.float32), sr, format="WAV", subtype="PCM_24")
        os.replace(str(tmp_path), str(out_abs))
    except BaseException:
        tmp_path.unlink(missing_ok=True)
        raise

    return {
        "accepted": True,
        "status": "completed",
        "mode": "dsp_character",
        "target_id": target_id,
        "target_name": synth_match["name"] if synth_match else profile["name"],  # type: ignore[index]
        "output_path": str(out),
        "sample_rate": int(sr),
        "frame_count": int(stereo.shape[0]),
        "pitch_shift_semitones": int(pitch_shift_semitones),
        "formant_shift_semitones": round(formant_st, 2),
        "note": (
            "Applied local acoustic formant/timbre character shaping (non-destructive). "
            "Note: DSP character transformation reshapes tone/register rather than full neural Seed-VC identity cloning."
        ),
    }
