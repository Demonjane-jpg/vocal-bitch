"""Multi-format local audio export (builtin FLAC/OGG/WAV via libsndfile + optional ffmpeg MP3/AAC)."""

from __future__ import annotations

from pathlib import Path
import shutil
import subprocess
from typing import Any, Dict, Optional

import soundfile as sf


BUILTIN_FORMATS = {"wav", "flac", "ogg"}
FFMPEG_FORMATS = {"mp3", "aac", "m4a", "opus"}


def transcode_audio(
    input_wav_path: str,
    output_path: str,
    fmt: str,
    bitrate_kbps: int = 320,
    metadata: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    src = Path(input_wav_path)
    if not src.is_file():
        raise FileNotFoundError(f"Input WAV file not found: {input_wav_path}")

    target_fmt = (fmt or "").strip().lower().lstrip(".")
    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)

    if target_fmt in BUILTIN_FORMATS:
        data, sr = sf.read(str(src), dtype="float32", always_2d=True)
        if target_fmt == "wav":
            sf.write(str(out), data, sr, format="WAV", subtype="PCM_24")
        elif target_fmt == "flac":
            sf.write(str(out), data, sr, format="FLAC", subtype="PCM_24")
        elif target_fmt == "ogg":
            sf.write(str(out), data, sr, format="OGG", subtype="VORBIS")
        return {
            "ok": True,
            "status": "completed",
            "format": target_fmt,
            "output_path": str(out),
            "bytes": out.stat().st_size,
            "sample_rate": int(sr),
        }

    if target_fmt in FFMPEG_FORMATS:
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

        cmd = [ffmpeg_bin, "-y", "-i", str(src), "-b:a", f"{int(bitrate_kbps)}k"]
        if metadata:
            for k, v in metadata.items():
                if v:
                    cmd.extend(["-metadata", f"{k}={v}"])
        cmd.append(str(out))
        subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        return {
            "ok": True,
            "status": "completed",
            "format": target_fmt,
            "output_path": str(out),
            "bytes": out.stat().st_size,
        }

    raise ValueError(
        f"Unsupported export format '{fmt}'. Supported formats: {sorted(BUILTIN_FORMATS | FFMPEG_FORMATS)}."
    )
