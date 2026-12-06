"""Offline 4-stem separation: GPU Hybrid Demucs (torchaudio), BS-RoFormer, and smooth HPSS dsp_fast."""

from __future__ import annotations

import asyncio
import gc
import os
from pathlib import Path
import tempfile
import threading
from typing import Any, Dict, Tuple

import numpy as np
import soundfile as sf

from ..job_queue import JobQueue
from ..model_manager import ModelManager

BS_ROFORMER_MODEL_ID = "bs-roformer-viperx"
HDEMUCS_MODEL_ID = "hdemucs-high"
VALID_STEM_MODES = {"dsp_fast", "hdemucs", "bs_roformer"}

_DEMUCS_LOCK = threading.Lock()
_CACHED_DEMUCS: Dict[str, Any] = {}


def release_stem_models() -> None:
    """Free cached GPU stem separator when switching to heavy song/LLM models."""
    with _DEMUCS_LOCK:
        _CACHED_DEMUCS.clear()
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass
    gc.collect()


def _to_stereo(data: np.ndarray) -> Tuple[np.ndarray, bool, int]:
    """Convert mono / stereo / multichannel audio cleanly to float32 stereo."""
    orig_ch = int(data.shape[1])
    if orig_ch == 1:
        return np.concatenate([data, data], axis=1).astype(np.float32), True, 1
    if orig_ch == 2:
        return data.astype(np.float32, copy=True), False, 2
    out = np.zeros((data.shape[0], 2), dtype=np.float64)
    out[:, 0] = data[:, 0]
    out[:, 1] = data[:, 1]
    if orig_ch >= 3:
        center = data[:, 2] * 0.70710678
        out[:, 0] += center
        out[:, 1] += center
    if orig_ch >= 4:
        lfe = data[:, 3] * 0.5
        out[:, 0] += lfe
        out[:, 1] += lfe
    for ch in range(4, orig_ch):
        if ch % 2 == 0:
            out[:, 0] += data[:, ch] * 0.70710678
        else:
            out[:, 1] += data[:, ch] * 0.70710678
    peak = float(np.max(np.abs(out)))
    if peak > 1.0:
        out /= peak
    return out.astype(np.float32), False, orig_ch


def _write_stems_atomic(
    stems_map: Dict[str, np.ndarray],
    sr: int,
    source_wav_path: Path,
    output_dir: Path,
) -> Dict[str, str]:
    out_abs = output_dir.resolve()
    out_abs.mkdir(parents=True, exist_ok=True)
    src_abs = source_wav_path.resolve()
    stem_paths: Dict[str, str] = {}
    for name in ("vocals", "bass", "drums", "other"):
        audio = stems_map[name]
        out_path = out_abs / f"{name}.wav"
        if out_path == src_abs:
            out_path = out_abs / f"{name}_stem.wav"
        clipped = np.clip(np.nan_to_num(audio, nan=0.0, posinf=1.0, neginf=-1.0), -1.0, 1.0).astype(np.float32)
        fd, tmp_name = tempfile.mkstemp(prefix=f".vb_{name}_", suffix=".wav", dir=str(out_abs))
        os.close(fd)
        tmp_path = Path(tmp_name)
        try:
            sf.write(str(tmp_path), clipped, sr, format="WAV", subtype="PCM_24")
            os.replace(str(tmp_path), str(out_path))
        except sf.SoundFileError as exc:
            tmp_path.unlink(missing_ok=True)
            raise ValueError(f"Failed writing stem '{name}': {exc}") from exc
        except BaseException:
            tmp_path.unlink(missing_ok=True)
            raise
        stem_paths[name] = str(out_path)
    return stem_paths


def _separate_hdemucs_sync(
    source_wav_path: Path,
    output_dir: Path,
    model_dir: Path,
) -> Tuple[Dict[str, str], bool, int, str]:
    """Run real GPU/CPU Hybrid Demucs (torchaudio HDEMUCS_HIGH_MUSDB_PLUS) with overlap-add chunking."""
    try:
        data, sr = sf.read(str(source_wav_path), dtype="float32", always_2d=True)
    except sf.SoundFileError as exc:
        raise ValueError(f"Invalid or unsupported audio file: {exc}") from exc

    if data.size == 0 or sr <= 0:
        raise ValueError("Input WAV file contains no audio samples.")
    if not np.all(np.isfinite(data)):
        raise ValueError("Input WAV file contains NaN or Inf samples.")

    stereo, was_mono, orig_ch = _to_stereo(data)
    orig_n = int(stereo.shape[0])

    import torch
    import torchaudio

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    key = f"{model_dir.resolve()}:{device.type}"
    with _DEMUCS_LOCK:
        cached = _CACHED_DEMUCS.get(key)
        if cached is None:
            prev_hub = torch.hub.get_dir()
            try:
                torch.hub.set_dir(str(model_dir))
                bundle = torchaudio.pipelines.HDEMUCS_HIGH_MUSDB_PLUS
                model = bundle.get_model().to(device).eval()
                sources_order = list(model.sources)  # ['drums', 'bass', 'other', 'vocals']
                model_sr = int(bundle.sample_rate)  # 44100
            finally:
                torch.hub.set_dir(prev_hub)
            _CACHED_DEMUCS.clear()
            cached = {"model": model, "sources": sources_order, "sr": model_sr}
            _CACHED_DEMUCS[key] = cached

    model = cached["model"]
    sources_order = cached["sources"]
    model_sr = cached["sr"]

    mix = torch.from_numpy(stereo.T.copy())  # [2, T]
    if sr != model_sr:
        mix = torchaudio.functional.resample(mix, sr, model_sr)

    ref = mix.mean(dim=0)
    ref_mean = ref.mean()
    ref_std = ref.std().clamp(min=1e-5)
    norm_mix = (mix - ref_mean) / ref_std

    total_t = int(norm_mix.shape[1])
    seg_len = int(model_sr * 10.0)
    overlap = int(model_sr * 0.8)
    step = max(1, seg_len - overlap)
    num_sources = len(sources_order)

    out_acc = torch.zeros((num_sources, 2, total_t), dtype=torch.float32)
    weight_acc = torch.zeros((total_t,), dtype=torch.float32)

    fade_ramp = torch.linspace(0.0, 1.0, overlap, dtype=torch.float32)
    with torch.inference_mode():
        for start in range(0, total_t, step):
            end = min(total_t, start + seg_len)
            chunk = norm_mix[:, start:end]
            valid_len = int(chunk.shape[1])
            # Pad short chunks (e.g., < 1s clips) cleanly so Demucs convolutions always succeed.
            min_len = max(model_sr, 44100)
            if valid_len < min_len:
                chunk = torch.nn.functional.pad(chunk, (0, min_len - valid_len))
            inp = chunk.unsqueeze(0).to(device)
            est = model(inp)[0, :, :, :valid_len].detach().cpu()

            w = torch.ones((valid_len,), dtype=torch.float32)
            if start > 0 and overlap < valid_len:
                w[:overlap] = fade_ramp
            if end < total_t and overlap < valid_len:
                w[-overlap:] = torch.flip(fade_ramp, dims=[0])
            out_acc[:, :, start:end] += est * w[None, None, :]
            weight_acc[start:end] += w
            if end >= total_t:
                break

    out_acc /= weight_acc.clamp(min=1e-5)[None, None, :]
    out_acc = out_acc * ref_std + ref_mean * 0.25  # Keep DC neutral

    stems_np: Dict[str, np.ndarray] = {}
    for idx, sname in enumerate(sources_order):
        t_audio = out_acc[idx]  # [2, T]
        if sr != model_sr:
            t_audio = torchaudio.functional.resample(t_audio, model_sr, sr)
        arr = t_audio.numpy().T  # [T, 2]
        if arr.shape[0] > orig_n:
            arr = arr[:orig_n]
        elif arr.shape[0] < orig_n:
            arr = np.pad(arr, ((0, orig_n - arr.shape[0]), (0, 0)))
        stems_np[sname] = arr.astype(np.float32)

    if device.type == "cuda":
        torch.cuda.empty_cache()

    stem_paths = _write_stems_atomic(stems_np, sr, source_wav_path, output_dir)
    return stem_paths, was_mono, orig_ch, device.type


def _separate_dsp_fast_sync(source_wav_path: Path, output_dir: Path) -> Tuple[Dict[str, str], bool, int]:
    """Local offline FFT center/frequency/HPSS 4-stem decomposition with smooth sigmoid crossovers."""
    try:
        data, sr = sf.read(str(source_wav_path), dtype="float32", always_2d=True)
    except sf.SoundFileError as exc:
        raise ValueError(f"Invalid or unsupported audio file: {exc}") from exc

    if data.size == 0 or sr <= 0:
        raise ValueError("Input WAV file contains no audio samples.")
    if not np.all(np.isfinite(data)):
        raise ValueError("Input WAV file contains NaN or Inf samples.")

    stereo, was_mono, orig_ch = _to_stereo(data)
    n = int(stereo.shape[0])

    fft_n = 2048
    hop = 512
    win = np.hanning(fft_n + 1)[:-1].astype(np.float32)

    pad_left = fft_n - hop
    rem = (pad_left + n + fft_n) % hop
    pad_right = fft_n + ((hop - rem) % hop)
    padded = np.pad(stereo, ((pad_left, pad_right), (0, 0)), mode="constant")
    n_pad = int(padded.shape[0])

    # Smooth cosine/sigmoid band crossovers (eliminates harsh brickwall ringing & exp overflow!).
    freqs = np.fft.rfftfreq(fft_n, d=1.0 / float(sr)).astype(np.float64)
    bass_mask = (1.0 / (1.0 + np.exp(np.clip((freqs - 175.0) / 28.0, -50.0, 50.0)))).astype(np.float32)
    non_bass = 1.0 - bass_mask
    vox_lo = (1.0 / (1.0 + np.exp(np.clip(-(freqs - 190.0) / 32.0, -50.0, 50.0)))).astype(np.float32)
    vox_hi = (1.0 / (1.0 + np.exp(np.clip((freqs - 8200.0) / 650.0, -50.0, 50.0)))).astype(np.float32)
    vocal_band = vox_lo * vox_hi * non_bass

    # Build full STFT for clean HPSS (Harmonic-Percussive median filtering) when scipy is available.
    starts = list(range(0, n_pad - fft_n + 1, hop))
    num_frames = len(starts)
    num_bins = fft_n // 2 + 1
    FL_all = np.empty((num_frames, num_bins), dtype=np.complex64)
    FR_all = np.empty((num_frames, num_bins), dtype=np.complex64)
    for fi, st in enumerate(starts):
        en = st + fft_n
        FL_all[fi] = np.fft.rfft(padded[st:en, 0] * win)
        FR_all[fi] = np.fft.rfft(padded[st:en, 1] * win)

    FM_all = 0.5 * (FL_all + FR_all)
    FS_all = 0.5 * (FL_all - FR_all)
    magM = np.abs(FM_all)
    magS = np.abs(FS_all)
    total_mag = 0.5 * (np.abs(FL_all) + np.abs(FR_all))

    try:
        from scipy.ndimage import median_filter

        harm = median_filter(total_mag, size=(11, 1))
        perc = median_filter(total_mag, size=(1, 11))
        perc_ratio = (perc * perc) / (harm * harm + perc * perc + 1e-10)
    except Exception:
        prev = np.vstack([total_mag[:1], total_mag[:-1]])
        perc_ratio = np.clip((total_mag - 1.15 * prev) / (total_mag + 1e-7), 0.0, 1.0)

    # Center-prominent soft Wiener vocal mask weighted toward harmonic energy (keeps snare out of vocals!).
    center_ratio = (magM * magM) / (magM * magM + 1.5 * magS * magS + 1e-10)
    v_mask = np.clip((center_ratio - 0.38) / 0.44, 0.0, 1.0) * (1.0 - 0.65 * perc_ratio) * vocal_band[None, :]
    d_mask = np.clip((perc_ratio - 0.35) / 0.45, 0.0, 1.0) * non_bass[None, :] * (1.0 - v_mask)

    vocals_p = np.zeros_like(padded)
    bass_p = np.zeros_like(padded)
    drums_p = np.zeros_like(padded)
    window_sum = np.zeros(n_pad, dtype=np.float32)
    win_sq = win * win

    for fi, st in enumerate(starts):
        en = st + fft_n
        bL = np.fft.irfft(FL_all[fi] * bass_mask, n=fft_n).astype(np.float32)
        bR = np.fft.irfft(FR_all[fi] * bass_mask, n=fft_n).astype(np.float32)
        v_sig = np.fft.irfft(FM_all[fi] * v_mask[fi], n=fft_n).astype(np.float32)
        dL = np.fft.irfft(FL_all[fi] * d_mask[fi], n=fft_n).astype(np.float32)
        dR = np.fft.irfft(FR_all[fi] * d_mask[fi], n=fft_n).astype(np.float32)
        bass_p[st:en, 0] += bL * win
        bass_p[st:en, 1] += bR * win
        vocals_p[st:en, 0] += v_sig * win
        vocals_p[st:en, 1] += v_sig * win
        drums_p[st:en, 0] += dL * win
        drums_p[st:en, 1] += dR * win
        window_sum[st:en] += win_sq

    s0, s1 = pad_left, pad_left + n
    norm = np.maximum(window_sum[s0:s1], 1e-5)[:, None]
    bass = bass_p[s0:s1] / norm
    vocals = vocals_p[s0:s1] / norm
    drums = drums_p[s0:s1] / norm
    other = stereo - bass - vocals - drums

    stem_paths = _write_stems_atomic(
        {"vocals": vocals, "bass": bass, "drums": drums, "other": other},
        sr,
        source_wav_path,
        output_dir,
    )
    return stem_paths, was_mono, orig_ch


async def separate_stems_async(
    mgr: ModelManager,
    jobs: JobQueue,
    source_wav_path: str,
    output_dir: str,
    mode: str = "dsp_fast",
) -> Dict[str, Any]:
    """Run local stem separation cleanly off the event loop with honest model gating."""
    if not isinstance(source_wav_path, str) or not source_wav_path.strip() or "\x00" in source_wav_path:
        raise ValueError("Invalid source WAV path.")
    if not isinstance(output_dir, str) or not output_dir.strip() or "\x00" in output_dir:
        raise ValueError("Invalid output directory path.")

    clean_mode = (mode or "dsp_fast").strip().lower()
    if clean_mode not in VALID_STEM_MODES:
        raise ValueError(f"Unsupported stem separation mode '{mode}'. Use one of {sorted(VALID_STEM_MODES)}.")

    src = Path(source_wav_path)
    if not await asyncio.to_thread(src.is_file):
        raise FileNotFoundError(f"Source WAV file not found: {source_wav_path}")

    out_dir = Path(output_dir)
    if await asyncio.to_thread(lambda: out_dir.exists() and not out_dir.is_dir()):
        raise ValueError(f"Output directory path points to an existing file: {output_dir}")

    if clean_mode == "hdemucs":
        installed = await asyncio.to_thread(mgr.is_installed, HDEMUCS_MODEL_ID)
        if not installed:
            return {
                "accepted": False,
                "status": "model_not_installed",
                "model_id": HDEMUCS_MODEL_ID,
                "fallback_available": True,
                "message": (
                    f"Hybrid Demucs neural weights ('{HDEMUCS_MODEL_ID}', 319 MB) are not installed locally. "
                    "Download in AI Model Manager or select mode='dsp_fast' for offline separation."
                ),
            }
        entry = mgr.get_entry(HDEMUCS_MODEL_ID)
        model_dir = mgr.models_dir / entry.local_subdir  # type: ignore[union-attr]
        stems, was_mono, orig_ch, dev_type = await asyncio.to_thread(
            _separate_hdemucs_sync, src, out_dir, model_dir
        )
        note = f"Separated via Hybrid Demucs neural 4-stem model ({dev_type.upper()})."
        if was_mono:
            note += " Mono input was promoted to stereo for separation."
        elif orig_ch > 2:
            note += f" {orig_ch}-channel input was folded down to stereo."
        return {
            "accepted": True,
            "status": "completed",
            "mode": "hdemucs",
            "device": dev_type,
            "note": note,
            "mono_input": was_mono,
            "stems": stems,
        }

    if clean_mode == "bs_roformer":
        installed = await asyncio.to_thread(mgr.is_installed, BS_ROFORMER_MODEL_ID)
        if not installed:
            return {
                "accepted": False,
                "status": "model_not_installed",
                "model_id": BS_ROFORMER_MODEL_ID,
                "fallback_available": True,
                "message": (
                    f"BS-RoFormer weights are not installed locally. Use mode='hdemucs' (Hybrid Demucs GPU) "
                    "or download 'bs-roformer-viperx' in Model Manager."
                ),
            }

        async def _run_roformer(rec: Any) -> Dict[str, Any]:
            rec.stage = "Loading BS-RoFormer (audio-separator)"
            rec.progress = 0.15
            try:
                from audio_separator.separator import Separator  # type: ignore
            except ImportError as exc:
                raise RuntimeError(
                    "BS-RoFormer weights found, but optional package 'audio-separator' is not installed. "
                    "Use mode='hdemucs' for built-in GPU Hybrid Demucs neural separation."
                ) from exc

            model_dir = mgr.models_dir / mgr.get_entry(BS_ROFORMER_MODEL_ID).local_subdir  # type: ignore[union-attr]

            def _exec() -> Dict[str, str]:
                out_dir.mkdir(parents=True, exist_ok=True)
                sep = Separator(model_file_dir=str(model_dir), output_dir=str(out_dir), output_format="WAV")
                ckpts = list(model_dir.glob("*.ckpt")) + list(model_dir.glob("*.onnx"))
                if not ckpts:
                    raise RuntimeError(f"No .ckpt or .onnx checkpoint found inside {model_dir}.")
                sep.load_model(model_filename=ckpts[0].name)
                files = sep.separate(str(src))
                mapped: Dict[str, str] = {}
                for f in files:
                    fp = Path(f)
                    if not fp.is_absolute():
                        fp = out_dir / fp
                    low = fp.name.lower()
                    if "vocal" in low:
                        mapped["vocals"] = str(fp)
                    elif "instr" in low or "other" in low:
                        mapped["other"] = str(fp)
                    else:
                        mapped[fp.stem] = str(fp)
                return mapped

            rec.stage = "Running BS-RoFormer inference"
            rec.progress = 0.5
            stems = await asyncio.to_thread(_exec)
            rec.progress = 1.0
            rec.stage = "Completed"
            return {"mode": "bs_roformer", "stems": stems}

        rec = jobs.submit(f"stems:{BS_ROFORMER_MODEL_ID}", _run_roformer)
        return {"accepted": True, "status": rec.status.value, "job_id": rec.id, "mode": "bs_roformer"}

    stems, was_mono, orig_ch = await asyncio.to_thread(_separate_dsp_fast_sync, src, out_dir)
    note = "Separated offline via HPSS harmonic-percussive & smooth crossover DSP (fast mode)."
    if was_mono:
        note += " Note: mono input has zero stereo side energy; use 'hdemucs' for neural vocal separation."
    elif orig_ch > 2:
        note += f" Note: {orig_ch}-channel input was folded down to stereo prior to separation."
    return {
        "accepted": True,
        "status": "completed",
        "mode": "dsp_fast",
        "note": note,
        "mono_input": was_mono,
        "stems": stems,
    }


def separate_stems(
    mgr: ModelManager,
    jobs: JobQueue,
    source_wav_path: str,
    output_dir: str,
    mode: str = "dsp_fast",
) -> Dict[str, Any]:
    """Synchronous compatibility wrapper around stem separation."""
    return asyncio.run(separate_stems_async(mgr, jobs, source_wav_path, output_dir, mode=mode))
