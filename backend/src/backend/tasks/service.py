"""Shared query and enqueue helpers for delegated tasks."""
from __future__ import annotations

import hashlib
import secrets
from datetime import datetime, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from backend.worker_status import FINISHED
from backend.agents.service import ensure_primary_agent, find_owned_agent
from backend.models.conversation import Conversation, Message
from backend.models.delegated_task import DelegatedTask
from backend.models.github import GitHubApp
from backend.models.user import UserPreferencesRecord
from backend.models.worker_task import WorkerTask
from backend.models.worker_task_event import WorkerTaskEvent
from backend.schemas.delegated_task import DelegatedTaskCreate, DelegatedTaskCreateResult, DelegatedTaskDetailView, TaskExecutionView
from backend.tasks.scheduling import next_run_at, normalize_timezone, resolve_run_at


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def enqueue_message(session: Session, conversation_id: int, content: str, payload: dict | None = None) -> tuple[Message, WorkerTask]:
    """Persist a user message and its worker job together inside the caller's transaction."""
    message = Message(conversation_id=conversation_id, role="user", content=content)
    session.add(message)
    session.flush()
    worker_task = WorkerTask(conversation_id=conversation_id, message_id=message.id,
                             status="queued", attempts=0, payload=payload or {})
    session.add(worker_task)
    session.flush()
    return message, worker_task


def create_delegated_task(
    session: Session,
    user_id: int,
    payload: DelegatedTaskCreate,
    *,
    now: datetime | None = None,
) -> tuple[DelegatedTask, list[WorkerTask], str | None, str | None]:
    """Create a task, its linked conversation, and (for manual tasks) its first run."""
    now = now or utcnow()
    agent = find_owned_agent(session, payload.agent_id, user_id) if payload.agent_id else ensure_primary_agent(session, user_id)
    if agent is None:
        raise ValueError("Agent not found")
    webhook_token: str | None = None
    webhook_path: str | None = None
    next_run = None
    timezone_name = payload.schedule_timezone
    if payload.trigger_kind == "schedule":
        timezone_name = timezone_name or user_timezone(session, user_id)
        try:
            next_run = next_run_at(payload.schedule_cron or "", timezone_name, after=now)
        except ValueError as exc:
            raise ValueError("Invalid schedule or timezone") from exc
    if payload.trigger_kind == "once":
        timezone_name = timezone_name or user_timezone(session, user_id)
        try:
            next_run = resolve_run_at(payload.run_at, timezone_name)
        except ValueError as exc:
            raise ValueError("Invalid schedule or timezone") from exc
        if next_run <= now:
            raise ValueError("run_at must be in the future")
    if payload.trigger_kind == "github" and session.scalar(select(GitHubApp.id).where(GitHubApp.user_id == user_id)) is None:
        raise ValueError("Set up the GitHub App in Integrations first")
    if payload.trigger_kind == "webhook":
        webhook_token = secrets.token_urlsafe(32)
        webhook_path = f"/api/webhooks/tasks/{webhook_token}"
    conversation = Conversation(user_id=user_id, title=payload.title)
    session.add(conversation)
    session.flush()
    task = DelegatedTask(
        user_id=user_id,
        conversation_id=conversation.id,
        title=payload.title,
        instructions=payload.instructions,
        agent_id=agent.id,
        trigger_kind=payload.trigger_kind,
        schedule_cron=payload.schedule_cron if payload.trigger_kind == "schedule" else None,
        schedule_timezone=timezone_name if payload.trigger_kind in ("schedule", "once") else None,
        next_run_at=next_run,
        webhook_token_digest=token_digest(webhook_token) if webhook_token else None,
        github_filter=payload.github_filter.model_dump() if payload.github_filter else None,
    )
    session.add(task)
    session.flush()
    worker_tasks: list[WorkerTask] = []
    if payload.trigger_kind == "manual":
        _, worker_task = enqueue_message(session, conversation.id, payload.instructions, {"trigger": "manual"})
        task.last_run_at = now
        worker_tasks = [worker_task]
    session.flush()
    session.refresh(task)
    return task, worker_tasks, webhook_token, webhook_path


def user_timezone(session: Session, user_id: int) -> str:
    record = session.get(UserPreferencesRecord, user_id)
    try:
        candidate = (record.preferences or {}).get("timezone") if record else None
    except (AttributeError, TypeError):
        candidate = None
    try:
        return normalize_timezone(candidate)
    except ValueError:
        return "UTC"


def find_owned_task(session: Session, task_id: int, user_id: int, *, for_update: bool = False) -> DelegatedTask | None:
    query = select(DelegatedTask).where(DelegatedTask.id == task_id, DelegatedTask.user_id == user_id)
    if for_update:
        query = query.with_for_update()
    return session.scalar(query)


def worker_tasks_for_conversation(session: Session, conversation_id: int) -> list[WorkerTask]:
    return list(session.scalars(select(WorkerTask).where(WorkerTask.conversation_id == conversation_id)
                               .order_by(WorkerTask.id)))


def derive_status(task: DelegatedTask, worker_tasks: list[WorkerTask]) -> str:
    statuses = [item.status for item in worker_tasks]
    if any(status == "waiting" for status in statuses):
        return "waiting"
    if any(status in ("running", "cancelling") for status in statuses):
        return "running"
    if any(status == "queued" for status in statuses):
        return "queued"
    if not task.enabled:
        return "paused"
    latest = worker_tasks[-1].status if worker_tasks else None
    if latest == "failed":
        return "failed"
    if latest == "cancelled" and task.trigger_kind == "manual":
        return "cancelled"
    if task.trigger_kind == "schedule":
        return "scheduled"
    if task.trigger_kind == "once" and task.next_run_at is not None:
        return "scheduled"
    if task.trigger_kind in ("webhook", "github"):
        return "listening"
    if latest == "done":
        return "completed"
    return "queued"


def task_view(task: DelegatedTask, worker_tasks: list[WorkerTask], *,
              webhook_token: str | None = None, webhook_path: str | None = None) -> DelegatedTaskCreateResult:
    # Older manual tasks may have no stored last_run_at; fall back to their latest job.
    last_run_at = task.last_run_at or (max(item.created_at for item in worker_tasks) if worker_tasks else None)
    return DelegatedTaskCreateResult(
        id=task.id,
        title=task.title,
        instructions=task.instructions,
        agent_id=task.agent_id,
        agent_name=task.agent.name,
        trigger_kind=task.trigger_kind,
        schedule_cron=task.schedule_cron,
        schedule_timezone=task.schedule_timezone,
        next_run_at=task.next_run_at,
        last_run_at=last_run_at,
        enabled=task.enabled,
        status=derive_status(task, worker_tasks),
        conversation_id=task.conversation_id,
        webhook_configured=task.webhook_token_digest is not None,
        github_filter=task.github_filter,
        webhook_token=webhook_token,
        webhook_path=webhook_path,
        created_at=task.created_at,
        updated_at=task.updated_at,
    )


def task_executions(session: Session, conversation_id: int) -> list[TaskExecutionView]:
    finished = select(
        WorkerTaskEvent.worker_task_id.label("worker_task_id"),
        func.max(WorkerTaskEvent.created_at).label("finished_at"),
    ).where(WorkerTaskEvent.type.in_(("assistant.completed", "task.failed"))) \
     .group_by(WorkerTaskEvent.worker_task_id).subquery()
    rows = session.execute(
        select(WorkerTask, Message.content, finished.c.finished_at)
        .join(Message, WorkerTask.message_id == Message.id)
        .outerjoin(finished, finished.c.worker_task_id == WorkerTask.id)
        .where(WorkerTask.conversation_id == conversation_id)
        .order_by(WorkerTask.id.desc())
    ).all()
    executions: list[TaskExecutionView] = []
    for worker_task, content, finished_at in rows:
        preview = " ".join((content or "").split())
        if len(preview) > 120:
            preview = preview[:117].rstrip() + "…"
        executions.append(TaskExecutionView(
            id=worker_task.id,
            status=worker_task.status,
            attempts=worker_task.attempts,
            created_at=worker_task.created_at,
            finished_at=finished_at if worker_task.status in FINISHED else None,
            prompt_preview=preview,
        ))
    return executions


def task_detail_view(session: Session, task: DelegatedTask) -> DelegatedTaskDetailView:
    base = task_view(task, worker_tasks_for_conversation(session, task.conversation_id))
    return DelegatedTaskDetailView(**base.model_dump(), executions=task_executions(session, task.conversation_id))


def utcnow() -> datetime:
    return datetime.now(timezone.utc)
