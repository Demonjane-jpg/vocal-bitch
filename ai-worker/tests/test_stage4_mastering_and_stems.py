from pathlib import Path
from fastapi.testclient import TestClient
import numpy as np
import soundfile as sf

from vb_ai.model_manager import ModelManager
from vb_ai.server import create_app
from vb_ai.voice_profiles import VoiceProfileManager


def _write_stereo_mix(path: Path, sr: int = 48000, duration_sec: float = 1.0) -> Path:
    n = int(sr * duration_sec)
    t = np.arange(n, dtype=np.float32) / float(sr)
    # Center vocal (800 Hz) + sub bass (80 Hz) + wide pan synth (1600 Hz)
    center_vox = 0.30 * np.sin(2.0 * np.pi * 800.0 * t)
    bass = 0.25 * np.sin(2.0 * np.pi * 80.0 * t)
    wide_l = 0.20 * np.sin(2.0 * np.pi * 1600.0 * t)
    wide_r = -wide_l
    stereo = np.stack([center_vox + bass + wide_l, center_vox + bass + wide_r], axis=1).astype(np.float32)
    sf.write(str(path), stereo, sr, subtype="PCM_16")
    return path


def test_stage4_stem_separation_transcode_and_milestone_d(tmp_path: Path):
    models_dir = tmp_path / "models"
    profiles_dir = tmp_path / "profiles"
    mix_wav = _write_stereo_mix(tmp_path / "mix.wav")
    stems_dir = tmp_path / "stems"

    app = create_app(
        expected_token="stage4-tok",
        model_manager=ModelManager(models_dir=models_dir),
        profile_manager=VoiceProfileManager(profiles_dir=profiles_dir),
    )
    client = TestClient(app)
    headers = {"Authorization": "Bearer stage4-tok"}

    # 1. Local dsp_fast 4-stem separation produces 4 real non-empty WAV stems
    res_fast = client.post(
        "/stems/separate",
        headers=headers,
        json={"source_wav_path": str(mix_wav), "output_dir": str(stems_dir), "mode": "dsp_fast"},
    )
    assert res_fast.status_code == 200
    body_fast = res_fast.json()
    assert body_fast["accepted"] is True and body_fast["status"] == "completed"
    for key in ("vocals", "bass", "drums", "other"):
        stem_path = Path(body_fast["stems"][key])
        assert stem_path.is_file() and stem_path.stat().st_size > 1024
        data, sr = sf.read(str(stem_path), dtype="float32")
        assert sr == 48000 and len(data) == 48000

    # 2. bs_roformer neural mode honestly gates when weights aren't installed
    res_neural = client.post(
        "/stems/separate",
        headers=headers,
        json={"source_wav_path": str(mix_wav), "output_dir": str(stems_dir), "mode": "bs_roformer"},
    )
    assert res_neural.status_code == 200
    assert res_neural.json()["accepted"] is False
    assert res_neural.json()["status"] == "model_not_installed"

    # 3. Built-in FLAC & OGG Vorbis transcoding via libsndfile
    out_flac = tmp_path / "master.flac"
    res_flac = client.post(
        "/audio/transcode",
        headers=headers,
        json={"input_wav_path": str(mix_wav), "output_path": str(out_flac), "format": "flac"},
    )
    assert res_flac.status_code == 200 and res_flac.json()["ok"] is True
    assert out_flac.is_file()
    flac_data, flac_sr = sf.read(str(out_flac), dtype="float32")
    assert flac_sr == 48000 and len(flac_data) == 48000

    out_ogg = tmp_path / "master.ogg"
    res_ogg = client.post(
        "/audio/transcode",
        headers=headers,
        json={"input_wav_path": str(mix_wav), "output_path": str(out_ogg), "format": "ogg"},
    )
    assert res_ogg.status_code == 200 and res_ogg.json()["ok"] is True
    assert out_ogg.is_file()
    ogg_data, ogg_sr = sf.read(str(out_ogg), dtype="float32")
    assert ogg_sr == 48000 and len(ogg_data) > 40000

    # 4. Milestone D routes validate missing WAV (400) and gate uninstalled models honestly
    bad_ext = client.post(
        "/generate/extend",
        headers=headers,
        json={"model_id": "acestep-v15-xl-turbo", "source_wav_path": str(tmp_path / "missing.wav")},
    )
    assert bad_ext.status_code == 400

    ext = client.post(
        "/generate/extend",
        headers=headers,
        json={"model_id": "acestep-v15-xl-turbo", "source_wav_path": str(mix_wav), "direction": "append", "duration_sec": 30},
    )
    assert ext.status_code == 200 and ext.json()["status"] == "model_not_installed"

    inp = client.post(
        "/generate/inpaint",
        headers=headers,
        json={"model_id": "acestep-v15-xl-turbo", "source_wav_path": str(mix_wav), "start_sec": 0.2, "end_sec": 0.6},
    )
    assert inp.status_code == 200 and inp.json()["status"] == "model_not_installed"

    cov = client.post(
        "/generate/cover",
        headers=headers,
        json={"model_id": "acestep-v15-xl-turbo", "source_wav_path": str(mix_wav), "style_strength": 0.7},
    )
    assert cov.status_code == 200 and cov.json()["status"] == "model_not_installed"
