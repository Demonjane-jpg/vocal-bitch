"""Capability-based local music generation router backed by real diffusers AceStepPipeline on CUDA/CPU."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import gc
import math
import os
from pathlib import Path
import tempfile
import threading
import time
from typing import Any, Dict, Optional
import uuid

import numpy as np
import soundfile as sf

from .._storage_utils import strip_env_path
from ..job_queue import JobQueue
from ..model_manager import ModelManager
from .lyric_tools import parse_performance_tags

_TASK_REQUIRED_CAPABILITY = {
    "extend": "repaint",
    "inpaint": "repaint",
    "cover_remix": "cover",
}

_PIPE_LOCK = threading.Lock()
_CACHED_PIPE: Dict[str, Any] = {"path": None, "pipe": None}


class _GenerationCancelled(Exception):
    pass


def release_music_pipelines() -> None:
    """Unload cached diffusion pipeline from VRAM when another heavy model needs memory."""
    with _PIPE_LOCK:
        _CACHED_PIPE["path"] = None
        _CACHED_PIPE["pipe"] = None
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass
    gc.collect()


def _default_render_path(prefix: str) -> Path:
    local_app = strip_env_path("LOCALAPPDATA") or (Path.home() / ".vocalbitch")
    out_dir = local_app / "VocalBitch" / "renders"
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d_%H%M%S")
    return out_dir / f"{prefix}_{stamp}_{uuid.uuid4().hex[:6]}.wav"


def _resolve_output_path(raw: Optional[str], prefix: str) -> Path:
    if raw is None or not str(raw).strip():
        return _default_render_path(prefix)
    s = str(raw).strip()
    if "\x00" in s:
        raise ValueError("Invalid output WAV path.")
    p = Path(s)
    if p.exists() and p.is_dir():
        raise ValueError(f"Output path is a directory: {raw}")
    return p


def _load_acestep_pipeline(model_path: Path):
    """Load and cache diffusers.AceStepPipeline on RTX/CUDA in bfloat16 (or CPU float32 fallback)."""
    # Free LLM/Demucs VRAM before loading 4B DiT if another model is occupying GPU memory.
    try:
        from ..producer_agent import release_llm_cache
        from .stem_separator import release_stem_models

        release_llm_cache()
        release_stem_models()
    except Exception:
        pass

    import torch
    from diffusers import AceStepPipeline

    key = str(model_path.resolve())
    with _PIPE_LOCK:
        if _CACHED_PIPE["path"] == key and _CACHED_PIPE["pipe"] is not None:
            return _CACHED_PIPE["pipe"]
        _CACHED_PIPE["path"] = None
        _CACHED_PIPE["pipe"] = None
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        gc.collect()

        use_cuda = torch.cuda.is_available()
        dtype = torch.bfloat16 if use_cuda else torch.float32
        pipe = AceStepPipeline.from_pretrained(key, dtype=dtype, local_files_only=True)
        if use_cuda:
            total_gb = torch.cuda.get_device_properties(0).total_memory / (1024**3)
            if total_gb >= 15.5:
                pipe = pipe.to("cuda")
            else:
                pipe.enable_model_cpu_offload()
        if hasattr(pipe, "vae") and hasattr(pipe.vae, "enable_tiling"):
            try:
                pipe.vae.enable_tiling()
            except Exception:
                pass
        _CACHED_PIPE["path"] = key
        _CACHED_PIPE["pipe"] = pipe
        return pipe


def _extract_audio_numpy(pipe_out: Any) -> tuple[np.ndarray, int]:
    """Convert diffusers AudioPipelineOutput into stereo float32 [T, 2] + sample rate."""
    sr = 48000
    audios = getattr(pipe_out, "audios", None)
    if audios is None:
        audios = pipe_out[0] if isinstance(pipe_out, (tuple, list)) else pipe_out
    if hasattr(pipe_out, "sampling_rate") and pipe_out.sampling_rate:
        sr = int(pipe_out.sampling_rate)
    if isinstance(audios, (list, tuple)):
        item = audios[0]
    else:
        item = audios
    if hasattr(item, "detach"):
        arr = item.detach().float().cpu().numpy()
    else:
        arr = np.asarray(item, dtype=np.float32)

    # Squeeze batch dimension if [1, C, T] or [1, T, C]
    while arr.ndim > 2:
        arr = arr[0]
    if arr.ndim == 1:
        stereo = np.stack([arr, arr], axis=1)
    elif arr.shape[0] <= 2 and arr.shape[1] > arr.shape[0]:
        stereo = arr.T
    else:
        stereo = arr
    if stereo.shape[1] == 1:
        stereo = np.concatenate([stereo, stereo], axis=1)
    elif stereo.shape[1] > 2:
        stereo = stereo[:, :2]
    stereo = np.nan_to_num(stereo, nan=0.0, posinf=0.0, neginf=0.0).astype(np.float32)
    peak = float(np.max(np.abs(stereo))) if stereo.size else 0.0
    target_peak = 10.0 ** (-1.0 / 20.0)  # -1.0 dBFS safe mastering headroom
    if peak > 1e-5:
        if peak > target_peak:
            stereo = stereo * (target_peak / peak)
        elif peak < 0.25:
            stereo = stereo * min(4.0, target_peak / peak)
    return stereo, sr


def _write_wav_atomic(out_path: Path, stereo: np.ndarray, sr: int) -> None:
    out_abs = out_path.resolve()
    out_abs.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".vb_gen_", suffix=".wav", dir=str(out_abs.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        sf.write(str(tmp_path), np.clip(stereo, -0.99, 0.99), sr, format="WAV", subtype="PCM_24")
        os.replace(str(tmp_path), str(out_abs))
    except BaseException:
        tmp_path.unlink(missing_ok=True)
        raise


def _load_stereo_tensor_48k(wav_path: Path):
    import torch
    import torchaudio

    data, sr = sf.read(str(wav_path), dtype="float32", always_2d=True)
    if data.shape[1] == 1:
        stereo = np.concatenate([data, data], axis=1)
    else:
        stereo = data[:, :2]
    t = torch.from_numpy(stereo.T.copy())  # [2, T]
    if sr != 48000:
        t = torchaudio.functional.resample(t, sr, 48000)
    return t, 48000


def _run_acestep_sync(
    model_path: Path,
    model_id: str,
    prompt: str,
    lyrics: str,
    duration_sec: float,
    tempo_bpm: float,
    musical_key: str,
    seed: Optional[int],
    output_path: Path,
    task_type: str,
    rec: Any,
    cancel_event: threading.Event,
    src_audio_tensor: Any = None,
    repaint_start: Optional[float] = None,
    repaint_end: Optional[float] = None,
    cover_strength: float = 1.0,
) -> Dict[str, Any]:
    import torch

    if not (model_path / "model_index.json").is_file():
        raise RuntimeError(
            f"Checkpoint at {model_path} is missing diffusers 'model_index.json'. "
            "Re-download 'acestep-v15-xl-turbo' (ACE-Step/acestep-v15-xl-turbo-diffusers) from AI Model Manager."
        )

    rec.stage = f"Loading {model_id} onto GPU"
    rec.progress = 0.08
    pipe = _load_acestep_pipeline(model_path)
    if cancel_event.is_set():
        raise _GenerationCancelled("Generation cancelled by user.")

    is_turbo = "turbo" in model_id.lower()
    steps = 8 if is_turbo else 28
    # Turbo distilled checkpoint works cleanly at guidance_scale=1.0 (or mild 2.0-3.0); SFT uses 7.0.
    guidance = 1.0 if is_turbo else 7.0
    effective_lyrics = lyrics.strip() if lyrics and lyrics.strip() else "[Instrumental]"

    gen = None
    actual_seed = seed if seed is not None else int(np.random.default_rng().integers(0, 2**31 - 1))
    device_str = "cuda" if torch.cuda.is_available() else "cpu"
    try:
        gen = torch.Generator(device=device_str).manual_seed(int(actual_seed))
    except Exception:
        gen = torch.Generator().manual_seed(int(actual_seed))

    def _on_step(_pipe: Any, step_idx: int, _ts: Any, cb_kwargs: dict) -> dict:
        if cancel_event.is_set():
            raise _GenerationCancelled("Generation cancelled by user.")
        frac = min(1.0, float(step_idx + 1) / float(max(1, steps)))
        rec.progress = round(0.15 + 0.72 * frac, 3)
        rec.stage = f"Diffusing audio (step {step_idx + 1}/{steps})"
        return cb_kwargs

    rec.stage = f"Synthesizing {duration_sec:.0f}s 48 kHz audio ({steps} steps)"
    rec.progress = 0.14

    call_kwargs: Dict[str, Any] = {
        "prompt": prompt,
        "lyrics": effective_lyrics,
        "audio_duration": float(duration_sec),
        "vocal_language": "en",
        "num_inference_steps": steps,
        "guidance_scale": guidance,
        "bpm": int(round(tempo_bpm)),
        "keyscale": musical_key,
        "task_type": task_type,
        "generator": gen,
        "output_type": "pt",
        "callback_on_step_end": _on_step,
    }
    if src_audio_tensor is not None:
        call_kwargs["src_audio"] = src_audio_tensor.unsqueeze(0) if src_audio_tensor.ndim == 2 else src_audio_tensor
    if repaint_start is not None:
        call_kwargs["repainting_start"] = float(repaint_start)
    if repaint_end is not None:
        call_kwargs["repainting_end"] = float(repaint_end)
    if task_type == "cover":
        call_kwargs["audio_cover_strength"] = float(cover_strength)

    with torch.inference_mode():
        out = pipe(**call_kwargs)

    if cancel_event.is_set():
        raise _GenerationCancelled("Generation cancelled by user.")

    rec.stage = "Decoding & saving 48 kHz 24-bit WAV"
    rec.progress = 0.92
    stereo, sr = _extract_audio_numpy(out)
    _write_wav_atomic(output_path, stereo, sr)

    if torch.cuda.is_available():
        torch.cuda.empty_cache()

    rec.stage = "Completed"
    rec.progress = 1.0
    return {
        "output_path": str(output_path),
        "sample_rate": sr,
        "frame_count": int(stereo.shape[0]),
        "duration_sec": round(float(stereo.shape[0]) / float(sr), 3),
        "model_id": model_id,
        "seed": int(actual_seed),
        "task_type": task_type,
        "backend": "diffusers_acestep",
        "device": device_str,
    }


def generate_sfx_with_acestep_sync(
    mgr: ModelManager,
    prompt: str,
    duration_sec: float,
    tempo_bpm: float,
    output_path: Path,
    seed: Optional[int] = None,
) -> Dict[str, Any]:
    """Generate a real neural SFX / beat / texture WAV via installed ACE-Step 1.5 XL Turbo."""
    entry = mgr.get_entry("acestep-v15-xl-turbo")
    if entry is None or not mgr.is_installed(entry.id):
        raise FileNotFoundError("acestep-v15-xl-turbo is not installed.")
    model_path = mgr.models_dir / entry.local_subdir

    class _DummyRec:
        stage = ""
        progress = 0.0

    res = _run_acestep_sync(
        model_path=model_path,
        model_id=entry.id,
        prompt=prompt,
        lyrics="[Instrumental]",
        duration_sec=max(4.0, min(30.0, float(duration_sec))),
        tempo_bpm=float(tempo_bpm),
        musical_key="A Minor",
        seed=seed,
        output_path=output_path,
        task_type="text2music",
        rec=_DummyRec(),
        cancel_event=threading.Event(),
    )
    return res


@dataclass
class SongGenerationRequest:
    model_id: str
    prompt: str
    lyrics: str = ""
    negative_prompt: str = ""
    duration_sec: int = 30
    tempo_bpm: float = 120.0
    musical_key: str = "C Minor"
    seed: Optional[int] = None
    output_path: Optional[str] = None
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

    out_path = _resolve_output_path(req.output_path, f"ai_song_{entry.id}")
    tags, singable_lyrics = parse_performance_tags(req.lyrics)
    model_path: Path = mgr.models_dir / entry.local_subdir
    full_prompt = clean_prompt
    if tags:
        full_prompt = f"{clean_prompt}, {', '.join(tags[:6])}"
    clean_key = (req.musical_key or "C Minor").strip()
    cancel_event = threading.Event()

    async def _run(rec) -> dict:
        rec.stage = f"Loading {entry.id} runtime"
        rec.progress = 0.05
        if entry.family == "ACE-Step 1.5":
            try:
                return await asyncio.to_thread(
                    _run_acestep_sync,
                    model_path=model_path,
                    model_id=entry.id,
                    prompt=full_prompt,
                    lyrics=req.lyrics or "",
                    duration_sec=float(req.duration_sec),
                    tempo_bpm=tempo,
                    musical_key=clean_key,
                    seed=req.seed,
                    output_path=out_path,
                    task_type="text2music",
                    rec=rec,
                    cancel_event=cancel_event,
                )
            except _GenerationCancelled:
                raise asyncio.CancelledError("Generation cancelled by user.")
        raise RuntimeError(
            f"Native local inference adapter is wired for ACE-Step 1.5 (diffusers AceStepPipeline). "
            f"Family '{entry.family}' requires its standalone upstream runtime package."
        )

    rec = jobs.submit(f"generate:{entry.id}", _run, on_cancel=cancel_event.set)
    return {
        "accepted": True,
        "status": "queued",
        "job_id": rec.id,
        "output_path": str(out_path),
        "performance_tags": tags,
        "singable_lyrics": singable_lyrics,
        "params": {
            "prompt": clean_prompt,
            "negative_prompt": (req.negative_prompt or "").strip(),
            "duration_sec": req.duration_sec,
            "tempo_bpm": tempo,
            "musical_key": clean_key,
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
    output_path: Optional[str] = None,
    acknowledge_non_commercial: bool = False,
    extra: Optional[dict] = None,
) -> dict:
    src_path, src_dur = _validate_source_wav(source_wav_path)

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

    out_path = _resolve_output_path(output_path, f"ai_{task_kind}")
    tags, singable = parse_performance_tags(lyrics)
    model_path = mgr.models_dir / entry.local_subdir
    task_params = dict(extra or {})
    clean_prompt = (prompt or "").strip() or "high fidelity polished music production matching source vibe"
    task_params["prompt"] = clean_prompt
    cancel_event = threading.Event()

    async def _run(rec) -> dict:
        if entry.family != "ACE-Step 1.5":
            raise RuntimeError(
                f"Audio-conditioned '{task_kind}' is wired natively for ACE-Step 1.5; "
                f"select 'acestep-v15-xl-turbo'."
            )

        def _exec() -> Dict[str, Any]:
            import torch

            src_t, sr = _load_stereo_tensor_48k(src_path)
            if task_kind == "cover_remix":
                return _run_acestep_sync(
                    model_path=model_path,
                    model_id=entry.id,
                    prompt=clean_prompt,
                    lyrics=lyrics or "",
                    duration_sec=max(5.0, min(600.0, src_dur)),
                    tempo_bpm=120.0,
                    musical_key="C Minor",
                    seed=None,
                    output_path=out_path,
                    task_type="cover",
                    rec=rec,
                    cancel_event=cancel_event,
                    src_audio_tensor=src_t,
                    cover_strength=float(task_params.get("style_strength", 0.65)),
                )
            if task_kind == "inpaint":
                return _run_acestep_sync(
                    model_path=model_path,
                    model_id=entry.id,
                    prompt=clean_prompt,
                    lyrics=lyrics or "",
                    duration_sec=max(5.0, min(600.0, src_dur)),
                    tempo_bpm=120.0,
                    musical_key="C Minor",
                    seed=None,
                    output_path=out_path,
                    task_type="repaint",
                    rec=rec,
                    cancel_event=cancel_event,
                    src_audio_tensor=src_t,
                    repaint_start=float(task_params["start_sec"]),
                    repaint_end=float(task_params["end_sec"]),
                )
            # extend (append / prepend via zero-padded repaint window)
            ext_sec = float(task_params.get("duration_sec", 15))
            pad_frames = int(round(ext_sec * sr))
            zeros = torch.zeros((2, pad_frames), dtype=src_t.dtype)
            direction = str(task_params.get("direction", "append"))
            if direction == "prepend":
                combined = torch.cat([zeros, src_t], dim=1)
                r_start, r_end = 0.0, ext_sec
            else:
                combined = torch.cat([src_t, zeros], dim=1)
                r_start, r_end = src_dur, src_dur + ext_sec
            return _run_acestep_sync(
                model_path=model_path,
                model_id=entry.id,
                prompt=clean_prompt,
                lyrics=lyrics or "",
                duration_sec=max(5.0, min(600.0, float(combined.shape[1]) / float(sr))),
                tempo_bpm=120.0,
                musical_key="C Minor",
                seed=None,
                output_path=out_path,
                task_type="repaint",
                rec=rec,
                cancel_event=cancel_event,
                src_audio_tensor=combined,
                repaint_start=r_start,
                repaint_end=r_end,
            )

        try:
            return await asyncio.to_thread(_exec)
        except _GenerationCancelled:
            raise asyncio.CancelledError(f"{task_kind} cancelled by user.")

    rec = jobs.submit(f"{task_kind}:{entry.id}", _run, on_cancel=cancel_event.set)
    return {
        "accepted": True,
        "status": "queued",
        "job_id": rec.id,
        "output_path": str(out_path),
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
    output_path: Optional[str] = None,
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
        output_path=output_path,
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
    output_path: Optional[str] = None,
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
        output_path=output_path,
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
    output_path: Optional[str] = None,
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
        output_path=output_path,
        acknowledge_non_commercial=acknowledge_non_commercial,
        extra={"style_strength": strength},
    )
