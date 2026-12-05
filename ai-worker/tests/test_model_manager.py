import hashlib
from pathlib import Path
from vb_ai.model_manager import ModelManager, verify_sha256


def test_model_manager_never_fakes_uninstalled_models(tmp_path: Path):
    mgr = ModelManager(models_dir=tmp_path)
    models = mgr.list_models()
    assert len(models) >= 6
    # Verify no duplicate catalog IDs
    ids = [m["id"] for m in models]
    assert len(ids) == len(set(ids))
    assert all(m["installed"] is False for m in models)

    # Partial download (only config.json without model.safetensors) must NOT register as installed
    target = tmp_path / "acestep-v15-xl-turbo"
    target.mkdir(parents=True)
    (target / "config.json").write_text('{"model": "test"}', encoding="utf-8")
    assert mgr.is_installed("acestep-v15-xl-turbo") is False

    # Empty .safetensors (0 bytes) must still NOT register as installed
    (target / "model.safetensors").write_bytes(b"")
    assert mgr.is_installed("acestep-v15-xl-turbo") is False

    # Complete marker files register honestly as installed
    (target / "model.safetensors").write_bytes(b"real-checkpoint-bytes")
    assert mgr.is_installed("acestep-v15-xl-turbo") is True

    # Empty .cache dir on markerless model must NOT register as installed
    bs_dir = tmp_path / "bs-roformer"
    (bs_dir / ".cache").mkdir(parents=True)
    (bs_dir / ".cache" / "partial.lock").write_text("x", encoding="utf-8")
    assert mgr.is_installed("bs-roformer-viperx") is False

    # Verify license metadata flags CC-BY-NC model properly
    yue = [m for m in models if m["id"] == "yue-s1-7b"][0]
    assert yue["commercial_use_allowed"] is False


def test_sha256_verification(tmp_path: Path):
    f = tmp_path / "weights.bin"
    f.write_bytes(b"vocalbitch-test-weights")
    expected = hashlib.sha256(b"vocalbitch-test-weights").hexdigest()
    assert verify_sha256(f, expected) is True
    assert verify_sha256(f, "0" * 64) is False
    assert verify_sha256(f, "not-a-sha256") is False
    assert verify_sha256(tmp_path / "missing.bin", expected) is False
