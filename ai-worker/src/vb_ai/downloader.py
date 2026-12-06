"""Real Hugging Face / TorchAudio / ONNX model snapshot downloader & storage remover."""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import shutil
import stat
import threading
from typing import Any
import urllib.request

from huggingface_hub import snapshot_download

from ._storage_utils import ensure_inside_dir
from .job_queue import JobQueue, JobRecord
from .model_manager import ModelManager

_KOKORO_RELEASE_URLS = {
    "kokoro-v1.0.onnx": "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx",
    "voices-v1.0.bin": "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin",
}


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


def _download_hdemucs_sync(target_dir: Path, cancel_event: threading.Event, rec: JobRecord) -> str:
    if cancel_event.is_set():
        raise _DownloadCancelled("Download cancelled by user.")
    import torch
    import torchaudio

    rec.stage = "Downloading Hybrid Demucs weights (319 MB)"
    rec.progress = 0.15
    target_dir.mkdir(parents=True, exist_ok=True)
    prev_dir = torch.hub.get_dir()
    try:
        torch.hub.set_dir(str(target_dir))
        mdl = torchaudio.pipelines.HDEMUCS_HIGH_MUSDB_PLUS.get_model()
        del mdl
    finally:
        torch.hub.set_dir(prev_dir)
    if cancel_event.is_set():
        raise _DownloadCancelled("Download cancelled by user.")
    marker = target_dir / "hdemucs_ready.json"
    marker.write_text(json.dumps({"pipeline": "HDEMUCS_HIGH_MUSDB_PLUS", "sample_rate": 44100}), encoding="utf-8")
    rec.progress = 0.95
    return str(target_dir)


def _download_kokoro_sync(target_dir: Path, cancel_event: threading.Event, rec: JobRecord) -> str:
    target_dir.mkdir(parents=True, exist_ok=True)
    items = list(_KOKORO_RELEASE_URLS.items())
    for idx, (fname, url) in enumerate(items):
        if cancel_event.is_set():
            raise _DownloadCancelled("Download cancelled by user.")
        dest = target_dir / fname
        if dest.is_file() and dest.stat().st_size > 1_000_000:
            continue
        rec.stage = f"Downloading {fname}"
        tmp = target_dir / f".{fname}.part"
        req = urllib.request.Request(url, headers={"User-Agent": "VocalBitch/1.0"})
        try:
            with urllib.request.urlopen(req, timeout=240) as resp, tmp.open("wb") as fp:
                total = int(resp.headers.get("Content-Length") or 0)
                done = 0
                while True:
                    if cancel_event.is_set():
                        raise _DownloadCancelled("Download cancelled by user.")
                    chunk = resp.read(1024 * 1024)
                    if not chunk:
                        break
                    fp.write(chunk)
                    done += len(chunk)
                    if total > 0:
                        base = 0.05 + (idx / len(items)) * 0.9
                        span = 0.9 / len(items)
                        rec.progress = round(base + span * min(1.0, done / total), 3)
            os.replace(str(tmp), str(dest))
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
    return str(target_dir)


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
        os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
        rec.stage = f"Downloading {entry.repo_id}"
        rec.progress = 0.05
        target_dir.mkdir(parents=True, exist_ok=True)
        try:
            if entry.repo_id.startswith("torchaudio://HDEMUCS"):
                downloaded_path = await asyncio.to_thread(_download_hdemucs_sync, target_dir, cancel_event, rec)
            elif entry.id == "kokoro-v1-onnx":
                downloaded_path = await asyncio.to_thread(_download_kokoro_sync, target_dir, cancel_event, rec)
            else:
                tqdm_cls = _make_cancel_tqdm(cancel_event, rec)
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
