"""Deciding a pending approval, for the web app and for Telegram's buttons alike.

Deciding settles the approval and queues its paused run again; the run then resumes and
honors the decision. Errors carry an HTTP-like status and a message safe to show.
"""
from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from backend.integrations.engine.questions import ASK_USER, validate_answer
from backend.models.approval import Approval
from backend.models.worker_task import WorkerTask
from backend.tasks.cancel import add_event


class DecisionError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def decide(session: Session, approval_id: int, user_id: int, settle: Callable[[Approval], None]) -> Approval:
    """Settle a pending approval with `settle(approval)` inside the caller's transaction."""
    task_id = session.scalar(select(Approval.worker_task_id).where(Approval.id == approval_id, Approval.user_id == user_id))
    if task_id is None:
        raise DecisionError(404, "Approval not found")
    # Run first, then approval: the same order as the worker and the stop button, which
    # lock the run for every change, so a decision never races or deadlocks with them.
    task = session.scalar(select(WorkerTask).where(WorkerTask.id == task_id).with_for_update())
    approval = session.scalar(select(Approval).where(Approval.id == approval_id).with_for_update())
    if approval.status != "pending" or task is None or task.status != "waiting":
        raise DecisionError(409, "This approval was already decided")
    settle(approval)
    approval.decided_at = func.now()
    task.status = "queued"
    task.retry_after = None
    add_event(session, task, "approval.decided", {"approval_id": approval.id, "approved": approval.status != "rejected",
                                                  "answered": approval.status == "answered"})
    session.flush()
    return approval


def approve_or_reject(decision: str) -> Callable[[Approval], None]:
    """For questions, rejecting skips them; they are answered with `answer`."""
    def settle(approval: Approval) -> None:
        if approval.tool_name == ASK_USER and decision == "approve":
            raise DecisionError(422, "Answer the questions, or skip them")
        approval.status = "approved" if decision == "approve" else "rejected"
    return settle


def answer(answers: Mapping[str, Any]) -> Callable[[Approval], None]:
    def settle(approval: Approval) -> None:
        if approval.tool_name != ASK_USER:
            raise DecisionError(422, "This approval is not a question")
        try:
            approval.answer = validate_answer(approval.args, answers)
        except ValueError as exc:
            raise DecisionError(422, str(exc)) from None
        approval.status = "answered"
    return settle
