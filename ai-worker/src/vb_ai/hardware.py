"""Real hardware & NVML GPU telemetry probe (never fabricates GPU stats)."""

from __future__ import annotations

import atexit
from dataclasses import asdict, dataclass
import logging
import os
import threading
import psutil

_log = logging.getLogger(__name__)
_cpu_lock = threading.Lock()
_nvml_lock = threading.Lock()
_nvml_initialized = False
_nvml_module = None
_cpu_primed = False

try:
    psutil.cpu_percent(interval=None)
    _cpu_primed = True
except Exception:
    _cpu_primed = False


def _shutdown_nvml() -> None:
    global _nvml_initialized
    with _nvml_lock:
        if _nvml_initialized and _nvml_module is not None:
            try:
                _nvml_module.nvmlShutdown()
            except Exception as exc:
                _log.debug("NVML shutdown error: %s", exc)
            finally:
                _nvml_initialized = False


atexit.register(_shutdown_nvml)


def _resolve_nvml_index(count: int) -> int:
    raw = (os.environ.get("CUDA_VISIBLE_DEVICES") or "").strip()
    if raw:
        first = raw.split(",")[0].strip()
        if first.isdigit():
            idx = int(first)
            if 0 <= idx < count:
                return idx
    return 0


@dataclass
class HardwareTelemetry:
    cpu_percent: float
    cpu_cores_logical: int
    ram_used_gb: float
    ram_total_gb: float
    cuda_available: bool
    cuda_device_count: int
    gpu_name: str | None
    vram_used_mb: float | None
    vram_total_mb: float | None
    gpu_util_percent: float | None
    gpu_temp_c: float | None
    torch_version: str | None
    torch_cuda_version: str | None

    def to_dict(self) -> dict:
        return asdict(self)


def probe_hardware() -> HardwareTelemetry:
    global _nvml_initialized, _nvml_module, _cpu_primed

    vm = psutil.virtual_memory()
    ram_total_gb = round(vm.total / (1024**3), 2)
    ram_used_gb = round(vm.used / (1024**3), 2)
    with _cpu_lock:
        if not _cpu_primed:
            cpu_pct = float(psutil.cpu_percent(interval=0.05))
            _cpu_primed = True
        else:
            cpu_pct = float(psutil.cpu_percent(interval=None))
    cpu_cores = int(psutil.cpu_count(logical=True) or 1)

    cuda_available = False
    cuda_count = 0
    gpu_name: str | None = None
    vram_used_mb: float | None = None
    vram_total_mb: float | None = None
    gpu_util_pct: float | None = None
    gpu_temp_c: float | None = None
    torch_ver: str | None = None
    torch_cuda_ver: str | None = None

    try:
        import torch  # type: ignore

        torch_ver = str(torch.__version__)
        torch_cuda_ver = str(torch.version.cuda) if torch.version.cuda else None
        cuda_available = bool(torch.cuda.is_available())
        if cuda_available:
            cuda_count = int(torch.cuda.device_count())
            if cuda_count > 0:
                gpu_name = str(torch.cuda.get_device_name(0))
            else:
                cuda_available = False
    except Exception as exc:
        _log.debug("PyTorch CUDA probe skipped: %s", exc)

    with _nvml_lock:
        try:
            if _nvml_module is None:
                import pynvml  # type: ignore

                _nvml_module = pynvml
            if not _nvml_initialized:
                _nvml_module.nvmlInit()
                _nvml_initialized = True

            count = int(_nvml_module.nvmlDeviceGetCount())
            if count > 0:
                nvml_idx = _resolve_nvml_index(count)
                handle = _nvml_module.nvmlDeviceGetHandleByIndex(nvml_idx)
                if gpu_name is None:
                    try:
                        raw_name = _nvml_module.nvmlDeviceGetName(handle)
                        gpu_name = (
                            raw_name.decode("utf-8", errors="replace")
                            if isinstance(raw_name, bytes)
                            else str(raw_name)
                        )
                    except Exception as exc:
                        _log.debug("NVML name query failed: %s", exc)
                try:
                    mem = _nvml_module.nvmlDeviceGetMemoryInfo(handle)
                    vram_used_mb = round(mem.used / (1024**2), 1)
                    vram_total_mb = round(mem.total / (1024**2), 1)
                except Exception as exc:
                    _log.debug("NVML memory query failed: %s", exc)
                try:
                    util = _nvml_module.nvmlDeviceGetUtilizationRates(handle)
                    gpu_util_pct = float(util.gpu)
                except Exception as exc:
                    _log.debug("NVML util query failed: %s", exc)
                try:
                    gpu_temp_c = float(
                        _nvml_module.nvmlDeviceGetTemperature(handle, _nvml_module.NVML_TEMPERATURE_GPU)
                    )
                except Exception as exc:
                    _log.debug("NVML temperature query failed: %s", exc)
        except Exception as exc:
            _log.debug("NVML probe unavailable: %s", exc)

    return HardwareTelemetry(
        cpu_percent=cpu_pct,
        cpu_cores_logical=cpu_cores,
        ram_used_gb=ram_used_gb,
        ram_total_gb=ram_total_gb,
        cuda_available=cuda_available,
        cuda_device_count=cuda_count,
        gpu_name=gpu_name,
        vram_used_mb=vram_used_mb,
        vram_total_mb=vram_total_mb,
        gpu_util_percent=gpu_util_pct,
        gpu_temp_c=gpu_temp_c,
        torch_version=torch_ver,
        torch_cuda_version=torch_cuda_ver,
    )
