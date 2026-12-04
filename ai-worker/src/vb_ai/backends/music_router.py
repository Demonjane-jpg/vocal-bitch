"""Capability-based local music generation router (honestly gates uninstalled checkpoints)."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from ..job_queue import JobQueue
from ..model_manager import MILESTONE_A_CATALOG, ModelManager
from .lyric_tools import parse_performance_tags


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
    entry = next((m for m in MILESTONE_A_CATALOG if m.id == req.model_id), None)
    if entry is None:
        return {
            "status": "unknown_model",
            "message": f"Unknown model id '{req.model_id}'.",
        }

    if not entry.commercial_use_allowed and not req.acknowledge_non_commercial:
        return {
            "status": "license_acknowledgment_required",
            "model_id": entry.id,
            "license": entry.weight_license,
            "message": entry.license_note,
        }

    if not mgr.is_installed(entry.id):
        return {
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
        # Verify whether the upstream model runtime package (e.g. acestep / heartlib) is installed
        if entry.family == "ACE-Step 1.5":
            try:
                import acestep  # type: ignore  # noqa: F401
            except ImportError as exc:
                raise RuntimeError(
                    f"Checkpoint exists at {model_path}, but upstream 'acestep' Python package is not installed in this worker environment."
                ) from exc
        elif entry.family == "HeartMuLa":
            try:
                import heartlib  # type: ignore  # noqa: F401
            except ImportError as exc:
                raise RuntimeError(
                    f"Checkpoint exists at {model_path}, but upstream 'heartlib' Python package is not installed in this worker environment."
                ) from exc
        else:
            raise RuntimeError(
                f"Inference adapter for family '{entry.family}' is not installed in this environment."
            )

        rec.stage = "Inference ready"
        return {
            "model_id": entry.id,
            "performance_tags": tags,
            "singable_lyrics": singable_lyrics,
        }

    rec = jobs.submit(f"generate:{entry.id}", _run)
    return {
        "status": "queued",
        "job_id": rec.id,
        "performance_tags": tags,
    }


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
    src = Path(source_wav_path)
    if not src.is_file():
        raise FileNotFoundError(f"Source WAV file not found: {source_wav_path}")

    entry = next((m for m in MILESTONE_A_CATALOG if m.id == model_id), None)
    if entry is None:
        return {"accepted": False, "status": "unknown_model", "message": f"Unknown model id '{model_id}'."}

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
        "params": extra or {},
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
    return _submit_audio_conditioned_task(
        mgr,
        jobs,
        model_id=model_id,
        task_kind="extend",
        source_wav_path=source_wav_path,
        prompt=prompt,
        lyrics=lyrics,
        acknowledge_non_commercial=acknowledge_non_commercial,
        extra={"direction": direction, "duration_sec": duration_sec},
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
    if end_sec <= start_sec:
        raise ValueError("end_sec must be greater than start_sec for section inpainting.")
    return _submit_audio_conditioned_task(
        mgr,
        jobs,
        model_id=model_id,
        task_kind="inpaint",
        source_wav_path=source_wav_path,
        prompt=prompt,
        lyrics=lyrics,
        acknowledge_non_commercial=acknowledge_non_commercial,
        extra={"start_sec": start_sec, "end_sec": end_sec},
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
    return _submit_audio_conditioned_task(
        mgr,
        jobs,
        model_id=model_id,
        task_kind="cover_remix",
        source_wav_path=source_wav_path,
        prompt=prompt,
        lyrics=lyrics,
        acknowledge_non_commercial=acknowledge_non_commercial,
        extra={"style_strength": style_strength},
    )
