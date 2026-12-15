"""Agent tool that lets the primary agent create delegated tasks."""
from __future__ import annotations

import os
from typing import Mapping

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from backend.models.conversation import Conversation
from backend.models.delegated_task import DelegatedTask
from backend.models.worker_task import WorkerTask
from backend.schemas.delegated_task import DelegatedTaskCreate
from backend.tasks.service import create_delegated_task, derive_status

MAX_ACTIVE_TASKS = 5
TRIGGER_KINDS = ("manual", "schedule", "once")

TASK_CREATION_PROMPT = """A create_task tool is available to create durable tasks on the user's behalf.
Use it only when the user explicitly asks you to create, schedule, or delegate a task. The task gets its own
conversation and runs independently; its result will not appear in this chat, so do not claim it finished here.
Never claim a task was created unless the tool call succeeds. Pass instructions as an argv-free natural-language
brief; never include credentials or secrets. Automatic subagents cannot create further tasks.
For a single run at a specific date and time use trigger_kind "once" with run_at; resolve relative dates
("tomorrow at 9") from the current local time in the user context. Use "schedule" only for recurring work."""

TOOL_DESCRIPTION = (
    "Create a durable task with its own conversation and subagent. "
    "Use only when the user explicitly asks to create or schedule a task. "
    "Supports manual execution, one-time runs at a date and time, and cron schedules; "
    "webhook triggers are configured in the Tasks UI."
)

TOOL_PARAMETERS = {
    "type": "object",
    "properties": {
        "title": {"type": "string", "minLength": 1, "maxLength": 200},
        "instructions": {"type": "string", "minLength": 1, "maxLength": 20000},
        "subagent_name": {"type": "string", "minLength": 1, "maxLength": 100},
        "trigger_kind": {"type": "string", "enum": list(TRIGGER_KINDS)},
        "schedule_cron": {"type": "string", "maxLength": 120, "description": "Five-field cron expression; required for schedule triggers."},
        "schedule_timezone": {"type": "string", "maxLength": 64, "description": "IANA timezone; defaults to the user's profile timezone."},
        "run_at": {
            "type": "string",
            "format": "date-time",
            "description": "ISO 8601 date and time for once triggers, e.g. 2026-12-24T09:00. Without an offset it is "
                           "read in schedule_timezone (or the user's timezone). Must be in the future.",
        },
    },
    "required": ["title", "instructions"],
    "additionalProperties": False,
}


def _enabled(values: Mapping[str, str]) -> bool:
    return values.get("AGENT_TASK_CREATION_ENABLED", "true").strip().lower() not in {"0", "false", "no", "off"}


def _validation_message(exc: ValidationError) -> str:
    parts = []
    for error in exc.errors()[:3]:
        location = ".".join(str(item) for item in error.get("loc", ())) or "input"
        parts.append(f"{location}: {error.get('msg', 'invalid value')}")
    return "; ".join(parts) or "Invalid task arguments"


def _active_task_count(session, user_id: int) -> int:
    pending_ids = set(session.scalars(
        select(WorkerTask.conversation_id)
        .join(Conversation, WorkerTask.conversation_id == Conversation.id)
        .where(Conversation.user_id == user_id, WorkerTask.status.in_(("queued", "running")))
        .distinct()
    ))
    tasks = session.scalars(select(DelegatedTask).where(DelegatedTask.user_id == user_id)).all()
    return sum(
        1 for task in tasks
        if (task.enabled and task.trigger_kind in ("schedule", "webhook"))
        or (task.enabled and task.trigger_kind == "once" and task.next_run_at is not None)
        or task.conversation_id in pending_ids
    )


def create_task_tool(
    *,
    user_id: int | None,
    conversation_id: int | None,
    environ: Mapping[str, str] | None = None,
    session_factory=None,
):
    """Return the create_task AgentTool, or None when disabled or not bound to a conversation."""
    values = os.environ if environ is None else environ
    if not _enabled(values) or user_id is None or conversation_id is None:
        return None
    if session_factory is None:
        from backend.infrastructure.database.session import SessionLocal
        session_factory = SessionLocal

    def handler(args: dict, context=None):
        if not isinstance(args, dict):
            raise ValueError("Task arguments must be an object")
        if args.get("trigger_kind") == "webhook":
            raise ValueError("webhook tasks cannot be created by the agent")
        try:
            payload = DelegatedTaskCreate.model_validate(args)
        except ValidationError as exc:
            raise ValueError(_validation_message(exc)) from exc
        if payload.trigger_kind == "webhook":
            raise ValueError("webhook tasks cannot be created by the agent")
        try:
            with session_factory.begin() as session:
                conversation = session.scalar(select(Conversation).where(
                    Conversation.id == conversation_id, Conversation.user_id == user_id
                ))
                if conversation is None:
                    raise ValueError("Conversation is not available for task creation")
                if session.scalar(select(DelegatedTask.id).where(DelegatedTask.conversation_id == conversation_id)) is not None:
                    raise ValueError("Subagents cannot create tasks")
                if _active_task_count(session, user_id) >= MAX_ACTIVE_TASKS:
                    raise ValueError(f"Active task limit reached ({MAX_ACTIVE_TASKS}); wait for a task to finish or pause/delete one")
                task, worker_tasks, _, _ = create_delegated_task(session, user_id, payload)
                return {
                    "id": task.id,
                    "title": task.title,
                    "trigger_kind": task.trigger_kind,
                    "status": derive_status(task, worker_tasks),
                    "conversation_id": task.conversation_id,
                    "next_run_at": task.next_run_at.isoformat() if task.next_run_at else None,
                }
        except ValueError:
            raise
        except SQLAlchemyError as exc:
            raise RuntimeError("Task could not be created") from exc

    from phoson_agent import AgentTool
    return AgentTool(
        name="create_task",
        description=TOOL_DESCRIPTION,
        parameters=TOOL_PARAMETERS,
        handler=handler,
        metadata={},
    )
