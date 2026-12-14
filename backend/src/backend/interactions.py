"""Synchronous broker between worker tool handlers and the user's thread.

Tool handlers (running in the worker) create a pending Approval or
AgentQuestion row, then poll until the user decides in the chat UI or the
deadline passes. The frontend discovers pending items by polling
``GET /users/me/interactions/pending`` while a reply is running; no SSE
channel is needed for the card to appear within a few seconds.
"""
import time
from datetime import datetime, timedelta, timezone

from backend.infrastructure.database.session import SessionLocal
from backend.models.interaction import AgentQuestion, Approval
from backend.models.task import Task

APPROVAL_TIMEOUT_SECONDS = 90
QUESTION_TIMEOUT_SECONDS = 120
POLL_INTERVAL_SECONDS = 0.5


class DbInteractionBroker:
    def __init__(self, user_id: int, task_id: int, conversation_id: int):
        self.user_id = user_id
        self.task_id = task_id
        self.conversation_id = conversation_id

    def request_sudo_approval(self, summary: str, detail: str = "") -> bool:
        """Create a pending sudo approval and wait for the user's decision."""
        expires = datetime.now(timezone.utc) + timedelta(seconds=APPROVAL_TIMEOUT_SECONDS)
        with SessionLocal.begin() as session:
            row = Approval(
                user_id=self.user_id, task_id=self.task_id, conversation_id=self.conversation_id,
                kind="sudo", summary=summary[:2000], detail=detail[:2000] or None,
                status="pending", expires_at=expires,
            )
            session.add(row)
            session.flush()
            approval_id = row.id
        return self._wait(Approval, approval_id, APPROVAL_TIMEOUT_SECONDS) == "approved"

    def ask_questions(self, questions: list[dict], title: str = "") -> dict | None:
        """Create a pending question set and wait for the user's answers."""
        expires = datetime.now(timezone.utc) + timedelta(seconds=QUESTION_TIMEOUT_SECONDS)
        payload = {"title": title, "questions": questions}
        with SessionLocal.begin() as session:
            row = AgentQuestion(
                user_id=self.user_id, task_id=self.task_id, conversation_id=self.conversation_id,
                payload=payload, status="pending", expires_at=expires,
            )
            session.add(row)
            session.flush()
            question_id = row.id
        if self._wait(AgentQuestion, question_id, QUESTION_TIMEOUT_SECONDS) != "answered":
            return None
        with SessionLocal() as session:
            row = session.get(AgentQuestion, question_id)
            return row.answer if row is not None else None

    def check_stop(self) -> None:
        """Raise if the user stopped this task (persisted flag, checked at tool boundaries)."""
        with SessionLocal() as session:
            task = session.get(Task, self.task_id)
            if task is not None and getattr(task, "stop_requested_at", None) is not None:
                raise RuntimeError("Execution stopped by the user")

    def _wait(self, model, row_id: int, timeout: float) -> str:
        deadline = time.monotonic() + timeout
        while True:
            with SessionLocal() as session:
                row = session.get(model, row_id)
                if row is None:
                    return "expired"
                if row.status != "pending":
                    return row.status
                task = session.get(Task, self.task_id)
                if task is not None and getattr(task, "stop_requested_at", None) is not None:
                    return "stopped"
            if time.monotonic() >= deadline:
                with SessionLocal.begin() as session:
                    row = session.get(model, row_id)
                    if row is not None and row.status == "pending":
                        row.status = "expired"
                        row.decided_at = datetime.now(timezone.utc)
                return "expired"
            time.sleep(POLL_INTERVAL_SECONDS)
