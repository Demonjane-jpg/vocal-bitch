import asyncio
from fastapi.testclient import TestClient
from vb_ai.job_queue import JobQueue, JobStatus
from vb_ai.model_manager import ModelManager
from vb_ai.server import create_app


def test_server_requires_auth_and_reports_endpoints(tmp_path):
    app = create_app(expected_token="secret-token", model_manager=ModelManager(models_dir=tmp_path))
    client = TestClient(app)

    assert client.get("/health").status_code == 401
    r = client.get("/health", headers={"Authorization": "Bearer secret-token"})
    assert r.status_code == 200
    assert r.json()["ok"] is True

    hw = client.get("/hardware", headers={"Authorization": "Bearer secret-token"})
    assert hw.status_code == 200
    assert "ram_total_gb" in hw.json()

    mods = client.get("/models", headers={"Authorization": "Bearer secret-token"})
    assert mods.status_code == 200
    assert len(mods.json()["models"]) >= 6


def test_job_queue_lifecycle_and_cancellation():
    async def _run():
        jq = JobQueue()

        async def slow_job(rec):
            rec.stage = "Working"
            rec.progress = 0.25
            await asyncio.sleep(5)
            return {"done": True}

        rec = jq.submit("benchmark", slow_job)
        await asyncio.sleep(0.05)
        assert jq.cancel(rec.id) is True
        await asyncio.sleep(0.05)
        assert jq.get_job(rec.id)["status"] == JobStatus.CANCELLED.value

    asyncio.run(_run())
