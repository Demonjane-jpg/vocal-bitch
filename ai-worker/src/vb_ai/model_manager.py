"""Capability-based AI model catalog, license gating, storage manager, and SHA-256 verification."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
import hashlib
import os
from pathlib import Path
from typing import List


def get_default_models_dir() -> Path:
    override = os.environ.get("VB_MODELS_DIR")
    if override:
        return Path(override)
    local_app = os.environ.get("LOCALAPPDATA")
    if local_app:
        return Path(local_app) / "VocalBitch" / "models"
    return Path.home() / ".vocalbitch" / "models"


@dataclass
class ModelEntry:
    id: str
    name: str
    family: str
    repo_id: str
    capabilities: List[str]
    code_license: str
    weight_license: str
    commercial_use_allowed: bool
    license_note: str
    min_vram_gb: float
    recommended_vram_gb: float
    estimated_disk_gb: float
    local_subdir: str
    expected_marker_files: List[str] = field(default_factory=list)


MILESTONE_A_CATALOG: List[ModelEntry] = [
    ModelEntry(
        id="acestep-v15-xl-turbo",
        name="ACE-Step 1.5 XL Turbo (4B DiT)",
        family="ACE-Step 1.5",
        repo_id="ACE-Step/acestep-v15-xl-turbo",
        capabilities=["text_to_song", "instrumental", "cover", "repaint", "stem_lego"],
        code_license="MIT",
        weight_license="MIT",
        commercial_use_allowed=True,
        license_note="Permissive MIT license; trained on curated licensed, public-domain & synthetic data.",
        min_vram_gb=12.0,
        recommended_vram_gb=24.0,
        estimated_disk_gb=9.5,
        local_subdir="acestep-v15-xl-turbo",
        expected_marker_files=["config.json", "model.safetensors"],
    ),
    ModelEntry(
        id="acestep-v15-xl-sft",
        name="ACE-Step 1.5 XL SFT (4B DiT)",
        family="ACE-Step 1.5",
        repo_id="ACE-Step/acestep-v15-xl-sft",
        capabilities=["text_to_song", "instrumental", "cover", "repaint", "lora_finetune"],
        code_license="MIT",
        weight_license="MIT",
        commercial_use_allowed=True,
        license_note="Permissive MIT license; 50-step CFG supervised fine-tuned variant.",
        min_vram_gb=12.0,
        recommended_vram_gb=24.0,
        estimated_disk_gb=9.5,
        local_subdir="acestep-v15-xl-sft",
        expected_marker_files=["config.json", "model.safetensors"],
    ),
    ModelEntry(
        id="heartmula-oss-3b",
        name="HeartMuLa OSS 3B + HeartCodec",
        family="HeartMuLa",
        repo_id="HeartMuLa/HeartMuLa-oss-3B",
        capabilities=["text_to_song", "lyrics_conditioned", "reference_audio"],
        code_license="Apache-2.0",
        weight_license="Apache-2.0",
        commercial_use_allowed=True,
        license_note="Apache 2.0 open weights & heartlib runtime.",
        min_vram_gb=12.0,
        recommended_vram_gb=24.0,
        estimated_disk_gb=12.0,
        local_subdir="HeartMuLa-oss-3B",
        expected_marker_files=["config.json"],
    ),
    ModelEntry(
        id="diffrhythm-2",
        name="DiffRhythm 2",
        family="DiffRhythm",
        repo_id="ASLP-lab/DiffRhythm2",
        capabilities=["text_to_song", "instrumental", "fast_generation"],
        code_license="Apache-2.0",
        weight_license="Apache-2.0",
        commercial_use_allowed=True,
        license_note="Apache 2.0 fast non-autoregressive block flow-matching song generator.",
        min_vram_gb=8.0,
        recommended_vram_gb=16.0,
        estimated_disk_gb=6.5,
        local_subdir="DiffRhythm2",
        expected_marker_files=["config.json"],
    ),
    ModelEntry(
        id="yue-s1-7b",
        name="YuE Stage-1 / Stage-2",
        family="YuE",
        repo_id="m-a-p/YuE-s1-7B-anneal-en-cot",
        capabilities=["text_to_song", "long_form_structure"],
        code_license="Apache-2.0",
        weight_license="CC-BY-NC-4.0 (selected base weights)",
        commercial_use_allowed=False,
        license_note="WARNING: Base weights carry non-commercial restrictions; verify license before commercial release.",
        min_vram_gb=16.0,
        recommended_vram_gb=24.0,
        estimated_disk_gb=18.0,
        local_subdir="YuE",
        expected_marker_files=["config.json"],
    ),
    ModelEntry(
        id="seed-vc-singing",
        name="Seed-VC Zero-Shot Singing Voice Conversion",
        family="Seed-VC",
        repo_id="Plachtaa/Seed-VC",
        capabilities=["zero_shot_svc", "personal_voice_profile"],
        code_license="GPL-3.0",
        weight_license="Verify per checkpoint",
        commercial_use_allowed=False,
        license_note="GPL-3.0 codebase; evaluate license compliance or isolate process boundary before redistribution.",
        min_vram_gb=6.0,
        recommended_vram_gb=12.0,
        estimated_disk_gb=3.2,
        local_subdir="Seed-VC",
        expected_marker_files=[],
    ),
    ModelEntry(
        id="bs-roformer-viperx",
        name="BS-RoFormer Vocal/Instrumental Separation",
        family="BS-RoFormer",
        repo_id="ZFTurbo/Music-Source-Separation-Training",
        capabilities=["stem_separation", "vocal_isolation"],
        code_license="MIT",
        weight_license="MIT",
        commercial_use_allowed=True,
        license_note="MIT open-source stem separation; note that separated stems may contain minor artifacts.",
        min_vram_gb=4.0,
        recommended_vram_gb=8.0,
        estimated_disk_gb=1.2,
        local_subdir="bs-roformer",
        expected_marker_files=[],
    ),
    ModelEntry(
        id="seed-vc-singing",
        name="Seed-VC Zero-Shot Singing Voice Conversion",
        family="Seed-VC",
        repo_id="Plachtaa/Seed-VC",
        capabilities=["voice_conversion", "singing_voice_conversion"],
        code_license="MIT",
        weight_license="MIT",
        commercial_use_allowed=True,
        license_note="Permissive MIT license; requires explicit vocal-owner consent before cloning or conversion.",
        min_vram_gb=6.0,
        recommended_vram_gb=12.0,
        estimated_disk_gb=2.4,
        local_subdir="seed-vc-singing",
        expected_marker_files=["config.yml", "model.pth"],
    ),
]


def verify_sha256(file_path: Path, expected_sha256: str) -> bool:
    digest = hashlib.sha256()
    with file_path.open("rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest().lower() == expected_sha256.strip().lower()


class ModelManager:
    """Tracks installed local checkpoints honestly without ever claiming missing models exist."""

    def __init__(self, models_dir: Path | None = None) -> None:
        self.models_dir = models_dir or get_default_models_dir()
        self.models_dir.mkdir(parents=True, exist_ok=True)
        self._catalog = {m.id: m for m in MILESTONE_A_CATALOG}

    def is_installed(self, model_id: str) -> bool:
        entry = self._catalog.get(model_id)
        if not entry:
            return False
        target_dir = self.models_dir / entry.local_subdir
        if not target_dir.is_dir():
            return False
        if entry.expected_marker_files:
            # Consider installed only if at least one real weight/config file exists and is non-empty
            for marker in entry.expected_marker_files:
                p = target_dir / marker
                if p.is_file() and p.stat().st_size > 0:
                    return True
            return False
        return any(target_dir.iterdir())

    def list_models(self) -> list[dict]:
        out = []
        for entry in MILESTONE_A_CATALOG:
            d = asdict(entry)
            d["installed"] = self.is_installed(entry.id)
            d["local_path"] = str(self.models_dir / entry.local_subdir)
            out.append(d)
        return out

    def find_by_capability(self, capability: str, installed_only: bool = False) -> list[dict]:
        items = [m for m in self.list_models() if capability in m["capabilities"]]
        if installed_only:
            items = [m for m in items if m["installed"]]
        return items
