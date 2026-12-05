"""Rights-attested Custom Artist LoRA studio manager, SHA-256 dataset auditor, and training gate."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
import hashlib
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
from .model_manager import MILESTONE_A_CATALOG, ModelManager

_LORA_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_KNOWN_MODEL_IDS = {m.id for m in MILESTONE_A_CATALOG}


def get_default_lora_dir() -> Path:
    override = strip_env_path("VB_LORA_DIR")
    if override is not None:
        return override
    local_app = strip_env_path("LOCALAPPDATA")
    if local_app is not None:
        return local_app / "VocalBitch" / "lora_models"
    return Path.home() / ".vocalbitch" / "lora_models"


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _safe_float_created(item: Dict[str, Any]) -> float:
    val = item.get("created_at", 0.0)
    try:
        f = float(val)
        return f if math.isfinite(f) else 0.0
    except (TypeError, ValueError):
        return 0.0


def audit_lora_dataset(wav_paths: List[str]) -> Dict[str, Any]:
    """Inspect real WAV training files for SHA-256, duration, sample rate, clipping, and RMS level."""
    if not wav_paths:
        raise ValueError("Provide at least one WAV audio file to audit.")

    entries: List[Dict[str, Any]] = []
    warnings: List[str] = []
    sample_rates = set()
    seen_resolved: set[str] = set()
    duplicate_count = 0
    total_duration_exact = 0.0
    total_clips = 0

    for raw in wav_paths:
        if not isinstance(raw, str) or not raw.strip() or "\x00" in raw:
            raise ValueError("Invalid training audio file path.")
        p = Path(raw)
        if not p.is_file():
            raise FileNotFoundError(f"Training audio file not found: {raw}")

        res_key = str(p.resolve()).lower()
        if res_key in seen_resolved:
            duplicate_count += 1
            continue
        seen_resolved.add(res_key)

        try:
            data, sr = sf.read(str(p), dtype="float32", always_2d=True)
        except sf.SoundFileError as exc:
            raise ValueError(f"Invalid or unsupported audio file '{raw}': {exc}") from exc

        if data.size == 0 or sr <= 0:
            raise ValueError(f"Training file contains no samples: {raw}")
        if not np.all(np.isfinite(data)):
            raise ValueError(f"Training file contains NaN or Inf samples: {raw}")

        data64 = data.astype(np.float64)
        mono = np.mean(data64, axis=1)
        exact_dur = float(mono.shape[0] / float(sr))
        dur = round(exact_dur, 3)
        rms = float(np.sqrt(np.mean(mono * mono)))
        rms_dbfs = round(20.0 * math.log10(max(1e-9, rms)), 2)
        clips = int(np.sum(np.abs(data) >= 0.99))
        digest = _sha256_file(p)

        sample_rates.add(int(sr))
        total_duration_exact += exact_dur
        total_clips += clips
        entries.append(
            {
                "file_path": str(p),
                "file_name": p.name,
                "sha256": digest,
                "sample_rate": int(sr),
                "duration_sec": dur,
                "rms_dbfs": rms_dbfs,
                "clipping_count": clips,
            }
        )

    if duplicate_count > 0:
        warnings.append(f"Skipped {duplicate_count} duplicate file path(s) during dataset audit.")
    if total_duration_exact < 180.0:
        warnings.append(
            f"Total dataset duration is {total_duration_exact:.1f}s (< 180s recommended for stable style LoRA convergence)."
        )
    if len(sample_rates) > 1:
        warnings.append(
            f"Dataset mixes sample rates ({sorted(sample_rates)}); normalize to 48000 Hz before training."
        )
    if total_clips > 0:
        warnings.append(f"Detected {total_clips} clipped samples across dataset; inspect clean source takes.")

    return {
        "file_count": len(entries),
        "total_duration_sec": round(total_duration_exact, 3),
        "sample_rates": sorted(sample_rates),
        "total_clipping_samples": total_clips,
        "files": entries,
        "warnings": warnings,
    }


@dataclass
class LoraProject:
    id: str
    name: str
    base_model_id: str
    rights_confirmed: bool
    owner_declaration: str
    style_tags: List[str] = field(default_factory=list)
    created_at: float = 0.0
    updated_at: float = 0.0
    dataset_manifest: Optional[Dict[str, Any]] = None
    last_training_status: str = "untrained"

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


class LoraManager:
    """Persistent manager for rights-attested custom artist/producer LoRA adapters."""

    def __init__(self, lora_dir: Path | None = None) -> None:
        self.lora_dir = lora_dir or get_default_lora_dir()
        self.lora_dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()

    def _validate_id(self, project_id: str) -> str:
        clean = validate_safe_id(project_id, _LORA_ID_RE, "LoRA project id")
        if clean.endswith("_dataset_manifest"):
            raise ValueError(f"Invalid LoRA project id: '{project_id}'.")
        return clean

    def _project_path(self, project_id: str) -> Path:
        safe = self._validate_id(project_id)
        return ensure_inside_dir(self.lora_dir, self.lora_dir / f"{safe}.json")

    def _manifest_path(self, project_id: str) -> Path:
        safe = self._validate_id(project_id)
        return ensure_inside_dir(self.lora_dir, self.lora_dir / f"{safe}_dataset_manifest.json")

    def list_projects(self) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        with self._lock:
            paths = sorted(self.lora_dir.glob("lora_*.json"))
            for path in paths:
                if path.name.endswith("_dataset_manifest.json"):
                    continue
                try:
                    parsed = json.loads(path.read_text(encoding="utf-8"))
                    if isinstance(parsed, dict):
                        out.append(parsed)
                except (OSError, json.JSONDecodeError, UnicodeDecodeError):
                    continue
        out.sort(key=_safe_float_created, reverse=True)
        return out

    def get_project(self, project_id: str) -> Optional[Dict[str, Any]]:
        try:
            p = self._project_path(project_id)
        except ValueError:
            return None
        with self._lock:
            if not p.is_file():
                return None
            try:
                parsed = json.loads(p.read_text(encoding="utf-8"))
                return parsed if isinstance(parsed, dict) else None
            except (OSError, json.JSONDecodeError, UnicodeDecodeError):
                return None

    def create_project(
        self,
        name: str,
        base_model_id: str = "acestep-v15-xl-sft",
        rights_confirmed: bool = False,
        owner_declaration: str = "",
        style_tags: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        if not rights_confirmed:
            raise PermissionError(
                "Explicit copyright & artist rights attestation is required before creating a custom LoRA project."
            )
        clean_name = (name or "").strip()
        if not clean_name:
            raise ValueError("LoRA project name must not be empty.")

        clean_base = (base_model_id or "").strip() or "acestep-v15-xl-sft"
        if clean_base not in _KNOWN_MODEL_IDS:
            raise ValueError(f"Unknown base_model_id: '{clean_base}'.")

        now = time.time()
        pid = f"lora_{uuid.uuid4().hex[:16]}"
        proj = LoraProject(
            id=pid,
            name=clean_name,
            base_model_id=clean_base,
            rights_confirmed=True,
            owner_declaration=(owner_declaration or "").strip()
            or "Original rights or written authorization confirmed locally.",
            style_tags=[str(t).strip() for t in (style_tags or []) if str(t).strip()],
            created_at=now,
            updated_at=now,
        )
        data = proj.to_dict()
        with self._lock:
            atomic_write_json(self._project_path(pid), data)
        return data

    def attach_dataset_audit(self, project_id: str, wav_paths: List[str]) -> Dict[str, Any]:
        self._validate_id(project_id)
        if not self.get_project(project_id):
            raise KeyError(f"LoRA project '{project_id}' not found.")
        # Audit outside lock so long SHA-256 hashing doesn't stall reads.
        manifest = audit_lora_dataset(wav_paths)
        with self._lock:
            proj_path = self._project_path(project_id)
            if not proj_path.is_file():
                raise KeyError(f"LoRA project '{project_id}' not found.")
            existing = json.loads(proj_path.read_text(encoding="utf-8"))
            if not isinstance(existing, dict):
                raise KeyError(f"LoRA project '{project_id}' is corrupted.")
            atomic_write_json(self._manifest_path(project_id), manifest)
            existing["dataset_manifest"] = manifest
            existing["updated_at"] = time.time()
            atomic_write_json(proj_path, existing)
            return existing

    def update_training_status(self, project_id: str, status: str) -> None:
        try:
            proj_path = self._project_path(project_id)
        except ValueError:
            return
        with self._lock:
            if not proj_path.is_file():
                return
            try:
                existing = json.loads(proj_path.read_text(encoding="utf-8"))
                if isinstance(existing, dict):
                    existing["last_training_status"] = status
                    existing["updated_at"] = time.time()
                    atomic_write_json(proj_path, existing)
            except (OSError, json.JSONDecodeError, UnicodeDecodeError):
                return

    def delete_project(self, project_id: str) -> bool:
        try:
            p = self._project_path(project_id)
            m = self._manifest_path(project_id)
        except ValueError:
            return False
        with self._lock:
            if not p.is_file():
                return False
            p.unlink(missing_ok=True)
            m.unlink(missing_ok=True)
            return True


def submit_lora_training(
    mgr: ModelManager,
    jobs: JobQueue,
    lora_mgr: LoraManager,
    project_id: str,
    epochs: int = 10,
    rank: int = 16,
    learning_rate: float = 1e-4,
    acknowledge_non_commercial: bool = False,
) -> Dict[str, Any]:
    """Validate rights attestation, audited dataset, and installed base model checkpoint before LoRA training."""
    if not isinstance(epochs, int) or isinstance(epochs, bool) or epochs < 1 or epochs > 500:
        raise ValueError("epochs must be an integer between 1 and 500.")
    if not isinstance(rank, int) or isinstance(rank, bool) or rank < 1 or rank > 256:
        raise ValueError("rank must be an integer between 1 and 256.")
    if not isinstance(learning_rate, (int, float)) or isinstance(learning_rate, bool):
        raise ValueError("learning_rate must be a positive finite number.")
    lr = float(learning_rate)
    if not math.isfinite(lr) or lr <= 0.0 or lr > 1.0:
        raise ValueError("learning_rate must be finite and within (0, 1.0].")

    proj = lora_mgr.get_project(project_id)
    if not proj:
        raise KeyError(f"LoRA project '{project_id}' not found.")
    if not proj.get("rights_confirmed"):
        raise PermissionError("LoRA training requires confirmed rights attestation.")

    manifest = proj.get("dataset_manifest") or {}
    if int(manifest.get("file_count", 0)) < 1:
        raise ValueError("Audit at least one WAV training file before launching LoRA training.")

    base_model_id = str(proj.get("base_model_id", "acestep-v15-xl-sft"))
    entry = mgr.get_entry(base_model_id)
    if entry is None:
        raise ValueError(f"Unknown base model '{base_model_id}'.")

    if not mgr.is_installed(base_model_id):
        return {
            "accepted": False,
            "status": "base_model_not_installed",
            "base_model_id": base_model_id,
            "project_id": project_id,
            "message": (
                f"Base model '{base_model_id}' is not installed locally. Download it from Model Manager "
                "before running offline LoRA fine-tuning."
            ),
        }

    if not entry.commercial_use_allowed and not acknowledge_non_commercial:
        return {
            "accepted": False,
            "status": "license_acknowledgment_required",
            "base_model_id": base_model_id,
            "project_id": project_id,
            "license": entry.weight_license,
            "message": entry.license_note,
        }

    lora_mgr.update_training_status(project_id, "queued")

    async def _run_train(rec: Any) -> Dict[str, Any]:
        rec.stage = f"Preparing LoRA adapter (rank={rank}, epochs={epochs}, lr={lr})"
        rec.progress = 0.1
        lora_mgr.update_training_status(project_id, "failed_missing_trainer")
        raise RuntimeError(
            f"Base model '{base_model_id}' checkpoint exists, but upstream PEFT/ACE-Step LoRA "
            "trainer package ('acestep' / 'peft') is not installed in this Python environment."
        )

    rec = jobs.submit(f"lora_train:{project_id}", _run_train)
    return {
        "accepted": True,
        "status": rec.status.value,
        "job_id": rec.id,
        "project_id": project_id,
    }
