"""Authenticated, replayable Server-Sent Events for durable worker task event logs."""
import asyncio
import json
import re
from collections.abc import AsyncIterator

from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy import select, func

from backend.api.auth import current_user
from backend.infrastructure.database.session import SessionLocal
from backend.models.conversation import Conversation
from backend.models.worker_task import WorkerTask
from backend.models.worker_task_event import WorkerTaskEvent
from backend.schemas.auth import CurrentUser
from backend.tasks.cancel import finish_cancelled, stop_waiting, streamed_text
from backend.worker_status import FINISHED

router = APIRouter(tags=["task events"])
MAX_CURSOR = 2**63 - 1
WAITING_POLL_SECONDS = 1.0
_CURSOR_RE = re.compile(r"(?:0|[1-9][0-9]{0,18})\Z")


def parse_cursor(value: str | None) -> int:
    if value is None:
        return 0
    value = value.strip()
    if not _CURSOR_RE.fullmatch(value):
        raise HTTPException(status_code=400, detail="Invalid Last-Event-ID")
    cursor = int(value)
    if cursor > MAX_CURSOR:
        raise HTTPException(status_code=400, detail="Invalid Last-Event-ID")
    return cursor


def _read_page(task_id: int, cursor: int, user_id: int):
    with SessionLocal() as session:
        task = session.scalar(select(WorkerTask).join(Conversation).where(
            WorkerTask.id == task_id, Conversation.user_id == user_id))
        if task is None:
            return None, []
        rows = session.scalars(select(WorkerTaskEvent).where(
            WorkerTaskEvent.worker_task_id == task_id, WorkerTaskEvent.sequence > cursor
        ).order_by(WorkerTaskEvent.sequence).limit(100)).all()
        return task.status, [(row.sequence, row.type, row.attempt, row.data) for row in rows]


def _events(task_id: int, cursor: int, user_id: int) -> AsyncIterator[str]:
    async def generate():
        nonlocal cursor
        while True:
            status, events = await asyncio.to_thread(_read_page, task_id, cursor, user_id)
            if status is None:
                return
            for sequence, event_type, attempt, data in events:
                cursor = sequence
                payload = {**data, "attempt": attempt}
                yield f"id: {sequence}\nevent: {event_type}\ndata: {json.dumps(payload, separators=(',', ':'))}\n\n"
            if status in FINISHED and len(events) < 100:
                return
            if not events:
                yield ": keep-alive\n\n"
                # A run paused for an approval can wait for hours: check less often.
                await asyncio.sleep(WAITING_POLL_SECONDS if status == "waiting" else 0.1)
    return generate()


@router.get("/worker-tasks/{task_id}/events")
def task_events(task_id: int, last_event_id: str | None = Header(None, alias="Last-Event-ID"),
                user: CurrentUser = Depends(current_user)):
    cursor = parse_cursor(last_event_id)
    with SessionLocal() as session:
        exists = session.scalar(select(func.count()).select_from(WorkerTask).join(Conversation).where(
            WorkerTask.id == task_id, Conversation.user_id == user.id))
    if not exists:
        raise HTTPException(status_code=404, detail="Task not found")
    return StreamingResponse(_events(task_id, cursor, user.id), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.post("/worker-tasks/{task_id}/cancel")
def cancel_task(task_id: int, user: CurrentUser = Depends(current_user)):
    """Stop a queued or running execution.

    A queued run ends at once. A running one becomes "cancelling": its worker interrupts
    the agent where it is, saves what it produced, and ends the run. If no worker holds
    the run anymore, it ends here with the text its events recorded.
    """
    with SessionLocal.begin() as session:
        # Locking the row serializes this with the worker, which locks it for every write.
        task = session.scalar(select(WorkerTask).join(Conversation).where(
            WorkerTask.id == task_id, Conversation.user_id == user.id).with_for_update(of=WorkerTask))
        if task is None:
            raise HTTPException(status_code=404, detail="Task not found")
        if task.status in FINISHED:
            raise HTTPException(status_code=409, detail="This run already finished")
        if task.status == "queued" and task.resume is None:
            finish_cancelled(session, task, text="", turn=None, was_running=False)
        elif task.status in ("waiting", "queued"):
            # Paused for an approval, or approved and not yet resumed: keep the turn so far.
            stop_waiting(session, task)
        elif task.status == "running":
            abandoned = session.scalar(select(WorkerTask.lease_expires_at < func.now()).where(WorkerTask.id == task.id))
            if abandoned:
                finish_cancelled(session, task, text=streamed_text(session, task), turn=None, was_running=True)
            else:
                task.status = "cancelling"
        return {"id": task.id, "status": task.status}
