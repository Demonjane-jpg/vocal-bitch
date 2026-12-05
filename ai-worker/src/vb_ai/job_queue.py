"""Async job management with measurable progress, stage reporting, bounded history, and cancellation."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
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


_TERMINAL_STATUSES = (JobStatus.COMPLETED, JobStatus.FAILED, JobStatus.CANCELLED)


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
        return {
            "id": self.id,
            "kind": self.kind,
            "status": self.status.value,
            "progress": float(self.progress),
            "stage": self.stage,
            "created_at": self.created_at,
            "error": self.error,
            "result": dict(self.result) if isinstance(self.result, dict) else self.result,
        }


class JobQueue:
    def __init__(self, max_history: int = 200) -> None:
        self._max_history = max(1, int(max_history))
        self._jobs: Dict[str, JobRecord] = {}
        self._tasks: Dict[str, asyncio.Task[None]] = {}
        self._cancel_hooks: Dict[str, Callable[[], None]] = {}

    def _evict_if_needed(self) -> None:
        if len(self._jobs) <= self._max_history:
            return
        terminal_ids = [jid for jid, rec in self._jobs.items() if rec.status in _TERMINAL_STATUSES]
        excess = len(self._jobs) - self._max_history
        for jid in terminal_ids[:excess]:
            self._jobs.pop(jid, None)
            self._tasks.pop(jid, None)
            self._cancel_hooks.pop(jid, None)

    def has_active_kind(self, kind: str) -> bool:
        for rec in list(self._jobs.values()):
            if rec.kind == kind and rec.status in (JobStatus.QUEUED, JobStatus.RUNNING):
                return True
        return False

    def list_jobs(self) -> list[dict]:
        return [j.to_dict() for j in list(self._jobs.values())]

    def get_job(self, job_id: str) -> dict | None:
        j = self._jobs.get(job_id)
        return j.to_dict() if j else None

    def submit(
        self,
        kind: str,
        coro_fn: Callable[[JobRecord], Awaitable[dict]],
        on_cancel: Callable[[], None] | None = None,
    ) -> JobRecord:
        # Resolve running loop BEFORE mutating _jobs so sync callers fail cleanly with zero zombie records.
        loop = asyncio.get_running_loop()

        job_id = f"job_{uuid.uuid4().hex[:16]}"
        while job_id in self._jobs:
            job_id = f"job_{uuid.uuid4().hex[:16]}"
        rec = JobRecord(id=job_id, kind=kind)

        async def _runner() -> None:
            if rec.status == JobStatus.CANCELLED:
                rec.stage = "Cancelled"
                return
            rec.status = JobStatus.RUNNING
            rec.stage = "Running"
            try:
                res = await coro_fn(rec)
                if rec.status == JobStatus.CANCELLED:
                    rec.stage = "Cancelled"
                else:
                    rec.result = res
                    rec.progress = 1.0
                    rec.stage = "Completed"
                    rec.status = JobStatus.COMPLETED
            except asyncio.CancelledError:
                rec.status = JobStatus.CANCELLED
                rec.stage = "Cancelled"
                raise
            except Exception as exc:
                if rec.status == JobStatus.CANCELLED:
                    rec.stage = "Cancelled"
                else:
                    rec.status = JobStatus.FAILED
                    rec.stage = "Failed"
                    rec.error = str(exc) or type(exc).__name__
            finally:
                self._tasks.pop(job_id, None)
                self._cancel_hooks.pop(job_id, None)
                self._evict_if_needed()

        coro = _runner()
        try:
            task = loop.create_task(coro)
        except BaseException:
            coro.close()
            raise

        def _on_done(t: asyncio.Task[None]) -> None:
            if t.cancelled() or rec.status == JobStatus.CANCELLED:
                rec.status = JobStatus.CANCELLED
                rec.stage = "Cancelled"
            self._tasks.pop(job_id, None)
            self._cancel_hooks.pop(job_id, None)
            self._evict_if_needed()

        self._jobs[job_id] = rec
        self._tasks[job_id] = task
        if on_cancel is not None:
            self._cancel_hooks[job_id] = on_cancel
        task.add_done_callback(_on_done)
        self._evict_if_needed()
        return rec

    def cancel(self, job_id: str) -> bool:
        rec = self._jobs.get(job_id)
        task = self._tasks.get(job_id)
        if not rec or not task:
            return False
        if rec.status in _TERMINAL_STATUSES:
            return False
        rec.status = JobStatus.CANCELLED
        rec.stage = "Cancelling"
        hook = self._cancel_hooks.get(job_id)
        if hook is not None:
            try:
                hook()
            except Exception:
                pass
        try:
            running_loop = asyncio.get_running_loop()
        except RuntimeError:
            running_loop = None
        task_loop = task.get_loop()
        if running_loop is task_loop:
            task.cancel()
        else:
            task_loop.call_soon_threadsafe(task.cancel)
        return True

    async def shutdown(self) -> None:
        active = list(self._tasks.items())
        for jid, _ in active:
            self.cancel(jid)
        if active:
            await asyncio.gather(*(t for _, t in active), return_exceptions=True)
