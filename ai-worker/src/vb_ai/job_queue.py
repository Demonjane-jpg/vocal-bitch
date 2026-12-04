"""Async job management with measurable progress, stage reporting, and cancellation."""

from __future__ import annotations

import asyncio
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from enum import Enum
from typing import Awaitable, Callable, Dict
import uuid


class JobStatus(str, Enum):
    QUEUED = "queued"
    RUNNING = "running"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"


@dataclass
class JobRecord:
    id: str
    kind: str
    status: JobStatus = JobStatus.QUEUED
    progress: float = 0.0
    stage: str = "Queued"
    created_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    error: str | None = None
    result: dict | None = None

    def to_dict(self) -> dict:
        d = asdict(self)
        d["status"] = self.status.value
        return d


class JobQueue:
    def __init__(self) -> None:
        self._jobs: Dict[str, JobRecord] = {}
        self._tasks: Dict[str, asyncio.Task] = {}

    def list_jobs(self) -> list[dict]:
        return [j.to_dict() for j in self._jobs.values()]

    def get_job(self, job_id: str) -> dict | None:
        j = self._jobs.get(job_id)
        return j.to_dict() if j else None

    def submit(
        self,
        kind: str,
        coro_fn: Callable[[JobRecord], Awaitable[dict]],
    ) -> JobRecord:
        job_id = f"job_{uuid.uuid4().hex[:10]}"
        rec = JobRecord(id=job_id, kind=kind)
        self._jobs[job_id] = rec

        async def _runner() -> None:
            rec.status = JobStatus.RUNNING
            rec.stage = "Running"
            try:
                res = await coro_fn(rec)
                if rec.status != JobStatus.CANCELLED:
                    rec.result = res
                    rec.progress = 1.0
                    rec.stage = "Completed"
                    rec.status = JobStatus.COMPLETED
            except asyncio.CancelledError:
                rec.status = JobStatus.CANCELLED
                rec.stage = "Cancelled"
                raise
            except Exception as exc:
                rec.status = JobStatus.FAILED
                rec.stage = "Failed"
                rec.error = str(exc)

        self._tasks[job_id] = asyncio.create_task(_runner())
        return rec

    def cancel(self, job_id: str) -> bool:
        rec = self._jobs.get(job_id)
        task = self._tasks.get(job_id)
        if not rec or not task:
            return False
        if rec.status in (JobStatus.COMPLETED, JobStatus.FAILED, JobStatus.CANCELLED):
            return False
        rec.status = JobStatus.CANCELLED
        rec.stage = "Cancelling"
        task.cancel()
        return True
