from pathlib import Path
from fastapi.testclient import TestClient
import numpy as np
import soundfile as sf

from vb_ai.lora_manager import LoraManager
from vb_ai.model_manager import ModelManager
from vb_ai.server import create_app
from vb_ai.voice_profiles import VoiceProfileManager


def _write_wav(path: Path, sr: int = 48000, dur: float = 1.5) -> Path:
    t = np.arange(int(sr * dur), dtype=np.float32) / float(sr)
    sig = 0.35 * np.sin(2.0 * np.pi * 261.63 * t)
    sf.write(str(path), sig, sr, subtype="PCM_16")
    return path


def test_lora_rights_dataset_audit_and_honest_gate(tmp_path: Path):
    wav_a = _write_wav(tmp_path / "take_a.wav")
    wav_b = _write_wav(tmp_path / "take_b.wav")

    app = create_app(
        expected_token="stage5-tok",
        model_manager=ModelManager(models_dir=tmp_path / "models"),
        profile_manager=VoiceProfileManager(profiles_dir=tmp_path / "profiles"),
        lora_manager=LoraManager(lora_dir=tmp_path / "lora"),
    )
    client = TestClient(app)
    headers = {"Authorization": "Bearer stage5-tok"}

    # 1. Must reject LoRA creation without rights confirmation (403)
    denied = client.post(
        "/lora",
        headers=headers,
        json={"name": "Unauthorized Style", "rights_confirmed": False},
    )
    assert denied.status_code == 403

    # 2. Create with rights confirmed
    created = client.post(
        "/lora",
        headers=headers,
        json={"name": "My Synth-Rock Style", "base_model_id": "acestep-v15-xl-sft", "rights_confirmed": True},
    )
    assert created.status_code == 200
    lid = created.json()["project"]["id"]

    # 3. Real WAV dataset audit computes SHA-256 and aggregate duration
    audited = client.post(
        f"/lora/{lid}/audit-dataset",
        headers=headers,
        json={"wav_paths": [str(wav_a), str(wav_b)]},
    )
    assert audited.status_code == 200
    manifest = audited.json()["project"]["dataset_manifest"]
    assert manifest["file_count"] == 2
    assert 2.9 <= manifest["total_duration_sec"] <= 3.1
    assert len(manifest["files"][0]["sha256"]) == 64

    # 4. Honest training gate when base weights aren't installed
    train = client.post(
        f"/lora/{lid}/train",
        headers=headers,
        json={"epochs": 10, "rank": 16},
    )
    assert train.status_code == 200
    assert train.json()["accepted"] is False
    assert train.json()["status"] == "base_model_not_installed"

    # 5. Clean deletion
    deleted = client.delete(f"/lora/{lid}", headers=headers)
    assert deleted.status_code == 200
    assert len(client.get("/lora", headers=headers).json()["projects"]) == 0


def test_conversational_producer_plans_executable_actions_and_history(tmp_path: Path):
    app = create_app(
        expected_token="stage5-tok",
        model_manager=ModelManager(models_dir=tmp_path / "models"),
        profile_manager=VoiceProfileManager(profiles_dir=tmp_path / "profiles"),
        lora_manager=LoraManager(lora_dir=tmp_path / "lora"),
    )
    client = TestClient(app)
    headers = {"Authorization": "Bearer stage5-tok"}

    res = client.post(
        "/producer/chat",
        headers=headers,
        json={
            "message": "Set 128 BPM A minor, give me pop vocals, streaming master, and add harmonies + lyrics",
            "project_context": {"tempoBpm": 120, "musicalKey": "C Minor"},
        },
    )
    assert res.status_code == 200
    body = res.json()
    action_types = {a["type"] for a in body["actions"]}
    assert "set_tempo_and_key" in action_types
    assert "apply_vocal_preset" in action_types
    assert "apply_mastering_preset" in action_types
    assert "add_track" in action_types
    assert body["lyrics_draft"] is not None

    bpm_act = next(a for a in body["actions"] if a["type"] == "set_tempo_and_key")
    assert bpm_act["tempoBpm"] == 128.0
    assert bpm_act["musicalKey"] == "A Minor"

    hist = client.get("/producer/history", headers=headers).json()["history"]
    assert len(hist) == 2

    cleared = client.delete("/producer/history", headers=headers)
    assert cleared.status_code == 200
    assert client.get("/producer/history", headers=headers).json()["history"] == []
