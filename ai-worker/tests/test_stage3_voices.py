from pathlib import Path
from fastapi.testclient import TestClient
import numpy as np
import soundfile as sf

from vb_ai.model_manager import ModelManager
from vb_ai.server import create_app
from vb_ai.voice_profiles import VoiceProfileManager


def _write_test_sine_wav(path: Path, freq_hz: float = 220.0, duration_sec: float = 2.0, sr: int = 48000) -> Path:
    t = np.arange(int(sr * duration_sec), dtype=np.float32) / float(sr)
    # Mix fundamental + mild harmonic so autocorrelation F0 matches clearly
    audio = 0.35 * np.sin(2.0 * np.pi * freq_hz * t) + 0.1 * np.sin(4.0 * np.pi * freq_hz * t)
    sf.write(str(path), audio, sr, subtype="PCM_16")
    return path


def test_voice_profile_requires_consent_and_analyzes_real_wav(tmp_path: Path):
    models_dir = tmp_path / "models"
    profiles_dir = tmp_path / "profiles"
    wav_path = _write_test_sine_wav(tmp_path / "vocal_220.wav", freq_hz=220.0, duration_sec=2.0)

    app = create_app(
        expected_token="stage3-tok",
        model_manager=ModelManager(models_dir=models_dir),
        profile_manager=VoiceProfileManager(profiles_dir=profiles_dir),
    )
    client = TestClient(app)
    headers = {"Authorization": "Bearer stage3-tok"}

    # 1. Must reject without consent_confirmed=True (403)
    denied = client.post(
        "/voice-profiles",
        headers=headers,
        json={"name": "Unauthorized Clone", "style_variant": "natural", "consent_confirmed": False},
    )
    assert denied.status_code == 403

    # 2. Must accept with consent_confirmed=True and persist on disk
    created = client.post(
        "/voice-profiles",
        headers=headers,
        json={
            "name": "My Lead Tenor",
            "style_variant": "rock",
            "consent_confirmed": True,
            "owner_declaration": "Self recording",
        },
    )
    assert created.status_code == 200
    profile = created.json()["profile"]
    pid = profile["id"]
    assert profile["consent_confirmed"] is True

    # 3. Real WAV acoustic F0 + duration profiling (~220 Hz = A3)
    analyzed = client.post(
        f"/voice-profiles/{pid}/analyze-reference",
        headers=headers,
        json={"wav_path": str(wav_path)},
    )
    assert analyzed.status_code == 200
    summary = analyzed.json()["profile"]["acoustic_summary"]
    assert 1.9 <= summary["duration_sec"] <= 2.1
    assert summary["median_f0_hz"] is not None
    assert abs(summary["median_f0_hz"] - 220.0) < 6.0
    assert "A3" in (summary["midi_range"] or "")
    assert summary["clipping_count"] == 0
    assert len(summary["warnings"]) >= 1  # < 5s reference triggers length notice

    # 4. Synthetic vocalists list includes clean and extreme vocal characters
    synth = client.get("/synthetic-vocalists", headers=headers)
    assert synth.status_code == 200
    vocalists = synth.json()["vocalists"]
    assert len(vocalists) >= 10
    all_techs = {tech for v in vocalists for tech in v["techniques"]}
    assert "fry_scream" in all_techs
    assert "false_cord_growl" in all_techs

    # 5. Voice conversion honestly reports missing weights when seed-vc-singing is not downloaded
    conv = client.post(
        "/voice-profiles/convert",
        headers=headers,
        json={"source_wav_path": str(wav_path), "target_id": pid, "model_id": "seed-vc-singing"},
    )
    assert conv.status_code == 200
    body = conv.json()
    assert body["accepted"] is False
    assert body["status"] == "model_not_installed"

    # 6. Delete profile cleanly
    deleted = client.delete(f"/voice-profiles/{pid}", headers=headers)
    assert deleted.status_code == 200
    listed = client.get("/voice-profiles", headers=headers).json()["profiles"]
    assert len(listed) == 0
