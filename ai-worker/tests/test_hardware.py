from vb_ai.hardware import probe_hardware


def test_hardware_probe_reports_real_system_metrics():
    hw = probe_hardware()
    assert hw.ram_total_gb > 0
    assert hw.cpu_cores_logical >= 1
    if hw.cuda_available:
        assert hw.gpu_name is not None
        assert hw.vram_total_mb is not None and hw.vram_total_mb > 0
