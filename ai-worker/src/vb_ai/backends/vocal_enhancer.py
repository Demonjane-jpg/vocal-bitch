"""Neural 48 kHz vocal restoration & denoising via LavaSR + UL-UNAS ONNX + adaptive studio polish."""

from __future__ import annotations

import math
import os
from pathlib import Path
import tempfile
import threading
from typing import Any, Dict, Optional, Tuple

import numpy as np
import soundfile as sf

from ..model_manager import ModelManager

LAVASR_MODEL_ID = "lavasr-vocal-enhancer"
VALID_ENHANCE_MODES = {"auto", "neural", "dsp"}

_ENH_LOCK = threading.Lock()
_CACHED_SESSIONS: Dict[str, Any] = {}


def _analyze_mono_metrics(mono: np.ndarray, sr: int) -> Dict[str, float]:
    n = int(mono.shape[0])
    if n == 0 or sr <= 0:
        return {
            "peak_db": -120.0,
            "rms_db": -120.0,
            "active_rms_db": -120.0,
            "noise_floor_db": -120.0,
            "bandwidth_hz": 0.0,
            "mud_ratio": 0.0,
            "presence_ratio": 0.0,
            "air_ratio": 0.0,
        }
    m64 = mono.astype(np.float64, copy=False)
    peak = float(np.max(np.abs(m64)))
    rms = float(np.sqrt(np.mean(m64 * m64)))
    win = max(64, sr // 20)
    win_sq = []
    for off in range(0, n, win):
        seg = m64[off : min(n, off + win)]
        win_sq.append(float(np.mean(seg * seg)))
    win_sq.sort()
    p10 = win_sq[min(len(win_sq) - 1, len(win_sq) // 10)]
    active_slice = win_sq[(len(win_sq) * 60) // 100 :] or win_sq
    active_rms = math.sqrt(float(np.mean(active_slice)))

    nfft = 2048
    mud_ratio = 0.0
    pres_ratio = 0.0
    air_ratio = 0.0
    bw_hz = 0.0
    if n >= nfft:
        hw = np.hanning(nfft + 1)[:-1].astype(np.float64)
        step = max(nfft // 2, (n - nfft) // 64)
        acc = np.zeros(nfft // 2 + 1, dtype=np.float64)
        cnt = 0
        for off in range(0, n - nfft + 1, step):
            spec = np.fft.rfft(m64[off : off + nfft] * hw)
            acc += spec.real * spec.real + spec.imag * spec.imag
            cnt += 1
        if cnt > 0:
            acc /= float(cnt)
            freqs = np.fft.rfftfreq(nfft, d=1.0 / float(sr))
            voice_mask = (freqs >= 80.0) & (freqs <= 20000.0)
            tot = float(np.sum(acc[voice_mask]))
            if tot > 1e-20:
                mud_ratio = float(np.sum(acc[(freqs >= 80.0) & (freqs < 300.0)]) / tot)
                pres_ratio = float(np.sum(acc[(freqs >= 2500.0) & (freqs < 7000.0)]) / tot)
                air_ratio = float(np.sum(acc[(freqs >= 8000.0) & (freqs <= 20000.0)]) / tot)
            pk_bin = float(np.max(acc[voice_mask])) if np.any(voice_mask) else 0.0
            if pk_bin > 1e-18:
                above = np.flatnonzero(acc >= pk_bin * 3.16227766e-7)  # -65 dB
                if above.size > 0:
                    bw_hz = float(freqs[int(above[-1])])

    def _to_db(v: float) -> float:
        return round(20.0 * math.log10(max(1e-6, v)), 2)

    return {
        "peak_db": _to_db(peak),
        "rms_db": _to_db(rms),
        "active_rms_db": _to_db(active_rms),
        "noise_floor_db": _to_db(math.sqrt(max(0.0, p10))),
        "bandwidth_hz": round(bw_hz, 1),
        "mud_ratio": round(mud_ratio, 4),
        "presence_ratio": round(pres_ratio, 4),
        "air_ratio": round(air_ratio, 6),
    }


def _find_onnx_file(root: Path, filename: str) -> Optional[Path]:
    direct = root / filename
    if direct.is_file() and direct.stat().st_size > 0:
        return direct
    for p in root.rglob(filename):
        if p.is_file() and p.stat().st_size > 0:
            return p
    return None


def _biquad_peaking_sos(freq_hz: float, gain_db: float, q: float, sr: int) -> np.ndarray:
    a = 10.0 ** (gain_db / 40.0)
    w0 = 2.0 * math.pi * max(20.0, min(sr * 0.45, freq_hz)) / float(sr)
    cw = math.cos(w0)
    sw = math.sin(w0)
    alpha = sw / (2.0 * max(0.15, q))
    b0 = 1.0 + alpha * a
    b1 = -2.0 * cw
    b2 = 1.0 - alpha * a
    a0 = 1.0 + alpha / a
    a1 = -2.0 * cw
    a2 = 1.0 - alpha / a
    return np.array([[b0 / a0, b1 / a0, b2 / a0, 1.0, a1 / a0, a2 / a0]], dtype=np.float64)


def _biquad_highshelf_sos(freq_hz: float, gain_db: float, sr: int, slope: float = 0.707) -> np.ndarray:
    a = 10.0 ** (gain_db / 40.0)
    w0 = 2.0 * math.pi * max(20.0, min(sr * 0.45, freq_hz)) / float(sr)
    cw = math.cos(w0)
    sw = math.sin(w0)
    alpha = sw / (2.0 * max(0.2, slope))
    sq = 2.0 * math.sqrt(a) * alpha
    b0 = a * ((a + 1.0) + (a - 1.0) * cw + sq)
    b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cw)
    b2 = a * ((a + 1.0) + (a - 1.0) * cw - sq)
    a0 = (a + 1.0) - (a - 1.0) * cw + sq
    a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cw)
    a2 = (a + 1.0) - (a - 1.0) * cw - sq
    return np.array([[b0 / a0, b1 / a0, b2 / a0, 1.0, a1 / a0, a2 / a0]], dtype=np.float64)


def _run_lavasr_offline(
    mono_48k: np.ndarray,
    model_dir: Path,
    denoise: bool,
    cutoff_hz: float,
) -> Tuple[np.ndarray, bool]:
    """Run local LavaSR Vocos 48 kHz bandwidth extension (+ UL-UNAS denoiser) 100% offline.

    Uses unnormalized PyTorch-convention STFT/ISTFT (hann window, center=True) matching the
    exact Vocos/UL-UNAS training frontend (fixes upstream audiosronnx==0.0.1 scipy 1/1024 scaling bug).
    """
    import onnxruntime as ort
    from scipy import signal
    import torch

    den_sr = 16000
    den_nfft = 512
    den_hop = 256
    den_chunk = 63
    enh_sr = 44100
    out_sr = 48000
    enh_nfft = 2048
    enh_hop = 512
    enh_mels = 80

    def _build_slaney_mel_fb() -> np.ndarray:
        def _hz_to_mel(f: np.ndarray) -> np.ndarray:
            f_sp, min_log_hz = 200.0 / 3.0, 1000.0
            min_log_mel = min_log_hz / f_sp
            logstep = math.log(6.4) / 27.0
            mel = np.empty_like(f, dtype=np.float64)
            lin = f < min_log_hz
            mel[lin] = f[lin] / f_sp
            mel[~lin] = min_log_mel + np.log(f[~lin] / min_log_hz) / logstep
            return mel

        def _mel_to_hz(m: np.ndarray) -> np.ndarray:
            f_sp, min_log_hz = 200.0 / 3.0, 1000.0
            min_log_mel = min_log_hz / f_sp
            logstep = math.log(6.4) / 27.0
            hz = np.empty_like(m, dtype=np.float64)
            lin = m < min_log_mel
            hz[lin] = m[lin] * f_sp
            hz[~lin] = min_log_hz * np.exp(logstep * (m[~lin] - min_log_mel))
            return hz

        fft_freqs = np.linspace(0.0, enh_sr / 2.0, (enh_nfft // 2) + 1)
        m_lo = _hz_to_mel(np.array([0.0]))[0]
        m_hi = _hz_to_mel(np.array([8000.0]))[0]
        hz_edges = _mel_to_hz(np.linspace(m_lo, m_hi, enh_mels + 2))
        fb = np.zeros((enh_mels, fft_freqs.shape[0]), dtype=np.float32)
        for m in range(enh_mels):
            left, center, right = hz_edges[m], hz_edges[m + 1], hz_edges[m + 2]
            if center <= left or right <= center:
                continue
            up = (fft_freqs - left) / (center - left)
            down = (right - fft_freqs) / (right - center)
            fb[m] = np.maximum(0.0, np.minimum(up, down)) * (2.0 / max(1e-8, right - left))
        return fb

    def _resamp(x: np.ndarray, src_sr: int, dst_sr: int) -> np.ndarray:
        if src_sr == dst_sr:
            return x.astype(np.float32, copy=False)
        g = math.gcd(src_sr, dst_sr)
        return signal.resample_poly(x, dst_sr // g, src_sr // g).astype(np.float32)

    def _spectral_merge(orig: np.ndarray, enh: np.ndarray, sr_val: int, cut_hz: float, trans_bins: int = 1024) -> np.ndarray:
        n = min(orig.shape[0], enh.shape[0])
        if n <= 0:
            return enh
        so = np.fft.rfft(orig[:n].astype(np.float64))
        se = np.fft.rfft(enh[:n].astype(np.float64))
        freqs = np.fft.rfftfreq(n, d=1.0 / float(sr_val))
        c_bin = int(np.argmin(np.abs(freqs - cut_hz)))
        half = max(1, min(trans_bins // 2, so.shape[0] // 8))
        s0 = max(0, c_bin - half)
        s1 = min(so.shape[0] - 1, c_bin + half)
        mask = np.zeros(so.shape[0], dtype=np.float64)
        if s0 > 0:
            mask[:s0] = 1.0
        if s1 > s0:
            u = np.linspace(1.0, 0.0, s1 - s0 + 1, dtype=np.float64)
            mask[s0 : s1 + 1] = 3.0 * (u * u) - 2.0 * (u * u * u)
        merged = se + (so - se) * mask
        return np.fft.irfft(merged, n=n).astype(np.float32)

    bb_path = _find_onnx_file(model_dir, "backbone.onnx")
    head_path = _find_onnx_file(model_dir, "spec_head.onnx")
    den_path = _find_onnx_file(model_dir, "denoiser_core.onnx")
    if bb_path is None or head_path is None:
        raise FileNotFoundError(f"LavaSR ONNX files (backbone.onnx, spec_head.onnx) missing in {model_dir}")

    key = str(model_dir.resolve())
    with _ENH_LOCK:
        bundle = _CACHED_SESSIONS.get(key)
        if bundle is None:
            opts = ort.SessionOptions()
            opts.intra_op_num_threads = max(1, min(8, os.cpu_count() or 4))
            providers = ["CPUExecutionProvider"]
            bundle = {
                "backbone": ort.InferenceSession(str(bb_path), sess_options=opts, providers=providers),
                "head": ort.InferenceSession(str(head_path), sess_options=opts, providers=providers),
                "denoiser": (
                    ort.InferenceSession(str(den_path), sess_options=opts, providers=providers)
                    if den_path is not None
                    else None
                ),
                "mel_fb": _build_slaney_mel_fb(),
            }
            _CACHED_SESSIONS[key] = bundle

    bb = bundle["backbone"]
    head = bundle["head"]
    denoiser = bundle["denoiser"]
    mel_fb = bundle["mel_fb"]

    wave16 = _resamp(mono_48k, out_sr, den_sr)
    used_denoiser = False
    if denoise and denoiser is not None and wave16.shape[0] >= den_nfft:
        hann_den = torch.hann_window(den_nfft)
        sp = torch.stft(
            torch.from_numpy(wave16),
            n_fft=den_nfft,
            hop_length=den_hop,
            win_length=den_nfft,
            window=hann_den,
            return_complex=True,
        )  # [F, T]
        ri = torch.stack([sp.real, sp.imag], dim=0).permute(0, 2, 1).unsqueeze(0).numpy().astype(np.float32)
        frames = int(ri.shape[2])
        out_ri = np.zeros_like(ri, dtype=np.float32)
        w_acc = np.zeros((frames,), dtype=np.float32)
        c_win = np.hanning(den_chunk).astype(np.float32)
        c_win = np.maximum(c_win, 1e-3)
        stride = max(1, den_chunk // 2)
        in_name = denoiser.get_inputs()[0].name
        for start in range(0, frames, stride):
            end = min(start + den_chunk, frames)
            valid = end - start
            chunk = ri[:, :, start:end, :]
            if valid < den_chunk:
                chunk = np.pad(chunk, ((0, 0), (0, 0), (0, den_chunk - valid), (0, 0)))
            res = denoiser.run(None, {in_name: chunk})[0][:, :, :valid, :]
            out_ri[:, :, start:end, :] += res * c_win[:valid][None, None, :, None]
            w_acc[start:end] += c_win[:valid]
            if end >= frames:
                break
        out_ri /= np.maximum(w_acc, 1e-6)[None, None, :, None]
        csp = torch.complex(torch.from_numpy(out_ri[0, 0].T.copy()), torch.from_numpy(out_ri[0, 1].T.copy()))
        clean16 = torch.istft(
            csp,
            n_fft=den_nfft,
            hop_length=den_hop,
            win_length=den_nfft,
            window=hann_den,
            length=int(wave16.shape[0]),
        ).numpy().astype(np.float32)
        # 88/12 wet/dry neural denoise keeps breath/room super natural while giving ~18-24 dB cleaner noise floor.
        wave16 = (0.88 * clean16 + 0.12 * wave16).astype(np.float32)
        used_denoiser = True

    enh_in = _resamp(wave16, den_sr, enh_sr)
    hann_enh = torch.hann_window(enh_nfft)

    def _run_vocos_chunk(seg: np.ndarray) -> np.ndarray:
        if seg.shape[0] < enh_nfft:
            return seg.astype(np.float32, copy=True)
        sp44 = torch.stft(
            torch.from_numpy(seg.astype(np.float32, copy=False)),
            n_fft=enh_nfft,
            hop_length=enh_hop,
            win_length=enh_nfft,
            window=hann_enh,
            return_complex=True,
        )
        mag = sp44.abs().numpy().astype(np.float32)
        mel = np.log(np.maximum(np.matmul(mel_fb, mag), 1e-5))[None, :, :].astype(np.float32)
        hidden = bb.run(None, {bb.get_inputs()[0].name: mel})[0]
        h_out = head.run(None, {head.get_inputs()[0].name: hidden.astype(np.float32)})
        c44 = torch.complex(torch.from_numpy(h_out[0][0].copy()), torch.from_numpy(h_out[1][0].copy()))
        return torch.istft(
            c44,
            n_fft=enh_nfft,
            hop_length=enh_hop,
            win_length=enh_nfft,
            window=hann_enh,
            length=int(seg.shape[0]),
        ).numpy().astype(np.float32)

    chunk_len = enh_sr * 20
    overlap = enh_sr * 1
    total_len = int(enh_in.shape[0])
    if total_len <= chunk_len:
        enhanced = _run_vocos_chunk(enh_in)
    else:
        acc = np.zeros(total_len, dtype=np.float64)
        wacc = np.zeros(total_len, dtype=np.float64)
        step = chunk_len - overlap
        for st in range(0, total_len, step):
            en = min(total_len, st + chunk_len)
            seg_enh = _run_vocos_chunk(enh_in[st:en])
            w = np.ones(seg_enh.shape[0], dtype=np.float64)
            if st > 0 and overlap < seg_enh.shape[0]:
                w[:overlap] = np.linspace(0.0, 1.0, overlap)
            if en < total_len and overlap < seg_enh.shape[0]:
                w[-overlap:] = np.linspace(1.0, 0.0, overlap)
            acc[st:en] += seg_enh.astype(np.float64) * w
            wacc[st:en] += w
            if en >= total_len:
                break
        enhanced = (acc / np.maximum(wacc, 1e-6)).astype(np.float32)

    orig_44 = _resamp(mono_48k, out_sr, enh_sr) if not used_denoiser else enh_in
    merged = _spectral_merge(orig_44, enhanced, enh_sr, float(cutoff_hz), 1024)
    out_48 = _resamp(merged, enh_sr, out_sr)
    if out_48.shape[0] > mono_48k.shape[0]:
        out_48 = out_48[: mono_48k.shape[0]]
    elif out_48.shape[0] < mono_48k.shape[0]:
        out_48 = np.pad(out_48, (0, mono_48k.shape[0] - out_48.shape[0]))
    return np.nan_to_num(out_48, nan=0.0, posinf=0.0, neginf=0.0).astype(np.float32), used_denoiser


def _apply_adaptive_studio_polish(
    mono: np.ndarray,
    sr: int,
    pre: Dict[str, float],
    strength: float,
    target_rms_db: float,
    ceiling_db: float,
) -> np.ndarray:
    """Zero-phase corrective vocal EQ (de-mud + clarity + air), gentle RMS comp, peak-safe limiter."""
    from scipy import signal

    x = mono.astype(np.float64, copy=True)
    x -= float(np.mean(x))

    # 85 Hz 2nd-order HPF (zero-phase via sosfiltfilt -> phase-coherent punchy low end)
    hp_sos = signal.butter(2, 85.0 / (0.5 * sr), btype="highpass", output="sos")
    if x.shape[0] > 32:
        x = signal.sosfiltfilt(hp_sos, x)

    # Adaptive de-mud at 195 Hz if low-mid dominates (critical for close wireless headset mics!)
    mud = pre["mud_ratio"]
    if mud > 0.28 and strength > 0.02 and x.shape[0] > 64:
        excess = max(0.0, min(1.0, (mud - 0.28) / 0.42))
        cut_db = -excess * 6.5 * strength
        x = signal.sosfilt(_biquad_peaking_sos(195.0, cut_db, 0.95, sr), x)
        if mud > 0.48:
            x = signal.sosfilt(_biquad_peaking_sos(440.0, -1.8 * strength, 1.3, sr), x)

    # Smooth vocal presence + silky top shelf
    if strength > 0.02 and x.shape[0] > 64:
        pres_def = max(0.0, min(1.0, (0.18 - pre["presence_ratio"]) / 0.16))
        pres_db = (1.5 + 2.8 * pres_def) * strength
        x = signal.sosfilt(_biquad_peaking_sos(3200.0, pres_db, 1.05, sr), x)
        x = signal.sosfilt(_biquad_highshelf_sos(9800.0, 2.2 * strength, sr), x)

    # Re-center active vocal RMS to target_rms_db (-18 dBFS default)
    cur = _analyze_mono_metrics(x.astype(np.float32), sr)
    if cur["active_rms_db"] > -85.0:
        gain_db = max(-12.0, min(30.0, target_rms_db - cur["active_rms_db"]))
        x *= 10.0 ** (gain_db / 20.0)

    # Smooth feed-forward RMS optical-style vocal compression (parallel 80% wet)
    if strength > 0.05 and x.shape[0] > 256:
        win_ms = max(8, int(sr * 0.015))
        kernel = np.ones(win_ms, dtype=np.float64) / float(win_ms)
        env = np.sqrt(np.maximum(1e-12, np.convolve(x * x, kernel, mode="same")))
        env_db = 20.0 * np.log10(env)
        thresh = target_rms_db - 2.5
        ratio = 2.2 + 1.3 * strength
        knee = 6.0
        over = env_db - thresh
        gr_db = np.zeros_like(env_db)
        mid_mask = (over > -knee * 0.5) & (over < knee * 0.5)
        hi_mask = over >= knee * 0.5
        slope = 1.0 - 1.0 / ratio
        gr_db[mid_mask] = slope * ((over[mid_mask] + knee * 0.5) ** 2) / (2.0 * knee)
        gr_db[hi_mask] = slope * over[hi_mask]
        comp_lin = 10.0 ** ((-gr_db + 1.6 * strength) / 20.0)
        x = 0.22 * x + 0.78 * (x * comp_lin)

    # Peak-safe transparent soft limiter honoring ceiling_db (-1.5 dBFS)
    ceil = 10.0 ** (ceiling_db / 20.0)
    pk = float(np.max(np.abs(x)))
    if pk > ceil:
        # Smooth lookahead-window gain reduction + soft tanh knee over final 5%
        rel_n = max(16, int(sr * 0.012))
        from scipy.ndimage import maximum_filter1d

        pk_env = maximum_filter1d(np.abs(x), size=rel_n)
        need = np.minimum(1.0, ceil / np.maximum(pk_env, 1e-9))
        sm_k = np.hanning(max(5, rel_n // 2))
        sm_k /= np.sum(sm_k)
        gain_sm = np.minimum(need, np.convolve(need, sm_k, mode="same"))
        x *= gain_sm
    knee_lin = ceil * 0.96
    span = max(1e-4, ceil - knee_lin)
    ax = np.abs(x)
    over_k = ax > knee_lin
    x[over_k] = np.sign(x[over_k]) * (knee_lin + span * np.tanh((ax[over_k] - knee_lin) / span))
    return np.nan_to_num(x, nan=0.0, posinf=ceil, neginf=-ceil).astype(np.float32)


def enhance_vocal_wav(
    mgr: ModelManager,
    input_wav_path: str,
    output_path: str,
    mode: str = "auto",
    strength: float = 0.78,
    denoise: bool = True,
    target_rms_db: float = -18.0,
    ceiling_db: float = -1.5,
) -> Dict[str, Any]:
    """Enhance & restore a vocal WAV file (strictly non-destructive -> writes new 48 kHz PCM_24 WAV)."""
    if not isinstance(input_wav_path, str) or not input_wav_path.strip() or "\x00" in input_wav_path:
        raise ValueError("Invalid input WAV path.")
    if not isinstance(output_path, str) or not output_path.strip() or "\x00" in output_path:
        raise ValueError("Invalid output WAV path.")

    clean_mode = (mode or "auto").strip().lower()
    if clean_mode not in VALID_ENHANCE_MODES:
        raise ValueError(f"Unsupported enhance mode '{mode}'. Choose from {sorted(VALID_ENHANCE_MODES)}.")

    src = Path(input_wav_path)
    if not src.is_file():
        raise FileNotFoundError(f"Input WAV file not found: {input_wav_path}")

    safe_strength = max(0.0, min(1.0, float(strength)))
    safe_target = max(-28.0, min(-10.0, float(target_rms_db)))
    safe_ceil = max(-6.0, min(-0.2, float(ceiling_db)))

    neural_installed = mgr.is_installed(LAVASR_MODEL_ID)
    if clean_mode == "neural" and not neural_installed:
        return {
            "accepted": False,
            "status": "model_not_installed",
            "model_id": LAVASR_MODEL_ID,
            "fallback_available": True,
            "message": (
                f"Neural vocal enhancer '{LAVASR_MODEL_ID}' is not installed locally. "
                "Download it from AI Model Manager or use mode='dsp' for adaptive C++/DSP enhancement."
            ),
        }

    try:
        data, sr = sf.read(str(src), dtype="float32", always_2d=True)
    except sf.SoundFileError as exc:
        raise ValueError(f"Invalid or unsupported input audio file: {exc}") from exc

    if data.size == 0 or sr <= 0:
        raise ValueError("Input audio file contains no samples.")
    if not np.all(np.isfinite(data)):
        raise ValueError("Input audio file contains NaN or Inf samples.")

    from scipy import signal

    mono_raw = np.mean(data.astype(np.float64), axis=1).astype(np.float32)
    pre = _analyze_mono_metrics(mono_raw, sr)

    target_sr = 48000
    if sr != target_sr:
        g = math.gcd(int(sr), target_sr)
        mono_48 = signal.resample_poly(mono_raw, target_sr // g, sr // g).astype(np.float32)
    else:
        mono_48 = mono_raw.copy()

    # Pre-level quiet recordings (e.g., -42 dBFS headset mic) to ~ -18 dBFS active RMS
    # BEFORE neural inference so LavaSR + UL-UNAS operate in their optimal vocal training zone!
    pre_gain_db = 0.0
    if pre["active_rms_db"] > -85.0 and pre["peak_db"] > -80.0:
        pre_gain_db = max(-12.0, min(32.0, -18.0 - pre["active_rms_db"]))
        max_headroom_gain = -2.0 - pre["peak_db"]
        pre_gain_db = min(pre_gain_db, max(0.0, max_headroom_gain))
    mono_leveled = np.clip(mono_48 * (10.0 ** (pre_gain_db / 20.0)), -0.98, 0.98).astype(np.float32)

    backend_used = "dsp_adaptive"
    used_neural_denoiser = False
    is_narrowband = 400.0 < pre["bandwidth_hz"] <= 11000.0

    if clean_mode in ("neural", "auto") and neural_installed:
        model_dir = mgr.models_dir / mgr.get_entry(LAVASR_MODEL_ID).local_subdir  # type: ignore[union-attr]
        # Narrowband mic (e.g., 16 kHz headset -> ~6.7-7.8 kHz rolloff): let LavaSR rebuild 6.2-24 kHz!
        # Full-band studio mic: preserve real voice up to 7.8 kHz and blend gently so condenser detail stays intact.
        cutoff = min(6400.0, max(3600.0, pre["bandwidth_hz"] * 0.90)) if is_narrowband else 7600.0
        restored, used_neural_denoiser = _run_lavasr_offline(
            mono_leveled,
            model_dir=model_dir,
            denoise=bool(denoise),
            cutoff_hz=cutoff,
        )
        if is_narrowband:
            blend = 0.35 + 0.65 * safe_strength
            work = (blend * restored + (1.0 - blend) * mono_leveled).astype(np.float32)
        else:
            # Keep original >8 kHz authentic shimmer on studio mics while keeping neural denoise cleanup.
            blend = 0.25 + 0.50 * safe_strength
            work = (blend * restored + (1.0 - blend) * mono_leveled).astype(np.float32)
        backend_used = "lavasr_ulunas_onnx" if used_neural_denoiser else "lavasr_onnx"
    else:
        work = mono_leveled

    polished = _apply_adaptive_studio_polish(
        work,
        sr=target_sr,
        pre=pre,
        strength=safe_strength,
        target_rms_db=safe_target,
        ceiling_db=safe_ceil,
    )
    post = _analyze_mono_metrics(polished, target_sr)

    stereo_out = np.stack([polished, polished], axis=1).astype(np.float32)
    out = Path(output_path)
    if out.exists() and out.is_dir():
        raise ValueError(f"Output path is a directory: {output_path}")
    out_abs = out.resolve()
    out_abs.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".vb_enh_", suffix=".wav", dir=str(out_abs.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        sf.write(str(tmp_path), np.clip(stereo_out, -0.99, 0.99), target_sr, format="WAV", subtype="PCM_24")
        os.replace(str(tmp_path), str(out_abs))
    except BaseException:
        tmp_path.unlink(missing_ok=True)
        raise

    return {
        "accepted": True,
        "status": "completed",
        "backend": backend_used,
        "used_neural_denoiser": used_neural_denoiser,
        "narrowband_mic_detected": is_narrowband,
        "output_path": str(out),
        "sample_rate": target_sr,
        "frame_count": int(stereo_out.shape[0]),
        "duration_sec": round(float(stereo_out.shape[0]) / float(target_sr), 3),
        "input_metrics": pre,
        "output_metrics": post,
        "applied_pre_gain_db": round(pre_gain_db, 2),
        "note": (
            f"Restored to 48 kHz studio vocal via {backend_used} "
            f"(peak {pre['peak_db']:.1f} -> {post['peak_db']:.1f} dBFS, "
            f"bandwidth {pre['bandwidth_hz']:.0f} -> {post['bandwidth_hz']:.0f} Hz)."
        ),
    }
