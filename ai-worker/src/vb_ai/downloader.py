"""Real Hugging Face model snapshot downloader & storage remover with license gating."""

from __future__ import annotations

import asyncio
import shutil
from pathlib import Path

from huggingface_hub import snapshot_download

from .job_queue import JobQueue, JobRecord
from .model_manager import MILESTONE_A_CATALOG, ModelManager


def start_model_download(
    mgr: ModelManager,
    jobs: JobQueue,
    model_id: str,
    acknowledge_non_commercial: bool = False,
) -> JobRecord:
    entry = next((m for m in MILESTONE_A_CATALOG if m.id == model_id), None)
    if entry is None:
        raise ValueError(f"Unknown model_id: {model_id}")

    if not entry.commercial_use_allowed and not acknowledge_non_commercial:
        raise PermissionError(
            f"Model '{entry.name}' has non-commercial weight restrictions ({entry.weight_license}). "
            "Explicit acknowledgment is required before downloading."
        )

    target_dir = mgr.models_dir / entry.local_subdir
    target_dir.mkdir(parents=True, exist_ok=True)

    async def _download_task(rec: JobRecord) -> dict:
        rec.stage = f"Downloading {entry.repo_id}"
        rec.progress = 0.05
        downloaded_path = await asyncio.to_thread(
            snapshot_download,
            repo_id=entry.repo_id,
            local_dir=str(target_dir),
        )
        rec.progress = 1.0
        rec.stage = "Verified"
        return {
            "model_id": entry.id,
            "local_path": str(downloaded_path),
            "installed": mgr.is_installed(entry.id),
        }

    return jobs.submit(f"download:{entry.id}", _download_task)


def remove_installed_model(mgr: ModelManager, model_id: str) -> bool:
    entry = next((m for m in MILESTONE_A_CATALOG if m.id == model_id), None)
    if entry is None:
        return False
    target_dir: Path = mgr.models_dir / entry.local_subdir
    if target_dir.exists():
        shutil.rmtree(target_dir)
        return True
    return False
