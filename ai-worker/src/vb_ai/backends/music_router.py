"""Capability-based local music generation router (honestly gates uninstalled checkpoints)."""

from __future__ import annotations

from dataclasses import dataclass
import math
from pathlib import Path
from typing import Optional

import soundfile as sf

from ..job_queue import JobQueue
from ..model_manager import ModelManager
from .lyric_tools import parse_performance_tags

_TASK_REQUIRED_CAPABILITY = {
    "extend": "repaint",
    "inpaint": "repaint",
    "cover_remix": "cover",
}


@dataclass
class SongGenerationRequest:
    model_id: str
    prompt: str
    lyrics: str = ""
    negative_prompt: str = ""
    duration_sec: int = 120
    tempo_bpm: float = 120.0
    musical_key: str = "C Minor"
    seed: Optional[int] = None
    acknowledge_non_commercial: bool = False


def submit_song_generation(
    mgr: ModelManager,
    jobs: JobQueue,
    req: SongGenerationRequest,
) -> dict:
    clean_prompt = (req.prompt or "").strip()
    if not clean_prompt:
        raise ValueError("Generation prompt must not be empty.")
    if not isinstance(req.duration_sec, int) or isinstance(req.duration_sec, bool) or req.duration_sec < 5 or req.duration_sec > 600:
        raise ValueError("duration_sec must be an integer between 5 and 600.")
    tempo = float(req.tempo_bpm)
    if not math.isfinite(tempo) or tempo < 20.0 or tempo > 300.0:
        raise ValueError("tempo_bpm must be finite and between 20 and 300.")

    entry = mgr.get_entry(req.model_id)
    if entry is None:
        return {
            "accepted": False,
            "status": "unknown_model",
            "message": f"Unknown model id '{req.model_id}'.",
        }

    if "text_to_song" not in entry.capabilities:
        return {
            "accepted": False,
            "status": "unsupported_capability",
            "model_id": entry.id,
            "message": f"Model '{entry.name}' does not support text-to-song generation.",
        }

    if not entry.commercial_use_allowed and not req.acknowledge_non_commercial:
        return {
            "accepted": False,
            "status": "license_acknowledgment_required",
            "model_id": entry.id,
            "license": entry.weight_license,
            "message": entry.license_note,
        }

    if not mgr.is_installed(entry.id):
        return {
            "accepted": False,
            "status": "model_not_installed",
            "model_id": entry.id,
            "repo_id": entry.repo_id,
            "required_vram_gb": entry.min_vram_gb,
            "estimated_disk_gb": entry.estimated_disk_gb,
            "license": entry.weight_license,
            "message": (
                f"Model '{entry.name}' is not installed locally at {mgr.models_dir / entry.local_subdir}. "
                "Download the checkpoint in Model Manager first; Vocal Bitch never fabricates mock AI audio."
            ),
        }

    tags, singable_lyrics = parse_performance_tags(req.lyrics)
    model_path: Path = mgr.models_dir / entry.local_subdir

    async def _run(rec) -> dict:
        rec.stage = f"Loading {entry.id} runtime"
        rec.progress = 0.1
        # Honest runtime check: never report COMPLETED without producing a real audio file.
        if entry.family == "ACE-Step 1.5":
            try:
                import acestep  # type: ignore  # noqa: F401
            except ImportError as exc:
                raise RuntimeError(
                    f"Checkpoint exists at {model_path}, but upstream 'acestep' Python package is not installed in this worker environment."
                ) from exc
            raise RuntimeError(
                f"ACE-Step checkpoint exists at {model_path}, but end-to-end neural WAV inference execution "
                "adapter is not yet implemented in this worker build."
            )
        if entry.family == "HeartMuLa":
            try:
                import heartlib  # type: ignore  # noqa: F401
            except ImportError as exc:
                raise RuntimeError(
                    f"Checkpoint exists at {model_path}, but upstream 'heartlib' Python package is not installed in this worker environment."
                ) from exc
            raise RuntimeError(
                f"HeartMuLa checkpoint exists at {model_path}, but end-to-end neural WAV inference execution "
                "adapter is not yet implemented in this worker build."
            )
        raise RuntimeError(
            f"Inference adapter for family '{entry.family}' is not installed in this environment."
        )

    rec = jobs.submit(f"generate:{entry.id}", _run)
    return {
        "accepted": True,
        "status": "queued",
        "job_id": rec.id,
        "performance_tags": tags,
        "singable_lyrics": singable_lyrics,
        "params": {
            "prompt": clean_prompt,
            "negative_prompt": (req.negative_prompt or "").strip(),
            "duration_sec": req.duration_sec,
            "tempo_bpm": tempo,
            "musical_key": (req.musical_key or "C Minor").strip(),
            "seed": req.seed,
        },
    }


def _validate_source_wav(source_wav_path: str) -> tuple[Path, float]:
    if not isinstance(source_wav_path, str) or not source_wav_path.strip() or "\x00" in source_wav_path:
        raise ValueError("Invalid source WAV path.")
    src = Path(source_wav_path)
    if not src.is_file():
        raise FileNotFoundError(f"Source WAV file not found: {source_wav_path}")
    try:
        info = sf.info(str(src))
    except sf.SoundFileError as exc:
        raise ValueError(f"Invalid or unsupported source audio file: {exc}") from exc
    if info.frames <= 0 or info.samplerate <= 0:
        raise ValueError("Source audio file contains no frames.")
    return src, float(info.duration)


def _submit_audio_conditioned_task(
    mgr: ModelManager,
    jobs: JobQueue,
    model_id: str,
    task_kind: str,
    source_wav_path: str,
    prompt: str,
    lyrics: str = "",
    acknowledge_non_commercial: bool = False,
    extra: Optional[dict] = None,
) -> dict:
    _validate_source_wav(source_wav_path)

    entry = mgr.get_entry(model_id)
    if entry is None:
        return {"accepted": False, "status": "unknown_model", "message": f"Unknown model id '{model_id}'."}

    req_cap = _TASK_REQUIRED_CAPABILITY.get(task_kind)
    if req_cap and req_cap not in entry.capabilities:
        return {
            "accepted": False,
            "status": "unsupported_capability",
            "model_id": entry.id,
            "task": task_kind,
            "message": f"Model '{entry.name}' does not support '{task_kind}' (requires '{req_cap}').",
        }

    if not entry.commercial_use_allowed and not acknowledge_non_commercial:
        return {
            "accepted": False,
            "status": "license_acknowledgment_required",
            "model_id": entry.id,
            "license": entry.weight_license,
            "message": entry.license_note,
        }

    if not mgr.is_installed(entry.id):
        return {
            "accepted": False,
            "status": "model_not_installed",
            "model_id": entry.id,
            "task": task_kind,
            "repo_id": entry.repo_id,
            "message": (
                f"Model '{entry.name}' is not installed locally. Download it from Model Manager "
                f"before running {task_kind}."
            ),
        }

    tags, singable = parse_performance_tags(lyrics)
    model_path = mgr.models_dir / entry.local_subdir
    task_params = dict(extra or {})
    task_params["prompt"] = (prompt or "").strip()

    async def _run(rec) -> dict:
        rec.stage = f"Preparing {task_kind} with {entry.id}"
        rec.progress = 0.1
        raise RuntimeError(
            f"Checkpoint found at {model_path}, but upstream '{entry.family}' inference runtime "
            f"package is not installed in this Python environment for '{task_kind}'."
        )

    rec = jobs.submit(f"{task_kind}:{entry.id}", _run)
    return {
        "accepted": True,
        "status": "queued",
        "job_id": rec.id,
        "task": task_kind,
        "performance_tags": tags,
        "singable_lyrics": singable,
        "params": task_params,
    }


def submit_song_extension(
    mgr: ModelManager,
    jobs: JobQueue,
    model_id: str,
    source_wav_path: str,
    direction: str = "append",
    duration_sec: int = 30,
    prompt: str = "",
    lyrics: str = "",
    acknowledge_non_commercial: bool = False,
) -> dict:
    clean_dir = (direction or "").strip().lower()
    if clean_dir not in ("append", "prepend"):
        raise ValueError("direction must be 'append' or 'prepend'.")
    if not isinstance(duration_sec, int) or isinstance(duration_sec, bool) or duration_sec < 1 or duration_sec > 300:
        raise ValueError("duration_sec must be an integer between 1 and 300.")
    return _submit_audio_conditioned_task(
        mgr,
        jobs,
        model_id=model_id,
        task_kind="extend",
        source_wav_path=source_wav_path,
        prompt=prompt,
        lyrics=lyrics,
        acknowledge_non_commercial=acknowledge_non_commercial,
        extra={"direction": clean_dir, "duration_sec": duration_sec},
    )


def submit_section_inpaint(
    mgr: ModelManager,
    jobs: JobQueue,
    model_id: str,
    source_wav_path: str,
    start_sec: float,
    end_sec: float,
    prompt: str = "",
    lyrics: str = "",
    acknowledge_non_commercial: bool = False,
) -> dict:
    s = float(start_sec)
    e = float(end_sec)
    if not (math.isfinite(s) and math.isfinite(e)):
        raise ValueError("start_sec and end_sec must be finite numbers.")
    if s < 0.0:
        raise ValueError("start_sec must be >= 0.")
    if e <= s:
        raise ValueError("end_sec must be greater than start_sec for section inpainting.")
    _, audio_dur = _validate_source_wav(source_wav_path)
    if e > audio_dur + 1e-3:
        raise ValueError(f"end_sec ({e:.2f}s) exceeds source audio duration ({audio_dur:.2f}s).")
    return _submit_audio_conditioned_task(
        mgr,
        jobs,
        model_id=model_id,
        task_kind="inpaint",
        source_wav_path=source_wav_path,
        prompt=prompt,
        lyrics=lyrics,
        acknowledge_non_commercial=acknowledge_non_commercial,
        extra={"start_sec": s, "end_sec": e},
    )


def submit_cover_remix(
    mgr: ModelManager,
    jobs: JobQueue,
    model_id: str,
    source_wav_path: str,
    style_strength: float = 0.65,
    prompt: str = "",
    lyrics: str = "",
    acknowledge_non_commercial: bool = False,
) -> dict:
    strength = float(style_strength)
    if not math.isfinite(strength) or strength < 0.0 or strength > 1.0:
        raise ValueError("style_strength must be finite and within [0.0, 1.0].")
    return _submit_audio_conditioned_task(
        mgr,
        jobs,
        model_id=model_id,
        task_kind="cover_remix",
        source_wav_path=source_wav_path,
        prompt=prompt,
        lyrics=lyrics,
        acknowledge_non_commercial=acknowledge_non_commercial,
        extra={"style_strength": strength},
    )
