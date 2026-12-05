"""Real Hugging Face model snapshot downloader & storage remover with license gating."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path
import shutil
import stat
import threading
from typing import Any

from huggingface_hub import snapshot_download

from ._storage_utils import ensure_inside_dir
from .job_queue import JobQueue, JobRecord
from .model_manager import ModelManager


class _DownloadCancelled(Exception):
    pass


def _make_cancel_tqdm(cancel_event: threading.Event, rec: JobRecord) -> type:
    class _ProgressTqdm:
        def __init__(self, *args: Any, total: int | float | None = None, **kwargs: Any) -> None:
            self.total = float(total) if total else 0.0
            self.n = 0.0
            self.desc = str(kwargs.get("desc") or "")
            if cancel_event.is_set():
                raise _DownloadCancelled("Download cancelled by user.")

        def update(self, n: int | float = 1) -> None:
            if cancel_event.is_set():
                raise _DownloadCancelled("Download cancelled by user.")
            self.n += float(n)
            if self.total > 0:
                frac = max(0.0, min(1.0, self.n / self.total))
                rec.progress = round(0.05 + 0.90 * frac, 3)

        def close(self) -> None:
            return None

        def set_description(self, desc: str = "", **_: Any) -> None:
            self.desc = desc

        def __enter__(self) -> "_ProgressTqdm":
            return self

        def __exit__(self, *_: Any) -> None:
            return None

        @classmethod
        def get_lock(cls) -> threading.RLock:
            return _TQDM_LOCK

        @classmethod
        def set_lock(cls, lock: Any) -> None:
            return None

    return _ProgressTqdm


_TQDM_LOCK = threading.RLock()


def _handle_remove_readonly(func: Any, path: str, exc: BaseException) -> None:
    try:
        os.chmod(path, stat.S_IWRITE)
        func(path)
    except OSError:
        raise exc


def start_model_download(
    mgr: ModelManager,
    jobs: JobQueue,
    model_id: str,
    acknowledge_non_commercial: bool = False,
) -> JobRecord:
    entry = mgr.get_entry(model_id)
    if entry is None:
        raise ValueError(f"Unknown model_id: {model_id}")

    if not entry.commercial_use_allowed and not acknowledge_non_commercial:
        raise PermissionError(
            f"Model '{entry.name}' has non-commercial weight restrictions ({entry.weight_license}). "
            "Explicit acknowledgment is required before downloading."
        )

    job_kind = f"download:{entry.id}"
    if jobs.has_active_kind(job_kind):
        raise RuntimeError(f"A download for model '{entry.id}' is already in progress.")

    target_dir = ensure_inside_dir(mgr.models_dir, mgr.models_dir / entry.local_subdir)
    cancel_event = threading.Event()

    async def _download_task(rec: JobRecord) -> dict:
        rec.stage = f"Downloading {entry.repo_id}"
        rec.progress = 0.05
        target_dir.mkdir(parents=True, exist_ok=True)
        tqdm_cls = _make_cancel_tqdm(cancel_event, rec)
        try:
            downloaded_path = await asyncio.to_thread(
                snapshot_download,
                repo_id=entry.repo_id,
                local_dir=str(target_dir),
                tqdm_class=tqdm_cls,
            )
        except _DownloadCancelled:
            raise asyncio.CancelledError("Download cancelled by user.")
        except Exception:
            try:
                if target_dir.is_dir() and not any(target_dir.iterdir()):
                    target_dir.rmdir()
            except OSError:
                pass
            raise

        if cancel_event.is_set():
            raise asyncio.CancelledError("Download cancelled by user.")

        installed = await asyncio.to_thread(mgr.is_installed, entry.id)
        if not installed:
            raise RuntimeError(
                f"Download of '{entry.id}' finished, but expected model marker files "
                f"({entry.expected_marker_files or 'non-empty weight files'}) were not found in {target_dir}."
            )
        rec.progress = 1.0
        rec.stage = "Downloaded"
        return {
            "model_id": entry.id,
            "local_path": str(downloaded_path),
            "installed": True,
        }

    return jobs.submit(job_kind, _download_task, on_cancel=cancel_event.set)


def remove_installed_model(
    mgr: ModelManager,
    model_id: str,
    jobs: JobQueue | None = None,
) -> bool:
    entry = mgr.get_entry(model_id)
    if entry is None:
        raise KeyError(f"Unknown model_id: {model_id}")
    if jobs is not None and jobs.has_active_kind(f"download:{entry.id}"):
        raise RuntimeError(f"Cannot remove '{entry.id}' while a download is in progress.")
    target_dir = ensure_inside_dir(mgr.models_dir, mgr.models_dir / entry.local_subdir)
    if target_dir.is_symlink():
        target_dir.unlink()
        return True
    if target_dir.exists():
        shutil.rmtree(target_dir, onexc=_handle_remove_readonly)
        return True
    return False
