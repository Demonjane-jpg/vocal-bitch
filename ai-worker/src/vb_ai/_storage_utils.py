"""Shared atomic file I/O and strict identifier validation helpers."""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import tempfile
from typing import Any


def strip_env_path(var_name: str) -> Path | None:
    raw = os.environ.get(var_name)
    if raw is None:
        return None
    cleaned = raw.strip()
    return Path(cleaned) if cleaned else None


def atomic_write_json(target: Path, data: Any, indent: int = 2) -> None:
    """Atomically write strict JSON (rejecting NaN/Infinity) via temp file + fsync + replace."""
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(data, indent=indent, allow_nan=False)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=str(target.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(payload)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(str(tmp_path), str(target))
    except BaseException:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def validate_safe_id(value: str, pattern: re.Pattern[str], label: str) -> str:
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise ValueError(f"Invalid {label}: '{value}'.")
    return value


def ensure_inside_dir(base_dir: Path, candidate: Path) -> Path:
    base_res = base_dir.resolve()
    cand_res = candidate.resolve()
    if not cand_res.is_relative_to(base_res):
        raise ValueError("Resolved path escapes allowed storage directory.")
    return cand_res
