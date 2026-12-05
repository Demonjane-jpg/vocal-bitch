"""Multi-format local audio export (builtin FLAC/OGG/WAV via libsndfile + optional ffmpeg MP3/AAC)."""

from __future__ import annotations

import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from typing import Any, Dict, Optional

import soundfile as sf


BUILTIN_FORMATS = {"wav", "flac", "ogg"}
FFMPEG_FORMATS = {"mp3", "aac", "m4a", "opus"}
_FFMPEG_CODEC_MAP = {
    "mp3": ("libmp3lame", "mp3"),
    "aac": ("aac", "adts"),
    "m4a": ("aac", "ipod"),
    "opus": ("libopus", "ogg"),
}
_META_KEY_RE = re.compile(r"^[A-Za-z0-9_ -]{1,64}$")
_SF_TAG_ATTRS = {"title", "artist", "album", "comment", "date", "genre", "copyright", "software", "tracknumber"}


def transcode_audio(
    input_wav_path: str,
    output_path: str,
    fmt: str,
    bitrate_kbps: int = 320,
    metadata: Optional[Dict[str, str]] = None,
    bit_depth: int = 24,
) -> Dict[str, Any]:
    if not isinstance(input_wav_path, str) or not input_wav_path.strip() or "\x00" in input_wav_path:
        raise ValueError("Invalid input WAV path.")
    if not isinstance(output_path, str) or not output_path.strip() or "\x00" in output_path:
        raise ValueError("Invalid output audio path.")

    src = Path(input_wav_path)
    if not src.is_file():
        raise FileNotFoundError(f"Input WAV file not found: {input_wav_path}")

    target_fmt = (fmt or "").strip().lower().lstrip(".")
    if target_fmt not in BUILTIN_FORMATS and target_fmt not in FFMPEG_FORMATS:
        raise ValueError(
            f"Unsupported export format '{fmt}'. Supported formats: {sorted(BUILTIN_FORMATS | FFMPEG_FORMATS)}."
        )

    out = Path(output_path)
    if out.exists() and out.is_dir():
        raise ValueError(f"Output path is a directory: {output_path}")

    src_abs = src.resolve()
    out_abs = out.resolve()

    if target_fmt in BUILTIN_FORMATS:
        out_abs.parent.mkdir(parents=True, exist_ok=True)
        try:
            info = sf.info(str(src_abs))
        except sf.SoundFileError as exc:
            raise ValueError(f"Invalid or unsupported audio file: {exc}") from exc

        if target_fmt == "wav":
            sf_format = "WAV"
            subtype = {16: "PCM_16", 24: "PCM_24", 32: "FLOAT"}.get(int(bit_depth), "PCM_24")
        elif target_fmt == "flac":
            sf_format = "FLAC"
            subtype = "PCM_16" if int(bit_depth) == 16 else "PCM_24"
        else:
            sf_format = "OGG"
            subtype = "VORBIS"

        fd, tmp_name = tempfile.mkstemp(prefix=".vb_export_", suffix=f".{target_fmt}", dir=str(out_abs.parent))
        os.close(fd)
        tmp_path = Path(tmp_name)
        meta_applied = False
        try:
            with sf.SoundFile(str(src_abs), mode="r") as fin:
                with sf.SoundFile(
                    str(tmp_path),
                    mode="w",
                    samplerate=fin.samplerate,
                    channels=fin.channels,
                    format=sf_format,
                    subtype=subtype,
                ) as fout:
                    if metadata:
                        for raw_k, raw_v in metadata.items():
                            k_low = str(raw_k).strip().lower()
                            v_clean = str(raw_v or "").replace("\x00", "").strip()
                            if k_low in _SF_TAG_ATTRS and v_clean:
                                try:
                                    setattr(fout, k_low, v_clean)
                                    meta_applied = True
                                except (AttributeError, sf.SoundFileError):
                                    pass
                    while True:
                        block = fin.read(65536, dtype="float32", always_2d=True)
                        if block.size == 0:
                            break
                        fout.write(block)
            os.replace(str(tmp_path), str(out_abs))
        except sf.SoundFileError as exc:
            tmp_path.unlink(missing_ok=True)
            raise ValueError(f"Audio transcoding failed: {exc}") from exc
        except BaseException:
            tmp_path.unlink(missing_ok=True)
            raise

        return {
            "ok": True,
            "status": "completed",
            "format": target_fmt,
            "output_path": str(out),
            "bytes": out_abs.stat().st_size,
            "sample_rate": int(info.samplerate),
            "metadata_applied": meta_applied,
        }

    # Optional external FFmpeg formats (MP3 / AAC / M4A / OPUS)
    try:
        br = int(bitrate_kbps)
    except (TypeError, ValueError) as exc:
        raise ValueError("bitrate_kbps must be an integer between 32 and 1411.") from exc
    if br < 32 or br > 1411:
        raise ValueError("bitrate_kbps must be between 32 and 1411.")

    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        return {
            "ok": False,
            "status": "ffmpeg_not_installed",
            "format": target_fmt,
            "supported_builtin_formats": sorted(BUILTIN_FORMATS),
            "message": (
                f"Format '{target_fmt}' requires 'ffmpeg' on PATH. "
                "Use built-in WAV, FLAC, or OGG Vorbis, or install FFmpeg locally."
            ),
        }

    try:
        src_info = sf.info(str(src_abs))
        src_sr = int(src_info.samplerate)
    except sf.SoundFileError as exc:
        raise ValueError(f"Invalid or unsupported input audio file: {exc}") from exc

    codec, muxer = _FFMPEG_CODEC_MAP[target_fmt]
    out_abs.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".vb_ffmpeg_", suffix=f".{target_fmt}", dir=str(out_abs.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)

    cmd = [
        ffmpeg_bin,
        "-nostdin",
        "-protocol_whitelist",
        "file",
        "-y",
        "-i",
        str(src_abs),
        "-c:a",
        codec,
        "-b:a",
        f"{br}k",
    ]
    if metadata:
        for k, v in metadata.items():
            if not isinstance(k, str) or not _META_KEY_RE.fullmatch(k.strip()):
                raise ValueError(f"Invalid metadata key: '{k}'.")
            if v is not None:
                v_str = str(v)
                if "\x00" in v_str:
                    raise ValueError("Metadata value must not contain null bytes.")
                v_clean = v_str.replace("\r", " ").replace("\n", " ").strip()
                if v_clean:
                    cmd.extend(["-metadata", f"{k.strip()}={v_clean}"])
    cmd.extend(["-f", muxer, str(tmp_path)])

    try:
        subprocess.run(
            cmd,
            check=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=300,
        )
        os.replace(str(tmp_path), str(out_abs))
    except subprocess.TimeoutExpired as exc:
        tmp_path.unlink(missing_ok=True)
        raise RuntimeError(f"FFmpeg timed out after 300s while encoding '{target_fmt}'.") from exc
    except subprocess.CalledProcessError as exc:
        tmp_path.unlink(missing_ok=True)
        err_tail = (exc.stderr or "").strip()[-400:]
        raise RuntimeError(f"FFmpeg failed encoding '{target_fmt}' (exit {exc.returncode}): {err_tail}") from exc
    except OSError as exc:
        tmp_path.unlink(missing_ok=True)
        raise RuntimeError(f"Failed to execute FFmpeg: {exc}") from exc
    except BaseException:
        tmp_path.unlink(missing_ok=True)
        raise

    return {
        "ok": True,
        "status": "completed",
        "format": target_fmt,
        "output_path": str(out),
        "bytes": out_abs.stat().st_size,
        "sample_rate": src_sr,
    }
