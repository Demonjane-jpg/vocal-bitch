"""Comprehensive security, event-loop, DSP, edge-case, and concurrency stress tests for vb-ai-worker."""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
import numpy as np
import pytest
import soundfile as sf

from vb_ai.backends.audio_export import transcode_audio
from vb_ai.backends.lyric_tools import analyze_lyrics, count_word_syllables
from vb_ai.backends.sound_and_speech import build_lyric_visual_timeline, generate_sound_effect
from vb_ai.backends.stem_separator import BS_ROFORMER_MODEL_ID, _separate_dsp_fast_sync
from vb_ai.job_queue import JobQueue, JobStatus
from vb_ai.lora_manager import LoraManager
from vb_ai.model_manager import ModelManager
from vb_ai.producer_agent import ProducerAgent
from vb_ai.server import create_app
from vb_ai.voice_profiles import VoiceProfileManager, analyze_vocal_reference


def _make_client(tmp_path: Path, token: str = "audit-secret-token") -> tuple[TestClient, dict[str, str], ModelManager]:
    mgr = ModelManager(models_dir=tmp_path / "models")
    app = create_app(
        expected_token=token,
        model_manager=mgr,
        profile_manager=VoiceProfileManager(profiles_dir=tmp_path / "profiles"),
        lora_manager=LoraManager(lora_dir=tmp_path / "lora"),
    )
    return TestClient(app), {"Authorization": f"Bearer {token}"}, mgr


def test_empty_token_rejected_and_docs_disabled(tmp_path: Path):
    with pytest.raises(ValueError):
        create_app(expected_token="", model_manager=ModelManager(models_dir=tmp_path))
    with pytest.raises(ValueError):
        create_app(expected_token="   ", model_manager=ModelManager(models_dir=tmp_path))

    client, hdr, _ = _make_client(tmp_path)
    assert client.get("/health").status_code == 401
    assert client.get("/health", headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert client.get("/docs").status_code == 404
    assert client.get("/openapi.json").status_code == 404
    assert client.get("/health", headers=hdr).json()["version"] == "1.0.0"


def test_async_routes_enqueue_jobs_without_no_event_loop_crash(tmp_path: Path):
    client, hdr, mgr = _make_client(tmp_path)

    # 1. Mark acestep-v15-xl-turbo installed so POST /generate/song actually calls jobs.submit()
    tdir = mgr.models_dir / "acestep-v15-xl-turbo"
    tdir.mkdir(parents=True)
    (tdir / "config.json").write_text("{}", encoding="utf-8")
    (tdir / "model.safetensors").write_bytes(b"weights")

    res = client.post(
        "/generate/song",
        headers=hdr,
        json={"model_id": "acestep-v15-xl-turbo", "prompt": "Synth pop track", "duration_sec": 30},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["accepted"] is True
    assert body["status"] == "queued"
    assert body["job_id"].startswith("job_")

    # Job honestly fails because acestep package / inference adapter is not installed (never fake COMPLETED)
    j = client.get(f"/jobs/{body['job_id']}", headers=hdr)
    assert j.status_code == 200
    assert j.json()["status"] in ("queued", "running", "failed")

    # 2. POST /models/{id}/download actually runs inside async event loop and enqueues cleanly
    def _fake_download(repo_id: str, local_dir: str, tqdm_class=None):
        p = Path(local_dir)
        p.mkdir(parents=True, exist_ok=True)
        (p / "config.json").write_text("{}", encoding="utf-8")
        return str(p)

    with patch("vb_ai.downloader.snapshot_download", side_effect=_fake_download):
        dl = client.post(
            "/models/diffrhythm-2/download",
            headers=hdr,
            json={"acknowledge_non_commercial": False},
        )
        assert dl.status_code == 200
        assert dl.json()["job_id"].startswith("job_")

    # 3. Unknown model returns 404 on DELETE
    assert client.delete("/models/nonexistent-model", headers=hdr).status_code == 404

    # 4. Capability validation rejects stem separator for text_to_song
    bad_cap = client.post(
        "/generate/song",
        headers=hdr,
        json={"model_id": BS_ROFORMER_MODEL_ID, "prompt": "Not a song model"},
    )
    assert bad_cap.status_code == 200
    assert bad_cap.json()["accepted"] is False
    assert bad_cap.json()["status"] == "unsupported_capability"


def test_job_queue_no_zombie_without_loop_and_bounded_history():
    jq = JobQueue(max_history=5)

    async def _noop(rec):
        return {"ok": True}

    with pytest.raises(RuntimeError):
        jq.submit("no_loop", _noop)
    assert jq.list_jobs() == []

    async def _fill():
        for i in range(12):
            jq.submit(f"j{i}", _noop)
        await asyncio.sleep(0.05)
        assert len(jq.list_jobs()) <= 5

        # Pre-start cancellation transitions cleanly to Cancelled stage
        async def _slow(rec):
            await asyncio.sleep(10)
            return {}

        rec = jq.submit("slow", _slow)
        assert jq.cancel(rec.id) is True
        await asyncio.sleep(0.02)
        info = jq.get_job(rec.id)
        assert info is not None and info["status"] == JobStatus.CANCELLED.value and info["stage"] == "Cancelled"
        await jq.shutdown()

    asyncio.run(_fill())


def test_path_traversal_and_id_aliasing_blocked(tmp_path: Path):
    client, hdr, _ = _make_client(tmp_path)

    # Create a real LoRA project and voice profile
    lr = client.post("/lora", headers=hdr, json={"name": "Legit", "rights_confirmed": True}).json()["project"]
    vp = client.post("/voice-profiles", headers=hdr, json={"name": "Legit", "consent_confirmed": True}).json()["profile"]

    # Attempt aliasing / traversal / manifest deletion (405 = router rejects bare /lora////)
    for bad_id in ["..", "///", f"{lr['id']}_dataset_manifest", f"{lr['id']}$$$", "..%2F" + lr["id"]]:
        assert client.delete(f"/lora/{bad_id}", headers=hdr).status_code in (400, 404, 405)
    for bad_id in ["..", "///", f"{vp['id']}!!!", "..%2F" + vp["id"]]:
        assert client.delete(f"/voice-profiles/{bad_id}", headers=hdr).status_code in (400, 404, 405)

    # Direct manager-level traversal/aliasing checks
    lm = LoraManager(lora_dir=tmp_path / "lora")
    vpm = VoiceProfileManager(profiles_dir=tmp_path / "profiles")
    for raw in ("", "..", "///", "../" + lr["id"], lr["id"] + "_dataset_manifest", lr["id"] + "$$$"):
        assert lm.get_project(raw) is None
        assert lm.delete_project(raw) is False
    for raw in ("", "..", "///", "../" + vp["id"], vp["id"] + "!!!"):
        assert vpm.get_profile(raw) is None
        assert vpm.delete_profile(raw) is False

    # Originals are still intact
    assert len(client.get("/lora", headers=hdr).json()["projects"]) == 1
    assert len(client.get("/voice-profiles", headers=hdr).json()["profiles"]) == 1


def test_powershell_tts_unicode_quote_injection_blocked(tmp_path: Path):
    client, hdr, _ = _make_client(tmp_path)
    pwn_marker = tmp_path / "PWNED.txt"
    out_wav = tmp_path / "safe_tts.wav"

    # Includes Unicode U+2019 curly apostrophe that bypassed ASCII single-quote escaping in PS 5.1!
    payload = f"Don\u2019t stop singing; $(New-Item '{pwn_marker}' -Force); `whoami` \"quoted\" 'single'"
    res = client.post(
        "/speech/synthesize",
        headers=hdr,
        json={"text": payload, "output_path": str(out_wav), "rate": 2, "mode": "system_tts"},
    )
    assert res.status_code == 200
    assert res.json()["accepted"] is True
    assert out_wav.is_file() and out_wav.stat().st_size > 1024
    assert not pwn_marker.exists(), "PowerShell command injection executed!"


def test_stem_separator_cola_edge_cases_and_bs_roformer_id(tmp_path: Path):
    # 1-sample WAV, short 500-sample WAV, odd 4500-sample WAV, 6-channel surround WAV, NaN WAV
    sr = 48000
    for n in (1, 500, 4500):
        t = np.arange(n, dtype=np.float32) / float(sr)
        sig = np.stack([0.2 * np.sin(2.0 * np.pi * 100.0 * t)] * 2, axis=1).astype(np.float32)
        wav = tmp_path / f"s_{n}.wav"
        sf.write(str(wav), sig, sr, subtype="FLOAT")
        stems, was_mono, orig_ch = _separate_dsp_fast_sync(wav, tmp_path / f"out_{n}")
        assert was_mono is False and orig_ch == 2
        bass, _ = sf.read(stems["bass"], dtype="float32")
        assert len(bass) == n
        assert np.all(np.isfinite(bass))
        # No 3.7x non-COLA edge blowup!
        assert float(np.max(np.abs(bass))) <= 0.30

    # 6-channel 5.1 surround WAV (center channel vocal at ch=2 preserved!)
    n = 4800
    t = np.arange(n, dtype=np.float32) / float(sr)
    surr = np.zeros((n, 6), dtype=np.float32)
    surr[:, 2] = 0.4 * np.sin(2.0 * np.pi * 600.0 * t)
    surr_wav = tmp_path / "surround.wav"
    sf.write(str(surr_wav), surr, sr, subtype="FLOAT")
    stems, _, orig_ch = _separate_dsp_fast_sync(surr_wav, tmp_path / "out_surr")
    assert orig_ch == 6
    vox, _ = sf.read(stems["vocals"], dtype="float32")
    assert float(np.max(np.abs(vox))) > 0.15

    # NaN WAV rejected cleanly with ValueError -> HTTP 400
    nan_wav = tmp_path / "nan.wav"
    sf.write(str(nan_wav), np.array([[0.1, float("nan")], [0.2, 0.3]], dtype=np.float32), sr, subtype="FLOAT")
    client, hdr, mgr = _make_client(tmp_path)
    r_nan = client.post(
        "/stems/separate",
        headers=hdr,
        json={"source_wav_path": str(nan_wav), "output_dir": str(tmp_path / "nan_out"), "mode": "dsp_fast"},
    )
    assert r_nan.status_code == 400

    # bs_roformer resolves catalog id bs-roformer-viperx properly!
    bs_dir = mgr.models_dir / "bs-roformer"
    bs_dir.mkdir(parents=True)
    (bs_dir / "model.ckpt").write_bytes(b"real-bytes")
    r_bs = client.post(
        "/stems/separate",
        headers=hdr,
        json={"source_wav_path": str(surr_wav), "output_dir": str(tmp_path / "bs_out"), "mode": "bs_roformer"},
    )
    assert r_bs.status_code == 200
    assert r_bs.json()["accepted"] is True
    assert r_bs.json()["job_id"].startswith("job_")


def test_bass_f0_detection_and_per_channel_clipping_and_nan(tmp_path: Path):
    sr = 48000
    t = np.arange(sr, dtype=np.float64) / float(sr)
    # 80 Hz bass sine (previously misreported as 1000.0 Hz!)
    bass_wav = tmp_path / "bass80.wav"
    sf.write(str(bass_wav), (0.35 * np.sin(2.0 * np.pi * 80.0 * t)).astype(np.float32), sr, subtype="PCM_24")
    summary = analyze_vocal_reference(bass_wav)
    assert summary["median_f0_hz"] is not None
    assert abs(summary["median_f0_hz"] - 80.0) < 2.0

    # Single-channel clip hidden by mono averaging (L=+1.0, R=-0.2 -> mono=0.4)
    clip_wav = tmp_path / "one_ch_clip.wav"
    stereo = np.zeros((4800, 2), dtype=np.float32)
    stereo[100:105, 0] = 1.0
    stereo[100:105, 1] = -0.2
    sf.write(str(clip_wav), stereo, sr, subtype="FLOAT")
    assert analyze_vocal_reference(clip_wav)["clipping_count"] == 5

    # NaN WAV raises ValueError
    nan_wav = tmp_path / "vp_nan.wav"
    sf.write(str(nan_wav), np.array([0.0, float("nan"), 0.1], dtype=np.float32), sr, subtype="FLOAT")
    with pytest.raises(ValueError):
        analyze_vocal_reference(nan_wav)

    # Corrupt non-WAV file -> HTTP 400 (not 500)
    bad_file = tmp_path / "fake.wav"
    bad_file.write_text("definitely not a wav file", encoding="utf-8")
    client, hdr, _ = _make_client(tmp_path)
    vp = client.post("/voice-profiles", headers=hdr, json={"name": "T", "consent_confirmed": True}).json()["profile"]
    assert client.post(
        f"/voice-profiles/{vp['id']}/analyze-reference",
        headers=hdr,
        json={"wav_path": str(bad_file)},
    ).status_code == 400


def test_lrc_timestamps_riser_precision_and_lyric_tools(tmp_path: Path):
    # 1. Riser uses float64 phase accumulation cleanly
    riser = tmp_path / "riser.wav"
    out = generate_sound_effect(ModelManager(tmp_path / "m"), "riser", 2.0, 120.0, str(riser), seed=7)
    assert out["accepted"] is True
    data, sr = sf.read(str(riser), dtype="float32")
    assert sr == 48000 and len(data) == 96000 and np.all(np.isfinite(data))

    # Unknown preset raises ValueError instead of silently synthesizing drone
    with pytest.raises(ValueError):
        generate_sound_effect(ModelManager(tmp_path / "m"), "unknown_fx", 1.0, 120.0, str(tmp_path / "u.wav"))

    # 2. LRC timestamps parsed properly in build_lyric_visual_timeline
    lrc = "[ti:Test]\n[offset:0]\n[00:00.50] First line\n[00:01.20] Second line\n"
    vis = build_lyric_visual_timeline(str(riser), lrc)
    assert vis["timed_lrc"] is True
    early = [f for f in vis["frames"] if f["time_sec"] < 0.45]
    mid = [f for f in vis["frames"] if 0.55 <= f["time_sec"] < 1.15]
    late = [f for f in vis["frames"] if f["time_sec"] >= 1.25]
    assert all(f["lyric"] == "" for f in early)
    assert all(f["lyric"] == "First line" for f in mid)
    assert all(f["lyric"] == "Second line" for f in late)

    # 3. Lyric tools skip blank tags, LRC timestamps, bare apostrophes
    info = analyze_lyrics("[   ]\n[00:12.34]\n[Verse]\n' '''' café beautiful\n")
    assert info["performance_tags"] == ["Verse"]
    assert info["lines"][0]["word_count"] == 2
    assert count_word_syllables("beautiful") == 3
    assert info["repeated_words"] == []


def test_producer_agent_word_boundaries_flat_keys_and_concurrency():
    agent = ProducerAgent(max_history=10)
    # Flat key preserves Bb casing; "warm master" must NOT trigger vocal_practice!
    r = agent.chat("Give me a warm master at 128.5 bpm in Bb minor and write a verse", {"tempoBpm": None, "musicalKey": None})
    act_types = [a["type"] for a in r["actions"]]
    widgets = [a.get("widgetType") for a in r["actions"] if a["type"] == "open_widget"]
    assert "vocal_practice" not in widgets
    tk = next(a for a in r["actions"] if a["type"] == "set_tempo_and_key")
    assert tk["musicalKey"] == "Bb Minor"
    assert tk["tempoBpm"] == 128.5
    assert "128.5 BPM" in tk["label"]
    # Same-turn lyrics draft reflects updated key and BPM!
    assert "Bb Minor" in (r["lyrics_draft"] or "")
    assert "128.5 BPM" in (r["lyrics_draft"] or "")
    assert "set_tempo_and_key" in act_types

    # "popular reverse cloud system" should NOT trigger pop/verse/loud/stem
    r2 = agent.chat("Review popular reverse cloud system human wrap")
    assert all(a.get("presetId") != "pop_radio" for a in r2["actions"])
    assert r2["lyrics_draft"] is None

    # Concurrent burst stays bounded at max_history=10
    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(lambda i: agent.chat(f"check {i} rock vocals", {"tempoBpm": float("nan")}), range(20)))
    assert len(agent.get_history()) == 10


def test_transcode_metadata_injection_and_inplace_safety(tmp_path: Path):
    src = tmp_path / "tone.wav"
    t = np.arange(4800, dtype=np.float32) / 48000.0
    sf.write(str(src), 0.2 * np.sin(2.0 * np.pi * 440.0 * t), 48000, subtype="PCM_16")
    # Atomic in-place overwrite keeps valid WAV
    res = transcode_audio(str(src), str(src), "wav", bit_depth=24, metadata={"title": "Test Song"})
    assert res["ok"] is True and res["bytes"] > 4800
    # Unsupported format does not create missing parent directory
    missing_dir = tmp_path / "never_created" / "out.xyz"
    with pytest.raises(ValueError):
        transcode_audio(str(src), str(missing_dir), "xyz")
    assert not missing_dir.parent.exists()
