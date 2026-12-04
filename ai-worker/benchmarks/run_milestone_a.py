"""Milestone A: Hardware validation, Hugging Face model card/license verification, and local inference harness."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import time

from huggingface_hub import HfApi

from vb_ai.hardware import probe_hardware
from vb_ai.model_manager import MILESTONE_A_CATALOG, ModelManager


def inspect_hf_catalog() -> list[dict]:
    api = HfApi()
    mgr = ModelManager()
    results = []

    for entry in MILESTONE_A_CATALOG:
        rec = {
            "id": entry.id,
            "repo_id": entry.repo_id,
            "code_license": entry.code_license,
            "weight_license": entry.weight_license,
            "commercial_use_allowed": entry.commercial_use_allowed,
            "installed_locally": mgr.is_installed(entry.id),
            "hf_reachable": False,
            "hf_card_license": None,
            "hf_downloads": None,
            "hf_likes": None,
            "error": None,
        }
        try:
            info = api.model_info(entry.repo_id, timeout=8.0)
            rec["hf_reachable"] = True
            rec["hf_downloads"] = getattr(info, "downloads", None)
            rec["hf_likes"] = getattr(info, "likes", None)
            card = getattr(info, "card_data", None)
            if card is not None:
                rec["hf_card_license"] = getattr(card, "license", None)
        except Exception as exc:
            rec["error"] = str(exc)
        results.append(rec)

    return results


def run_cuda_sanity_check() -> dict:
    import torch

    if not torch.cuda.is_available():
        return {"cuda_available": False, "matmul_ms": None}

    torch.cuda.reset_peak_memory_stats()
    t0 = time.perf_counter()
    a = torch.randn((2048, 2048), device="cuda", dtype=torch.bfloat16)
    b = torch.randn((2048, 2048), device="cuda", dtype=torch.bfloat16)
    c = a @ b
    torch.cuda.synchronize()
    dt_ms = (time.perf_counter() - t0) * 1000.0
    peak_mb = torch.cuda.max_memory_allocated() / (1024**2)
    del a, b, c
    torch.cuda.empty_cache()
    return {
        "cuda_available": True,
        "device_name": torch.cuda.get_device_name(0),
        "bf16_matmul_2048_ms": round(dt_ms, 2),
        "peak_alloc_mb": round(peak_mb, 2),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Vocal Bitch Milestone A Validation Harness")
    parser.add_argument("--skip-hf", action="store_true", help="Skip network Hugging Face Hub metadata lookup")
    parser.add_argument("--out", type=Path, default=Path(__file__).parent / "milestone_a_report.json")
    args = parser.parse_args()

    hw = probe_hardware().to_dict()
    cuda_check = run_cuda_sanity_check()
    hf_rows = [] if args.skip_hf else inspect_hf_catalog()

    report = {
        "hardware": hw,
        "cuda_sanity": cuda_check,
        "catalog_check": hf_rows,
    }
    args.out.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
