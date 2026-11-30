"""Authenticated, replayable Server-Sent Events for durable task event logs."""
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
from backend.models.task import Task
from backend.models.task_event import TaskEvent
from backend.schemas.auth import CurrentUser

router = APIRouter(tags=["task events"])
MAX_CURSOR = 2**63 - 1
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
        task = session.scalar(select(Task).join(Conversation).where(
            Task.id == task_id, Conversation.user_id == user_id))
        if task is None:
            return None, []
        rows = session.scalars(select(TaskEvent).where(
            TaskEvent.task_id == task_id, TaskEvent.sequence > cursor
        ).order_by(TaskEvent.sequence).limit(100)).all()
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
            if status in {"done", "failed"} and len(events) < 100:
                return
            if not events:
                yield ": keep-alive\n\n"
                await asyncio.sleep(0.1)
    return generate()


@router.get("/tasks/{task_id}/events")
def task_events(task_id: int, last_event_id: str | None = Header(None, alias="Last-Event-ID"),
                user: CurrentUser = Depends(current_user)):
    cursor = parse_cursor(last_event_id)
    with SessionLocal() as session:
        exists = session.scalar(select(func.count()).select_from(Task).join(Conversation).where(
            Task.id == task_id, Conversation.user_id == user.id))
    if not exists:
        raise HTTPException(status_code=404, detail="Task not found")
    return StreamingResponse(_events(task_id, cursor, user.id), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
