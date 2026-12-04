from pathlib import Path
from fastapi.testclient import TestClient
import soundfile as sf

from vb_ai.lora_manager import LoraManager
from vb_ai.model_manager import ModelManager
from vb_ai.server import create_app
from vb_ai.voice_profiles import VoiceProfileManager


def test_stage6_sounds_speech_and_visuals(tmp_path: Path):
    app = create_app(
        expected_token="stage6-tok",
        model_manager=ModelManager(models_dir=tmp_path / "models"),
        profile_manager=VoiceProfileManager(profiles_dir=tmp_path / "profiles"),
        lora_manager=LoraManager(lora_dir=tmp_path / "lora"),
    )
    client = TestClient(app)
    headers = {"Authorization": "Bearer stage6-tok"}

    # 1. Procedural SFX/Loop synthesis
    loop_wav = tmp_path / "drum_loop.wav"
    res_loop = client.post(
        "/sounds/generate",
        headers=headers,
        json={
            "preset": "drum_loop",
            "duration_sec": 2.0,
            "tempo_bpm": 120.0,
            "output_path": str(loop_wav),
            "mode": "procedural_dsp",
        },
    )
    assert res_loop.status_code == 200 and res_loop.json()["accepted"] is True
    assert loop_wav.is_file()
    data, sr = sf.read(str(loop_wav), dtype="float32")
    assert sr == 48000 and len(data) == 96000

    res_sfx_neural = client.post(
        "/sounds/generate",
        headers=headers,
        json={"preset": "riser", "duration_sec": 2.0, "output_path": str(tmp_path / "n.wav"), "mode": "neural"},
    )
    assert res_sfx_neural.status_code == 200 and res_sfx_neural.json()["status"] == "model_not_installed"

    # 2. Offline Windows SpeechSynthesizer TTS
    speech_wav = tmp_path / "spoken.wav"
    res_tts = client.post(
        "/speech/synthesize",
        headers=headers,
        json={
            "text": "Welcome to Vocal Bitch Stage Six.",
            "output_path": str(speech_wav),
            "rate": 0,
            "mode": "system_tts",
        },
    )
    assert res_tts.status_code == 200 and res_tts.json()["accepted"] is True
    assert speech_wav.is_file() and speech_wav.stat().st_size > 2048

    res_tts_neural = client.post(
        "/speech/synthesize",
        headers=headers,
        json={"text": "Hello", "output_path": str(tmp_path / "n2.wav"), "mode": "neural"},
    )
    assert res_tts_neural.status_code == 200 and res_tts_neural.json()["status"] == "model_not_installed"

    # 3. Audio-reactive Lyric Visuals Timeline
    res_vis = client.post(
        "/visuals/timeline",
        headers=headers,
        json={"wav_path": str(loop_wav), "lyrics_text": "Verse line one\nChorus drops now"},
    )
    assert res_vis.status_code == 200
    frames = res_vis.json()["frames"]
    assert len(frames) >= 18
    assert frames[0]["lyric"] == "Verse line one"
    assert frames[-1]["lyric"] == "Chorus drops now"
