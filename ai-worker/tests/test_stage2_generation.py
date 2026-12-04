from fastapi.testclient import TestClient

from vb_ai.backends.lyric_tools import analyze_lyrics, parse_performance_tags
from vb_ai.model_manager import ModelManager
from vb_ai.server import create_app


def test_lyric_performance_tag_parsing_and_syllables():
    raw = "[Whispered intro]\nShadows fall tonight\n[Explosive chorus]\nSinging louder in the light"
    tags, clean = parse_performance_tags(raw)
    assert tags == ["Whispered intro", "Explosive chorus"]
    assert "[Whispered intro]" not in clean
    assert "Shadows fall tonight" in clean

    info = analyze_lyrics(raw)
    assert info["line_count"] == 2
    assert info["lines"][0]["syllable_count"] >= 5


def test_generation_honestly_gates_uninstalled_models_and_nc_licenses(tmp_path):
    app = create_app(expected_token="tok", model_manager=ModelManager(models_dir=tmp_path))
    client = TestClient(app)
    hdr = {"Authorization": "Bearer tok"}

    # 1. Uninstalled commercial model returns honest model_not_installed
    r1 = client.post(
        "/generate/song",
        headers=hdr,
        json={"model_id": "acestep-v15-xl-turbo", "prompt": "Dark pop ballad"},
    )
    assert r1.status_code == 200
    assert r1.json()["status"] == "model_not_installed"

    # 2. NC model download without acknowledgment returns 403
    r2 = client.post(
        "/models/yue-s1-7b/download",
        headers=hdr,
        json={"acknowledge_non_commercial": False},
    )
    assert r2.status_code == 403

    # 3. Lyric analysis endpoint works locally
    r3 = client.post(
        "/lyrics/analyze",
        headers=hdr,
        json={"lyrics": "[Soft verse]\nCold wind blows\nCold wind blows\nCold wind blows"},
    )
    assert r3.status_code == 200
    assert r3.json()["performance_tags"] == ["Soft verse"]
