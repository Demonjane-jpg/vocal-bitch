from pathlib import Path
from fastapi.testclient import TestClient
import numpy as np
import soundfile as sf

from vb_ai.lora_manager import LoraManager
from vb_ai.model_manager import ModelManager
from vb_ai.server import create_app
from vb_ai.voice_profiles import VoiceProfileManager


def _write_quiet_headset_vocal(path: Path, sr: int = 48000, dur: float = 1.5) -> Path:
    n = int(sr * dur)
    t = np.arange(n, dtype=np.float32) / float(sr)
    env = ((t > 0.2) & (t < 1.3)).astype(np.float32)
    sig = env * (
        0.018 * np.sin(2.0 * np.pi * 190.0 * t)
        + 0.006 * np.sin(2.0 * np.pi * 580.0 * t)
        + 0.003 * np.sin(2.0 * np.pi * 2900.0 * t)
    )
    stereo = np.stack([sig, sig], axis=1).astype(np.float32)
    sf.write(str(path), stereo, sr, subtype="PCM_24")
    return path


def test_vocal_enhancer_lyrics_gen_voices_and_transform_contracts(tmp_path: Path):
    app = create_app(
        expected_token="enh-tok",
        model_manager=ModelManager(models_dir=tmp_path / "models"),
        profile_manager=VoiceProfileManager(profiles_dir=tmp_path / "profiles"),
        lora_manager=LoraManager(lora_dir=tmp_path / "lora"),
    )
    client = TestClient(app)
    hdr = {"Authorization": "Bearer enh-tok"}
    src_wav = _write_quiet_headset_vocal(tmp_path / "quiet_mic.wav")

    # 1. Honest gate when LavaSR ONNX weights are absent in isolated tmp models_dir
    r_gate = client.post(
        "/audio/enhance-vocal",
        headers=hdr,
        json={"input_wav_path": str(src_wav), "output_path": str(tmp_path / "n.wav"), "mode": "neural"},
    )
    assert r_gate.status_code == 200 and r_gate.json()["status"] == "model_not_installed"

    # 2. Auto/DSP mode rescues quiet muddy vocal cleanly & non-destructively
    out_dsp = tmp_path / "enhanced_dsp.wav"
    r_dsp = client.post(
        "/audio/enhance-vocal",
        headers=hdr,
        json={"input_wav_path": str(src_wav), "output_path": str(out_dsp), "mode": "auto", "strength": 0.8},
    )
    assert r_dsp.status_code == 200
    body = r_dsp.json()
    assert body["accepted"] is True and out_dsp.is_file()
    assert body["output_metrics"]["active_rms_db"] > body["input_metrics"]["active_rms_db"] + 10.0
    assert body["output_metrics"]["peak_db"] <= -1.2

    # 3. hdemucs honest gate when isolated models_dir has no cached weights
    r_hd = client.post(
        "/stems/separate",
        headers=hdr,
        json={"source_wav_path": str(src_wav), "output_dir": str(tmp_path / "stems"), "mode": "hdemucs"},
    )
    assert r_hd.status_code == 200 and r_hd.json()["status"] == "model_not_installed"

    # 4. Producer status + offline lyric generator + enhance_vocal trigger
    st = client.get("/producer/status", headers=hdr).json()
    assert st["engine"] == "rule_planner" and st["llm_installed"] is False

    chat = client.post(
        "/producer/chat",
        headers=hdr,
        json={"message": "My headset vocal is muffled and quiet"},
    ).json()
    assert any(a["type"] == "enhance_vocal" for a in chat["actions"])

    lyr = client.post(
        "/lyrics/generate",
        headers=hdr,
        json={"topic": "city lights", "genre": "Pop", "tempo_bpm": 124, "musical_key": "G Major"},
    ).json()
    assert "[Chorus" in lyr["lyrics"] and lyr["analysis"]["line_count"] >= 4

    # 5. Speech voices catalog
    v = client.get("/speech/voices", headers=hdr).json()
    assert v["kokoro_installed"] is False and len(v["voices"]) >= 10

    # 6. Local DSP character/formant voice transform produces valid stereo WAV
    out_xf = tmp_path / "aurora.wav"
    xf = client.post(
        "/voice-profiles/transform",
        headers=hdr,
        json={
            "source_wav_path": str(src_wav),
            "target_id": "aurora_pop",
            "output_path": str(out_xf),
            "pitch_shift_semitones": 2,
        },
    ).json()
    assert xf["accepted"] is True and xf["mode"] == "dsp_character" and out_xf.is_file()
    xf_data, xf_sr = sf.read(str(out_xf), dtype="float32")
    assert xf_sr == 48000 and xf_data.ndim == 2 and xf_data.shape[1] == 2

    # 7. New musical SFX/beat presets render cleanly
    for preset in ("trap_beat", "lofi_beat", "pop_chords", "synth_bass"):
        p_out = tmp_path / f"{preset}.wav"
        rs = client.post(
            "/sounds/generate",
            headers=hdr,
            json={"preset": preset, "duration_sec": 1.0, "tempo_bpm": 120.0, "output_path": str(p_out)},
        ).json()
        assert rs["accepted"] is True and p_out.is_file()
