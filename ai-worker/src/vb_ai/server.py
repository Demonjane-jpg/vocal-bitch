"""Authenticated local FastAPI server for vb-ai-worker."""

from __future__ import annotations

import json
import secrets
import socket
from typing import Optional

from fastapi import Depends, FastAPI, Header, HTTPException
import uvicorn

from .hardware import probe_hardware
from .job_queue import JobQueue
from .model_manager import ModelManager


def create_app(expected_token: str, model_manager: ModelManager | None = None) -> FastAPI:
    app = FastAPI(title="Vocal Bitch Local AI Worker", version="0.1.0")
    mgr = model_manager or ModelManager()
    jobs = JobQueue()

    def require_auth(authorization: Optional[str] = Header(default=None)) -> None:
        if not authorization or authorization != f"Bearer {expected_token}":
            raise HTTPException(status_code=401, detail="Unauthorized")

    @app.get("/health")
    def health(_: None = Depends(require_auth)) -> dict:
        return {"ok": True, "version": "0.1.0"}

    @app.get("/hardware")
    def hardware(_: None = Depends(require_auth)) -> dict:
        return probe_hardware().to_dict()

    @app.get("/models")
    def models(capability: str | None = None, installed_only: bool = False, _: None = Depends(require_auth)) -> dict:
        if capability:
            items = mgr.find_by_capability(capability, installed_only=installed_only)
        else:
            items = mgr.list_models()
            if installed_only:
                items = [m for m in items if m["installed"]]
        return {"models_dir": str(mgr.models_dir), "models": items}

    @app.get("/jobs")
    def list_jobs(_: None = Depends(require_auth)) -> dict:
        return {"jobs": jobs.list_jobs()}

    @app.post("/jobs/{job_id}/cancel")
    def cancel_job(job_id: str, _: None = Depends(require_auth)) -> dict:
        return {"cancelled": jobs.cancel(job_id)}

    return app


def main() -> None:
    token = secrets.token_hex(24)
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()

    app = create_app(token)
    print(json.dumps({"ready": True, "port": port, "token": token, "version": "0.1.0"}), flush=True)
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")


if __name__ == "__main__":
    main()
