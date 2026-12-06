"""Capability-based AI model catalog, license gating, storage manager, and SHA-256 verification."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
import hashlib
import hmac
import os
from pathlib import Path
import re
from typing import List, Optional

from ._storage_utils import strip_env_path

_SHA256_RE = re.compile(r"^[0-9a-fA-F]{64}$")
_IGNORED_DOWNLOAD_SUFFIXES = (".incomplete", ".lock", ".tmp", ".part")


def get_default_models_dir() -> Path:
    override = strip_env_path("VB_MODELS_DIR")
    if override is not None:
        return override
    local_app = strip_env_path("LOCALAPPDATA")
    if local_app is not None:
        return local_app / "VocalBitch" / "models"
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
    alt_marker_sets: List[List[str]] = field(default_factory=list)


MILESTONE_A_CATALOG: List[ModelEntry] = [
    ModelEntry(
        id="acestep-v15-xl-turbo",
        name="ACE-Step 1.5 XL Turbo (4B DiT · 48 kHz)",
        family="ACE-Step 1.5",
        repo_id="ACE-Step/acestep-v15-xl-turbo-diffusers",
        capabilities=["text_to_song", "instrumental", "cover", "repaint", "stem_lego", "neural_sfx"],
        code_license="MIT",
        weight_license="MIT",
        commercial_use_allowed=True,
        license_note="Permissive MIT license; 8-step 48 kHz stereo song & vocal diffusion via diffusers AceStepPipeline.",
        min_vram_gb=12.0,
        recommended_vram_gb=24.0,
        estimated_disk_gb=10.3,
        local_subdir="acestep-v15-xl-turbo",
        expected_marker_files=["config.json", "model.safetensors"],
        alt_marker_sets=[
            ["model_index.json", "scheduler/scheduler_config.json", "transformer/config.json"],
        ],
    ),
    ModelEntry(
        id="lavasr-vocal-enhancer",
        name="LavaSR + UL-UNAS (48 kHz Neural Vocal Restorer)",
        family="LavaSR",
        repo_id="TigreGotico/audiosronnx-lavasr",
        capabilities=["vocal_enhance", "bandwidth_extension", "neural_denoise"],
        code_license="Apache-2.0",
        weight_license="Apache-2.0",
        commercial_use_allowed=True,
        license_note="Apache 2.0 Vocos bandwidth extender (8-48 kHz -> 48 kHz) + UL-UNAS neural denoiser (~50x realtime).",
        min_vram_gb=0.0,
        recommended_vram_gb=0.0,
        estimated_disk_gb=0.06,
        local_subdir="vocal-enhancer-onnx",
        expected_marker_files=["backbone.onnx", "spec_head.onnx"],
    ),
    ModelEntry(
        id="hdemucs-high",
        name="Hybrid Demucs High (4-Stem Neural Separator)",
        family="HDemucs",
        repo_id="torchaudio://HDEMUCS_HIGH_MUSDB_PLUS",
        capabilities=["stem_separation", "vocal_isolation"],
        code_license="MIT",
        weight_license="MIT",
        commercial_use_allowed=True,
        license_note="MIT open-source Hybrid Demucs 4-stem separator (vocals, drums, bass, other) via torchaudio CUDA.",
        min_vram_gb=2.0,
        recommended_vram_gb=6.0,
        estimated_disk_gb=0.32,
        local_subdir="hdemucs-high",
        expected_marker_files=["hdemucs_ready.json"],
    ),
    ModelEntry(
        id="kokoro-v1-onnx",
        name="Kokoro-82M v1.0 (Neural Studio TTS)",
        family="Kokoro",
        repo_id="github://thewh1teagle/kokoro-onnx/model-files-v1.0",
        capabilities=["neural_tts", "speech_synthesis"],
        code_license="Apache-2.0",
        weight_license="Apache-2.0",
        commercial_use_allowed=True,
        license_note="Apache 2.0 expressive natural human speech synthesis with 15+ studio English voices.",
        min_vram_gb=0.0,
        recommended_vram_gb=0.0,
        estimated_disk_gb=0.34,
        local_subdir="kokoro-v1-onnx",
        expected_marker_files=["kokoro-v1.0.onnx", "voices-v1.0.bin"],
    ),
    ModelEntry(
        id="qwen25-3b-instruct",
        name="Qwen 2.5 3B Instruct (AI Producer & Lyricist)",
        family="Qwen2.5",
        repo_id="Qwen/Qwen2.5-3B-Instruct",
        capabilities=["producer_chat", "lyric_generation"],
        code_license="Apache-2.0",
        weight_license="Apache-2.0",
        commercial_use_allowed=True,
        license_note="Apache 2.0 local LLM powering real songwriting, mixing coaching, and custom lyric generation.",
        min_vram_gb=6.0,
        recommended_vram_gb=12.0,
        estimated_disk_gb=5.8,
        local_subdir="qwen25-3b-instruct",
        expected_marker_files=["config.json", "tokenizer.json"],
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
        alt_marker_sets=[
            ["model_index.json", "scheduler/scheduler_config.json", "transformer/config.json"],
        ],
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
        capabilities=[
            "zero_shot_svc",
            "personal_voice_profile",
            "voice_conversion",
            "singing_voice_conversion",
        ],
        code_license="GPL-3.0",
        weight_license="Verify per checkpoint",
        commercial_use_allowed=False,
        license_note=(
            "GPL-3.0 codebase; verify checkpoint license and obtain explicit vocal-owner consent "
            "before cloning, conversion, or commercial redistribution."
        ),
        min_vram_gb=6.0,
        recommended_vram_gb=12.0,
        estimated_disk_gb=3.2,
        local_subdir="seed-vc-singing",
        expected_marker_files=["config.yml", "model.pth"],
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
]


def verify_sha256(file_path: Path, expected_sha256: str) -> bool:
    clean = (expected_sha256 or "").strip().lower()
    if not _SHA256_RE.fullmatch(clean):
        return False
    if not file_path.is_file():
        return False
    digest = hashlib.sha256()
    with file_path.open("rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return hmac.compare_digest(digest.hexdigest().lower(), clean)


def _has_real_downloaded_file(root: Path) -> bool:
    """True only when at least one non-hidden, non-incomplete, non-empty file exists."""
    try:
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if not d.startswith(".")]
            for fname in filenames:
                if fname.startswith(".") or fname.lower().endswith(_IGNORED_DOWNLOAD_SUFFIXES):
                    continue
                fpath = Path(dirpath) / fname
                try:
                    if fpath.is_file() and fpath.stat().st_size > 0:
                        return True
                except OSError:
                    continue
    except OSError:
        return False
    return False


def _marker_set_present(root: Path, markers: List[str]) -> bool:
    return all(
        (root / marker).is_file() and (root / marker).stat().st_size > 0
        for marker in markers
    )


class ModelManager:
    """Tracks installed local checkpoints honestly without ever claiming missing models exist."""

    def __init__(self, models_dir: Path | None = None) -> None:
        self.models_dir = models_dir or get_default_models_dir()
        self.models_dir.mkdir(parents=True, exist_ok=True)
        catalog: dict[str, ModelEntry] = {}
        for entry in MILESTONE_A_CATALOG:
            if entry.id in catalog:
                raise ValueError(f"Duplicate model catalog id: '{entry.id}'")
            catalog[entry.id] = entry
        self._catalog = catalog

    def get_entry(self, model_id: str) -> Optional[ModelEntry]:
        return self._catalog.get(model_id)

    def is_installed(self, model_id: str) -> bool:
        entry = self._catalog.get(model_id)
        if not entry:
            return False
        target_dir = self.models_dir / entry.local_subdir
        try:
            if not target_dir.is_dir():
                return False
            if entry.expected_marker_files:
                if _marker_set_present(target_dir, entry.expected_marker_files):
                    return True
                for alt in entry.alt_marker_sets:
                    if alt and _marker_set_present(target_dir, alt):
                        return True
                return False
            return _has_real_downloaded_file(target_dir)
        except OSError:
            return False

    def list_models(self) -> list[dict]:
        out = []
        for entry in self._catalog.values():
            d = asdict(entry)
            d.pop("alt_marker_sets", None)
            d["installed"] = self.is_installed(entry.id)
            d["local_path"] = str(self.models_dir / entry.local_subdir)
            out.append(d)
        return out

    def find_by_capability(self, capability: str, installed_only: bool = False) -> list[dict]:
        items = [m for m in self.list_models() if capability in m["capabilities"]]
        if installed_only:
            items = [m for m in items if m["installed"]]
        return items
