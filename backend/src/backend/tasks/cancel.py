"""Finishing a run the user stopped: keep what it produced, then mark it cancelled."""
from __future__ import annotations

from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from backend.models.approval import Approval
from backend.models.conversation import Message
from backend.models.attachment import link_run_files
from backend.models.worker_task import WorkerTask
from backend.models.worker_task_event import WorkerTaskEvent


def add_event(session: Session, task: WorkerTask, kind: str, data: dict) -> None:
    sequence = (session.scalar(select(func.coalesce(func.max(WorkerTaskEvent.sequence), 0)).where(
        WorkerTaskEvent.worker_task_id == task.id)) or 0) + 1
    session.add(WorkerTaskEvent(worker_task_id=task.id, sequence=sequence, attempt=task.attempts, type=kind, data=data))


def streamed_text(session: Session, task: WorkerTask) -> str:
    """The text the run's latest attempt streamed, from its stored events."""
    deltas = session.scalars(select(WorkerTaskEvent.data).where(
        WorkerTaskEvent.worker_task_id == task.id, WorkerTaskEvent.attempt == task.attempts,
        WorkerTaskEvent.type == "assistant.delta",
    ).order_by(WorkerTaskEvent.sequence))
    return "".join(str(data.get("content", "")) for data in deltas)


def ran_tools(session: Session, task: WorkerTask) -> bool:
    return session.scalar(select(WorkerTaskEvent.id).where(
        WorkerTaskEvent.worker_task_id == task.id, WorkerTaskEvent.attempt == task.attempts,
        WorkerTaskEvent.type == "tool.started").limit(1)) is not None


def stop_waiting(session: Session, task: WorkerTask) -> None:
    """End a run paused for an approval: the approval lapses and the turn so far is kept."""
    for approval in session.scalars(select(Approval).where(
            Approval.worker_task_id == task.id, Approval.status == "pending").with_for_update()):
        approval.status = "cancelled"
        approval.decided_at = func.now()
    resume = task.resume or {}
    finish_cancelled(session, task, text=str(resume.get("text") or ""), turn=resume.get("turn"), was_running=True)


def finish_cancelled(session: Session, task: WorkerTask, *, text: str, turn: list[Any] | None, was_running: bool) -> None:
    """Store the stopped reply (if the run produced anything) and end the run.

    The caller holds the task row lock. The reply is kept even when it is only tool
    activity, so the conversation shows and remembers what the agent did.
    """
    if text or turn or (was_running and ran_tools(session, task)):
        message = Message(conversation_id=task.conversation_id, role="assistant", content=text,
                          stopped=True, turn=turn or None)
        session.add(message)
        session.flush()
        link_run_files(session, task.id, message.id)
    add_event(session, task, "task.cancelled", {"was_running": was_running})
    task.status = "cancelled"
    task.resume = None
    task.claim_token = None
    task.lease_expires_at = None
    task.retry_after = None
