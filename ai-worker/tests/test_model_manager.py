from pathlib import Path
from vb_ai.model_manager import ModelManager, verify_sha256


def test_model_manager_never_fakes_uninstalled_models(tmp_path: Path):
    mgr = ModelManager(models_dir=tmp_path)
    models = mgr.list_models()
    assert len(models) >= 6
    assert all(m["installed"] is False for m in models)

    # Simulate real marker files for acestep-v15-xl-turbo
    target = tmp_path / "acestep-v15-xl-turbo"
    target.mkdir(parents=True)
    cfg = target / "config.json"
    cfg.write_text('{"model": "test"}', encoding="utf-8")
    assert mgr.is_installed("acestep-v15-xl-turbo") is True

    # Verify license metadata flags CC-BY-NC model properly
    yue = [m for m in models if m["id"] == "yue-s1-7b"][0]
    assert yue["commercial_use_allowed"] is False


def test_sha256_verification(tmp_path: Path):
    f = tmp_path / "weights.bin"
    f.write_bytes(b"vocalbitch-test-weights")
    import hashlib
    expected = hashlib.sha256(b"vocalbitch-test-weights").hexdigest()
    assert verify_sha256(f, expected) is True
    assert verify_sha256(f, "0" * 64) is False
