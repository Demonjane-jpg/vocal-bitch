"""Consent-gated personal voice profile store, real WAV acoustic profiling, and synthetic vocalists."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
import json
import math
import os
from pathlib import Path
import time
from typing import Any, Dict, List, Optional
import uuid

import numpy as np
import soundfile as sf

from .job_queue import JobQueue
from .model_manager import ModelManager


def get_default_voice_profiles_dir() -> Path:
    override = os.environ.get("VB_VOICE_PROFILES_DIR")
    if override:
        return Path(override)
    local_app = os.environ.get("LOCALAPPDATA")
    if local_app:
        return Path(local_app) / "VocalBitch" / "voice_profiles"
    return Path.home() / ".vocalbitch" / "voice_profiles"


_NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


def _hz_to_note_name(hz: float) -> str:
    if hz <= 0:
        return "N/A"
    midi = int(round(69.0 + 12.0 * math.log2(hz / 440.0)))
    octave = (midi // 12) - 1
    return f"{_NOTE_NAMES[midi % 12]}{octave}"


def analyze_vocal_reference(wav_path: str | Path) -> Dict[str, Any]:
    """Inspect a real WAV file with numpy + soundfile for pitch range, dynamics, clipping, and noise."""
    path = Path(wav_path)
    if not path.is_file():
        raise FileNotFoundError(f"Reference audio file not found: {path}")

    data, sr = sf.read(str(path), dtype="float32", always_2d=True)
    if data.size == 0 or sr <= 0:
        raise ValueError("Reference WAV file contains no audio samples.")

    mono = np.mean(data, axis=1).astype(np.float32)
    n_samples = int(mono.shape[0])
    duration_sec = round(float(n_samples / sr), 3)

    peak_amp = float(np.max(np.abs(mono)))
    rms_amp = float(np.sqrt(np.mean(mono * mono)))
    peak_dbfs = round(20.0 * math.log10(max(peak_amp, 1e-9)), 2)
    rms_dbfs = round(20.0 * math.log10(max(rms_amp, 1e-9)), 2)
    clipping_count = int(np.sum(np.abs(mono) >= 0.99))

    # Frame-level energy percentiles for honest SNR estimate (25 ms frames)
    frame_len = max(int(sr * 0.025), 64)
    hop_len = max(frame_len // 2, 32)
    frame_dbs: List[float] = []
    for start in range(0, max(1, n_samples - frame_len + 1), hop_len):
        seg = mono[start : start + frame_len]
        r = float(np.sqrt(np.mean(seg * seg)))
        frame_dbs.append(20.0 * math.log10(max(r, 1e-9)))

    if frame_dbs:
        noise_floor_db = float(np.percentile(frame_dbs, 10))
        active_db = float(np.percentile(frame_dbs, 90))
        snr_estimate_db = round(max(0.0, active_db - noise_floor_db), 2)
    else:
        snr_estimate_db = 0.0

    # Autocorrelation F0 estimation across 40 ms windows (65 Hz .. 1000 Hz)
    win_len = max(int(sr * 0.040), 256)
    win_hop = max(int(sr * 0.020), 128)
    min_lag = max(2, int(sr / 1000.0))
    max_lag = min(win_len // 2, int(sr / 65.0))
    f0_values: List[float] = []

    if max_lag > min_lag and n_samples >= win_len:
        window = np.hanning(win_len).astype(np.float32)
        for start in range(0, n_samples - win_len + 1, win_hop):
            seg = mono[start : start + win_len]
            seg_rms = float(np.sqrt(np.mean(seg * seg)))
            if seg_rms < 0.005:  # Skip silence (~ -46 dBFS)
                continue
            w = (seg - float(np.mean(seg))) * window
            energy = float(np.dot(w, w))
            if energy <= 1e-9:
                continue
            acf = np.correlate(w, w, mode="full")[win_len - 1 :] / energy
            search = acf[min_lag : max_lag + 1]
            if search.size == 0:
                continue
            best_idx = int(np.argmax(search))
            best_val = float(search[best_idx])
            if best_val >= 0.55:
                lag = min_lag + best_idx
                f0_values.append(float(sr / lag))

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

    def _profile_path(self, profile_id: str) -> Path:
        safe_id = "".join(ch for ch in profile_id if ch.isalnum() or ch in ("_", "-"))
        return self.profiles_dir / f"{safe_id}.json"

    def list_profiles(self) -> List[Dict[str, Any]]:
        profiles: List[Dict[str, Any]] = []
        for path in sorted(self.profiles_dir.glob("*.json")):
            try:
                profiles.append(json.loads(path.read_text(encoding="utf-8")))
            except (OSError, json.JSONDecodeError):
                continue
        profiles.sort(key=lambda item: float(item.get("created_at", 0.0)), reverse=True)
        return profiles

    def get_profile(self, profile_id: str) -> Optional[Dict[str, Any]]:
        path = self._profile_path(profile_id)
        if not path.is_file():
            return None
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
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
        clean_name = name.strip()
        if not clean_name:
            raise ValueError("Voice profile name must not be empty.")

        now = time.time()
        pid = f"vp_{uuid.uuid4().hex[:10]}"
        summary = None
        if reference_wav_path:
            summary = analyze_vocal_reference(reference_wav_path)

        profile = VoiceProfile(
            id=pid,
            name=clean_name,
            style_variant=style_variant.strip() or "natural",
            consent_confirmed=True,
            owner_declaration=owner_declaration.strip()
            or "Vocal owner consent recorded locally.",
            created_at=now,
            updated_at=now,
            reference_wav_path=str(reference_wav_path) if reference_wav_path else None,
            acoustic_summary=summary,
            tags=list(tags or []),
        )
        data = profile.to_dict()
        self._profile_path(pid).write_text(json.dumps(data, indent=2), encoding="utf-8")
        return data

    def attach_reference_analysis(self, profile_id: str, wav_path: str) -> Dict[str, Any]:
        existing = self.get_profile(profile_id)
        if not existing:
            raise KeyError(f"Voice profile '{profile_id}' not found.")
        summary = analyze_vocal_reference(wav_path)
        existing["reference_wav_path"] = str(wav_path)
        existing["acoustic_summary"] = summary
        existing["updated_at"] = time.time()
        self._profile_path(profile_id).write_text(json.dumps(existing, indent=2), encoding="utf-8")
        return existing

    def delete_profile(self, profile_id: str) -> bool:
        path = self._profile_path(profile_id)
        if not path.is_file():
            return False
        path.unlink()
        return True


def submit_voice_conversion(
    mgr: ModelManager,
    jobs: JobQueue,
    profile_mgr: VoiceProfileManager,
    source_wav_path: str,
    target_id: str,
    model_id: str = "seed-vc-singing",
    pitch_shift_semitones: int = 0,
) -> Dict[str, Any]:
    """Validate consent, target profile/synthetic vocalist, source audio, and installed conversion weights."""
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

    def _run_conversion(ctx: Any) -> Dict[str, Any]:
        ctx.update(0.15, f"Loaded local '{model_id}' runtime configuration")
        raise RuntimeError(
            "Seed-VC checkpoint files detected, but neural inference pipeline execution is "
            "scheduled for Stage 4/6 local runtime integration."
        )

    rec = jobs.submit(
        "voice_conversion",
        {"model_id": model_id, "target_id": target_id, "pitch_shift_semitones": pitch_shift_semitones},
        _run_conversion,
    )
    return {"accepted": True, "status": rec.status.value, "job_id": rec.id}
