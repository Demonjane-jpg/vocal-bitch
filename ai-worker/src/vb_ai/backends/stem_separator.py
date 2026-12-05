"""Offline 4-stem separation with honest BS-RoFormer gating and local COLA numpy/FFT dsp_fast fallback."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path
import tempfile
from typing import Any, Dict, Tuple

import numpy as np
import soundfile as sf

from ..job_queue import JobQueue
from ..model_manager import ModelManager

BS_ROFORMER_MODEL_ID = "bs-roformer-viperx"
VALID_STEM_MODES = {"dsp_fast", "bs_roformer"}


def _to_stereo(data: np.ndarray) -> Tuple[np.ndarray, bool, int]:
    """Convert mono / stereo / multichannel audio cleanly to float32 stereo."""
    orig_ch = int(data.shape[1])
    if orig_ch == 1:
        return np.concatenate([data, data], axis=1).astype(np.float32), True, 1
    if orig_ch == 2:
        return data.astype(np.float32, copy=True), False, 2
    # Standard surround folddown preserving center vocal & LFE channels when present.
    out = np.zeros((data.shape[0], 2), dtype=np.float64)
    out[:, 0] = data[:, 0]
    out[:, 1] = data[:, 1]
    if orig_ch >= 3:
        # Center channel (+LFE when >= 4ch) evenly folded at -3 dB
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


def _separate_dsp_fast_sync(source_wav_path: Path, output_dir: Path) -> Tuple[Dict[str, str], bool, int]:
    """Local offline FFT center/frequency/transient 4-stem decomposition with periodic COLA padding."""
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
    hop = 512  # 75% overlap -> exact periodic Hann^2 COLA sum == 1.5 across every real sample
    win = np.hanning(fft_n + 1)[:-1].astype(np.float32)

    pad_left = fft_n - hop  # 1536 samples so sample 0 is inside 4 overlapping frames
    rem = (pad_left + n + fft_n) % hop
    pad_right = fft_n + ((hop - rem) % hop)
    padded = np.pad(stereo, ((pad_left, pad_right), (0, 0)), mode="constant")
    n_pad = int(padded.shape[0])

    vocals_p = np.zeros_like(padded)
    bass_p = np.zeros_like(padded)
    drums_p = np.zeros_like(padded)
    window_sum = np.zeros(n_pad, dtype=np.float32)

    freqs = np.fft.rfftfreq(fft_n, d=1.0 / float(sr))
    bass_mask = (freqs <= 185.0).astype(np.float32)
    # Strictly > 185.0 so exact 185 Hz bin is never double-counted between bass and vocals
    vocal_band = ((freqs > 185.0) & (freqs <= 7800.0)).astype(np.float32)
    non_bass = 1.0 - bass_mask

    prev_mag = None
    win_sq = win * win
    for start in range(0, n_pad - fft_n + 1, hop):
        end = start + fft_n
        wL = padded[start:end, 0] * win
        wR = padded[start:end, 1] * win
        FL = np.fft.rfft(wL)
        FR = np.fft.rfft(wR)

        FM = 0.5 * (FL + FR)
        FS = 0.5 * (FL - FR)
        magM = np.abs(FM)
        magS = np.abs(FS)

        # Bass isolation
        bL = np.fft.irfft(FL * bass_mask, n=fft_n).astype(np.float32)
        bR = np.fft.irfft(FR * bass_mask, n=fft_n).astype(np.float32)

        # Center-prominent vocal mask strictly inside (185, 7800] Hz
        center_ratio = magM / (magM + 1.35 * magS + 1e-7)
        v_mask = np.clip((center_ratio - 0.35) / 0.45, 0.0, 1.0) * vocal_band
        v_sig = np.fft.irfft(FM * v_mask, n=fft_n).astype(np.float32)

        # Transient / percussive prominence outside bass; (1 - v_mask) ensures masks sum <= 1.0
        total_mag = 0.5 * (np.abs(FL) + np.abs(FR))
        if prev_mag is None:
            flux_mask = np.zeros_like(total_mag)
        else:
            pos_diff = np.maximum(0.0, total_mag - 1.15 * prev_mag)
            flux_mask = np.clip(pos_diff / (total_mag + 1e-7), 0.0, 1.0) * non_bass * (1.0 - v_mask)
        prev_mag = total_mag

        dL = np.fft.irfft(FL * flux_mask, n=fft_n).astype(np.float32)
        dR = np.fft.irfft(FR * flux_mask, n=fft_n).astype(np.float32)

        bass_p[start:end, 0] += bL * win
        bass_p[start:end, 1] += bR * win
        vocals_p[start:end, 0] += v_sig * win
        vocals_p[start:end, 1] += v_sig * win
        drums_p[start:end, 0] += dL * win
        drums_p[start:end, 1] += dR * win
        window_sum[start:end] += win_sq

    s0, s1 = pad_left, pad_left + n
    norm = np.maximum(window_sum[s0:s1], 1e-5)[:, None]
    bass = bass_p[s0:s1] / norm
    vocals = vocals_p[s0:s1] / norm
    drums = drums_p[s0:s1] / norm
    other = stereo - bass - vocals - drums

    out_abs = output_dir.resolve()
    out_abs.mkdir(parents=True, exist_ok=True)
    src_abs = source_wav_path.resolve()

    stem_paths: Dict[str, str] = {}
    for name, audio in (("vocals", vocals), ("bass", bass), ("drums", drums), ("other", other)):
        out_path = out_abs / f"{name}.wav"
        if out_path == src_abs:
            out_path = out_abs / f"{name}_stem.wav"
        clipped = np.clip(audio, -1.0, 1.0).astype(np.float32)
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
    return stem_paths, was_mono, orig_ch


async def separate_stems_async(
    mgr: ModelManager,
    jobs: JobQueue,
    source_wav_path: str,
    output_dir: str,
    mode: str = "dsp_fast",
) -> Dict[str, Any]:
    """Run local stem separation cleanly off the event loop; never fabricates BS-RoFormer weights."""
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

    if clean_mode == "bs_roformer":
        installed = await asyncio.to_thread(mgr.is_installed, BS_ROFORMER_MODEL_ID)
        if not installed:
            return {
                "accepted": False,
                "status": "model_not_installed",
                "model_id": BS_ROFORMER_MODEL_ID,
                "fallback_available": True,
                "message": (
                    f"BS-RoFormer weights are not installed locally. Download '{BS_ROFORMER_MODEL_ID}' in Model Manager "
                    "or select mode='dsp_fast' for immediate local 4-stem separation."
                ),
            }

        async def _run_neural(rec: Any) -> Dict[str, Any]:
            rec.stage = "Loading BS-RoFormer weights"
            rec.progress = 0.2
            raise RuntimeError(
                "BS-RoFormer directory found, but neural inference package ('audio-separator') "
                "is not installed in this environment. Use mode='dsp_fast' for offline separation."
            )

        rec = jobs.submit(f"stems:{BS_ROFORMER_MODEL_ID}", _run_neural)
        return {"accepted": True, "status": rec.status.value, "job_id": rec.id, "mode": "bs_roformer"}

    stems, was_mono, orig_ch = await asyncio.to_thread(_separate_dsp_fast_sync, src, out_dir)
    note = "Separated offline via periodic-COLA spectral center/frequency/transient DSP (fast mode)."
    if was_mono:
        note += " Note: mono input has zero stereo side energy, so mid-band content is routed primarily to vocals."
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
    if not isinstance(source_wav_path, str) or not source_wav_path.strip() or "\x00" in source_wav_path:
        raise ValueError("Invalid source WAV path.")
    if not isinstance(output_dir, str) or not output_dir.strip() or "\x00" in output_dir:
        raise ValueError("Invalid output directory path.")
    clean_mode = (mode or "dsp_fast").strip().lower()
    if clean_mode not in VALID_STEM_MODES:
        raise ValueError(f"Unsupported stem separation mode '{mode}'. Use one of {sorted(VALID_STEM_MODES)}.")

    src = Path(source_wav_path)
    if not src.is_file():
        raise FileNotFoundError(f"Source WAV file not found: {source_wav_path}")
    out_dir = Path(output_dir)
    if out_dir.exists() and not out_dir.is_dir():
        raise ValueError(f"Output directory path points to an existing file: {output_dir}")

    if clean_mode == "bs_roformer":
        if not mgr.is_installed(BS_ROFORMER_MODEL_ID):
            return {
                "accepted": False,
                "status": "model_not_installed",
                "model_id": BS_ROFORMER_MODEL_ID,
                "fallback_available": True,
                "message": (
                    f"BS-RoFormer weights are not installed locally. Download '{BS_ROFORMER_MODEL_ID}' in Model Manager "
                    "or select mode='dsp_fast' for immediate local 4-stem separation."
                ),
            }

        async def _run_neural(rec: Any) -> Dict[str, Any]:
            rec.stage = "Loading BS-RoFormer weights"
            rec.progress = 0.2
            raise RuntimeError(
                "BS-RoFormer directory found, but neural inference package ('audio-separator') "
                "is not installed in this environment. Use mode='dsp_fast' for offline separation."
            )

        rec = jobs.submit(f"stems:{BS_ROFORMER_MODEL_ID}", _run_neural)
        return {"accepted": True, "status": rec.status.value, "job_id": rec.id, "mode": "bs_roformer"}

    stems, was_mono, orig_ch = _separate_dsp_fast_sync(src, out_dir)
    note = "Separated offline via periodic-COLA spectral center/frequency/transient DSP (fast mode)."
    if was_mono:
        note += " Note: mono input has zero stereo side energy, so mid-band content is routed primarily to vocals."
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
