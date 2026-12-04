"""Real hardware & NVML GPU telemetry probe (never fabricates GPU stats)."""

from __future__ import annotations

from dataclasses import asdict, dataclass
import psutil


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
    vm = psutil.virtual_memory()
    ram_total_gb = round(vm.total / (1024**3), 2)
    ram_used_gb = round(vm.used / (1024**3), 2)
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
            gpu_name = str(torch.cuda.get_device_name(0))
    except Exception:
        pass

    try:
        import pynvml  # type: ignore

        pynvml.nvmlInit()
        try:
            count = pynvml.nvmlDeviceGetCount()
            if count > 0:
                handle = pynvml.nvmlDeviceGetHandleByIndex(0)
                if gpu_name is None:
                    raw_name = pynvml.nvmlDeviceGetName(handle)
                    gpu_name = raw_name.decode("utf-8") if isinstance(raw_name, bytes) else str(raw_name)
                mem = pynvml.nvmlDeviceGetMemoryInfo(handle)
                vram_used_mb = round(mem.used / (1024**2), 1)
                vram_total_mb = round(mem.total / (1024**2), 1)
                util = pynvml.nvmlDeviceGetUtilizationRates(handle)
                gpu_util_pct = float(util.gpu)
                gpu_temp_c = float(pynvml.nvmlDeviceGetTemperature(handle, pynvml.NVML_TEMPERATURE_GPU))
        finally:
            pynvml.nvmlShutdown()
    except Exception:
        pass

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
