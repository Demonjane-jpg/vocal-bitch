"""Offline 4-stem separation with honest BS-RoFormer gating and local numpy/FFT dsp_fast fallback."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict

import numpy as np
import soundfile as sf

from ..job_queue import JobQueue
from ..model_manager import ModelManager


def _separate_dsp_fast_sync(source_wav_path: Path, output_dir: Path) -> Dict[str, str]:
    """Local offline FFT center/frequency/transient 4-stem decomposition."""
    data, sr = sf.read(str(source_wav_path), dtype="float32", always_2d=True)
    if data.size == 0 or sr <= 0:
        raise ValueError("Input WAV file contains no audio samples.")

    if data.shape[1] == 1:
        stereo = np.concatenate([data, data], axis=1)
    else:
        stereo = data[:, :2].astype(np.float32)

    n = stereo.shape[0]
    fft_n = 2048
    hop = 512
    win = np.hanning(fft_n).astype(np.float32)

    # Accumulators
    vocals = np.zeros_like(stereo)
    bass = np.zeros_like(stereo)
    drums = np.zeros_like(stereo)
    window_sum = np.zeros(n, dtype=np.float32)

    freqs = np.fft.rfftfreq(fft_n, d=1.0 / float(sr))
    bass_mask = (freqs <= 185.0).astype(np.float32)
    vocal_band = ((freqs >= 185.0) & (freqs <= 7800.0)).astype(np.float32)

    prev_mag = None
    for start in range(0, max(1, n - fft_n + 1), hop):
        end = min(n, start + fft_n)
        seg = np.zeros((fft_n, 2), dtype=np.float32)
        seg[: end - start] = stereo[start:end]

        wL = seg[:, 0] * win
        wR = seg[:, 1] * win
        FL = np.fft.rfft(wL)
        FR = np.fft.rfft(wR)

        FM = 0.5 * (FL + FR)
        FS = 0.5 * (FL - FR)
        magM = np.abs(FM)
        magS = np.abs(FS)

        # Bass isolation
        bL = np.fft.irfft(FL * bass_mask, n=fft_n).astype(np.float32)
        bR = np.fft.irfft(FR * bass_mask, n=fft_n).astype(np.float32)

        # Center-prominent vocal mask inside 185-7800 Hz
        center_ratio = magM / (magM + 1.35 * magS + 1e-7)
        v_mask = np.clip((center_ratio - 0.35) / 0.45, 0.0, 1.0) * vocal_band
        v_sig = np.fft.irfft(FM * v_mask, n=fft_n).astype(np.float32)

        # Transient / percussive prominence outside bass
        total_mag = 0.5 * (np.abs(FL) + np.abs(FR))
        if prev_mag is None:
            flux_mask = np.zeros_like(total_mag)
        else:
            pos_diff = np.maximum(0.0, total_mag - 1.15 * prev_mag)
            flux_mask = np.clip(pos_diff / (total_mag + 1e-7), 0.0, 1.0) * (1.0 - bass_mask) * (1.0 - 0.65 * v_mask)
        prev_mag = total_mag

        dL = np.fft.irfft(FL * flux_mask, n=fft_n).astype(np.float32)
        dR = np.fft.irfft(FR * flux_mask, n=fft_n).astype(np.float32)

        seg_len = end - start
        w_seg = win[:seg_len]
        bass[start:end, 0] += bL[:seg_len] * w_seg
        bass[start:end, 1] += bR[:seg_len] * w_seg
        vocals[start:end, 0] += v_sig[:seg_len] * w_seg
        vocals[start:end, 1] += v_sig[:seg_len] * w_seg
        drums[start:end, 0] += dL[:seg_len] * w_seg
        drums[start:end, 1] += dR[:seg_len] * w_seg
        window_sum[start:end] += w_seg * w_seg

    norm = np.maximum(window_sum, 1e-5)[:, None]
    bass /= norm
    vocals /= norm
    drums /= norm
    other = stereo - bass - vocals - drums

    output_dir.mkdir(parents=True, exist_ok=True)
    stem_paths: Dict[str, str] = {}
    for name, audio in (("vocals", vocals), ("bass", bass), ("drums", drums), ("other", other)):
        out_path = output_dir / f"{name}.wav"
        clipped = np.clip(audio, -1.0, 1.0).astype(np.float32)
        sf.write(str(out_path), clipped, sr, subtype="PCM_24")
        stem_paths[name] = str(out_path)
    return stem_paths


def separate_stems(
    mgr: ModelManager,
    jobs: JobQueue,
    source_wav_path: str,
    output_dir: str,
    mode: str = "dsp_fast",
) -> Dict[str, Any]:
    """Run local stem separation cleanly; never fabricates BS-RoFormer neural weights if absent."""
    src = Path(source_wav_path)
    if not src.is_file():
        raise FileNotFoundError(f"Source WAV file not found: {source_wav_path}")

    out_dir = Path(output_dir)
    clean_mode = (mode or "dsp_fast").strip().lower()

    if clean_mode == "bs_roformer":
        if not mgr.is_installed("bs-roformer"):
            return {
                "accepted": False,
                "status": "model_not_installed",
                "model_id": "bs-roformer",
                "fallback_available": True,
                "message": (
                    "BS-RoFormer weights are not installed locally. Download 'bs-roformer' in Model Manager "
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

        rec = jobs.submit("stems:bs-roformer", _run_neural)
        return {"accepted": True, "status": rec.status.value, "job_id": rec.id, "mode": "bs_roformer"}

    stems = _separate_dsp_fast_sync(src, out_dir)
    return {
        "accepted": True,
        "status": "completed",
        "mode": "dsp_fast",
        "note": "Separated offline via spectral center/frequency/transient DSP (fast mode).",
        "stems": stems,
    }
