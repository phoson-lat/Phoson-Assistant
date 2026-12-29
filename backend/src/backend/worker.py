"""Durable asynchronous task worker."""
from __future__ import annotations

import asyncio
import logging
import inspect
import json
import mimetypes
import re
import signal
import time
import uuid
from urllib.parse import unquote
from datetime import datetime, timedelta, timezone
from typing import Any, Mapping

from sqlalchemy import and_, case, exists, func, select, update

from backend import proactivity, safety, suggestions
from backend.events import pipeline
from backend.github import tunnel
from backend.infrastructure.database.session import SessionLocal
from backend.agents.memory import read_memory, topics as memory_topics
from backend.worker_status import FINISHED
from backend.agents.service import ensure_primary_agent, list_agents
from backend.integrations.engine import AgentProfile, EngineConfig, EngineRuntime
from backend import browser_live, memory_learning
from backend.agents.notes_tool import note_line, notes_of
from backend.api.attachments import attachments_dir, safe_filename
from backend.integrations.engine.sandbox_tools import (
    IMAGE_TYPES, MAX_SHARED_BYTES, SHARING_TOOLS, SandboxClient, new_client, sandbox_settings, shared_path,
)
from backend.models.attachment import MessageAttachment, link_run_files
from backend.models.conversation import Conversation, Message
from backend.models.agent_model import UserAgentModel
from backend.models.delegated_task import DelegatedTask
from backend.models.provider_connection import ProviderConnection
from backend.api.provider_connections import _safe_url
from cryptography.fernet import Fernet, InvalidToken
import os
from backend.models.worker_task import WorkerTask
from backend.models.worker_task_event import WorkerTaskEvent
from backend.models.user import User, UserPreferencesRecord
from backend.tasks.scheduling import next_run_at
from backend.approvals.catalog import user_policies
from backend.integrations.engine.approval import (
    CANCELLED_TOOL_RESULT, DENIED_LABEL, MAX_APPROVAL_ARGS_CHARS, REJECTED_LABEL, REJECTED_RESULT, denied_result,
)
from backend.integrations.engine.questions import ASK_USER, SKIPPED_RESULT, format_answers, normalize_questions
from backend.integrations.engine.turns import EDIT_ARGS_PREVIEW_CHARS, EDIT_TOOLS, clip_result
from backend.models.approval import Approval
from backend.tasks.cancel import finish_cancelled, ran_tools as task_ran_tools, streamed_text
from backend.tasks.service import enqueue_message
from backend.usage import record_usage

logger = logging.getLogger(__name__)
MAX_ATTEMPTS = 3
DEFAULT_LEASE_SECONDS = 300
# A run renews its lease this often, so a long run is not taken for a dead worker's.
LEASE_RENEW_SECONDS = 60
# How long one run may take, in seconds (PHOSON_AGENT_RUN_TIMEOUT; 0 means no limit).
DEFAULT_RUN_TIMEOUT = 3600
# Seconds to wait before the second and third attempts; later attempts reuse the last delay.
RETRY_DELAYS = (10, 60)
# How long the worker loop waits after an unexpected error (for example, the database
# is not migrated or reachable yet) before trying again.
LOOP_ERROR_BACKOFF = 5.0
FAILURE_DETAIL_CHARS = 300
INTERRUPTED = "The worker stopped before finishing this reply."
# How often a running attempt checks whether the user stopped it.
CANCEL_POLL_SECONDS = 0.25
# How often event bodies past their retention are erased.
EVENT_CLEANUP_SECONDS = 3600
_SECRET_RE = re.compile(r"(sk-[A-Za-z0-9_-]{8,}|Bearer\s+\S+|(?:api[_-]?key|token|secret)\s*[=:]\s*\S+)", re.IGNORECASE)


def _failure_detail(error: BaseException) -> str:
    """A short, secret-redacted description of a failure for logs and the owner's event log."""
    text = " ".join(str(error).split()) or type(error).__name__
    return _SECRET_RE.sub("[redacted]", text)[:FAILURE_DETAIL_CHARS]


def _next_sequence(session: Any, task_id: int) -> int:
    return (session.scalar(select(func.coalesce(func.max(WorkerTaskEvent.sequence), 0)).where(WorkerTaskEvent.worker_task_id == task_id)) or 0) + 1


def _event(session: Any, task_id: int, attempt: int, kind: str, data: dict) -> None:
    session.add(WorkerTaskEvent(worker_task_id=task_id, sequence=_next_sequence(session, task_id),
                          attempt=attempt, type=kind, data=data))


def _has_resume():
    # A JSON column can hold SQL NULL or a JSON null; only an object is a saved run.
    return func.jsonb_typeof(WorkerTask.resume) == "object"


def _claim(lease_seconds: int = DEFAULT_LEASE_SECONDS) -> tuple[int, str] | None:
    """Atomically claim the oldest eligible task, preserving conversation order."""
    token = uuid.uuid4().hex
    with SessionLocal.begin() as session:
        # A crash during the final attempt must not leave a task running forever, and an
        # attempt that already ran tools must not be repeated: their effects are unknown.
        ran_tools = exists(select(WorkerTaskEvent.id).where(
            WorkerTaskEvent.worker_task_id == WorkerTask.id,
            WorkerTaskEvent.attempt == WorkerTask.attempts,
            WorkerTaskEvent.type == "tool.started",
        ))
        expired_final = session.scalars(select(WorkerTask).where(
            WorkerTask.status == "running", WorkerTask.lease_expires_at < func.now(),
            (WorkerTask.attempts >= MAX_ATTEMPTS) | ran_tools,
        ).with_for_update(skip_locked=True)).all()
        for expired in expired_final:
            reason = "lease_expired" if expired.attempts >= MAX_ATTEMPTS else "interrupted_after_tools"
            if task_ran_tools(session, expired):
                # Like any failure after tools: keep what its events recorded as the reply.
                message = Message(conversation_id=expired.conversation_id, role="assistant", content=streamed_text(session, expired),
                                  turn=(expired.resume or {}).get("turn") or None, failure=INTERRUPTED)
                session.add(message)
                session.flush()
                link_run_files(session, expired.id, message.id)
            _event(session, expired.id, expired.attempts, "task.failed", {"reason": reason})
            logger.warning("WorkerTask lease expired task_id=%s attempt=%s reason=%s", expired.id, expired.attempts, reason)
            expired.status = "failed"
            expired.resume = None
            expired.claim_token = None
            expired.lease_expires_at = None
        # A run the user stopped whose worker died before saving it: keep what its events recorded.
        for abandoned in session.scalars(select(WorkerTask).where(
            WorkerTask.status == "cancelling", WorkerTask.lease_expires_at < func.now(),
        ).with_for_update(skip_locked=True)).all():
            finish_cancelled(session, abandoned, text=streamed_text(session, abandoned), turn=None, was_running=True)
        # Correlated form: a task is eligible only if no earlier nonterminal task
        # in the same conversation exists, whatever attempt that one is on.
        earlier = WorkerTask.__table__.alias("earlier_task")
        earlier_pending = exists(select(earlier.c.id).where(
            earlier.c.conversation_id == WorkerTask.conversation_id,
            earlier.c.message_id < WorkerTask.message_id,
            earlier.c.status.notin_(tuple(FINISHED)),
        ))
        candidate = select(WorkerTask.id).where(
            (((WorkerTask.status == "queued") & (WorkerTask.retry_after.is_(None) | (WorkerTask.retry_after <= func.now())))
             | ((WorkerTask.status == "running") & (WorkerTask.lease_expires_at < func.now()))),
            # A decided approval continues its attempt, so it runs even when that was the last one.
            (WorkerTask.attempts < MAX_ATTEMPTS) | ((WorkerTask.status == "queued") & _has_resume()),
            ~earlier_pending,
        ).order_by(WorkerTask.created_at, WorkerTask.id).with_for_update(skip_locked=True).limit(1)
        task_id = session.scalar(candidate)
        if task_id is None:
            return None
        # A run resuming after an approval continues its attempt rather than starting over.
        result = session.execute(update(WorkerTask).where(WorkerTask.id == task_id).values(
            status="running", attempts=case((WorkerTask.resume.is_(None), WorkerTask.attempts + 1), else_=WorkerTask.attempts),
            claim_token=token,
            lease_expires_at=func.now() + timedelta(seconds=lease_seconds), retry_after=None,
        ))
        if result.rowcount != 1:
            return None
        task = session.scalar(select(WorkerTask).where(WorkerTask.id == task_id).with_for_update())
        _event(session, task_id, task.attempts, "attempt.started" if task.resume is None else "attempt.resumed", {})
        return task_id, token


def _task_engine_config(task_id: int, token: str) -> EngineConfig | None:
    """Load credentials; serialize ChatGPT rotating-token refresh by connection row."""
    with SessionLocal.begin() as session:
        row = session.execute(select(Conversation.id, Conversation.user_id, WorkerTask.payload).join(
            WorkerTask, WorkerTask.conversation_id == Conversation.id
        ).where(WorkerTask.id == task_id, WorkerTask.claim_token == token)).one_or_none()
        if row is None:
            raise RuntimeError("Task is no longer claimed by this worker")
        conversation_id, user_id, payload = row
        trigger = (payload or {}).get("trigger")
        read_only = trigger in proactivity.TRIGGERS
        memory_only = trigger in memory_learning.TRIGGERS
        memory_author = memory_learning.TIDY_AUTHOR if trigger == memory_learning.TIDY else "agent"
        delegated = session.scalar(select(DelegatedTask).where(DelegatedTask.conversation_id == conversation_id))
        pending = () if delegated else tuple(note_line(item.id, item.content) for item in notes_of(session, user_id))
        # A task runs as the agent that owns it; any other conversation is the user's chat with the primary agent.
        owner = delegated.agent if delegated else ensure_primary_agent(session, user_id)
        agent = _profile(owner, memory=read_memory(session, owner.id).content,
                             topics=tuple((item.name, item.content.strip().split("\n", 1)[0].lstrip("# "))
                                          for item in memory_topics(session, owner.id)))
        agent_id = owner.id
        tool_policies = user_policies(session, user_id)
        task_instructions = delegated.instructions if delegated else ""
        # Only the primary agent delegates, so only it needs to know the rest of the team.
        team = () if delegated else tuple(_profile(item) for item in list_agents(session, user_id) if item.id != owner.id)
        model, connection, reasoning_effort = _agent_model(session, owner, user_id)
        provider, connection_id, base_url = connection.provider, connection.id, connection.base_url
        encrypted = connection.encrypted_api_key
        user = session.get(User, user_id)
        display_name = user.display_name if user else ""
        pref_record = session.get(UserPreferencesRecord, user_id)
        try:
            timezone = (pref_record.preferences or {}).get("timezone", "UTC") if pref_record else "UTC"
        except (AttributeError, TypeError):
            timezone = "UTC"
        context = {"display_name": display_name or "", "timezone": timezone or "UTC"}
    if provider == "chatgpt":
        from backend.integrations.chatgpt_credentials import get_chatgpt_tokens
        tokens = get_chatgpt_tokens(connection_id, user_id)
        return EngineConfig(model=model, api_key=tokens.access_token, provider=provider,
                            base_url=_safe_url(base_url, provider), account_id=tokens.account_id, context=context,
                            agent=agent, task_instructions=task_instructions, team=team, agent_id=agent_id,
                            user_id=user_id, conversation_id=conversation_id,
                            allow_task_creation=delegated is None, read_only=read_only, memory_only=memory_only,
                            memory_author=memory_author, notes=pending, tool_policies=tool_policies,
                            reasoning_effort=reasoning_effort)
    api_key = ""
    if encrypted:
        key = os.getenv("PHOSON_CREDENTIAL_KEY")
        if not key:
            raise RuntimeError("Credential encryption is not configured")
        try:
            api_key = Fernet(key.encode("ascii")).decrypt(encrypted.encode()).decode()
        except (ValueError, UnicodeEncodeError, InvalidToken) as exc:
            raise RuntimeError("Provider credential could not be decrypted") from exc
    elif provider not in {"ollama", "vllm"}:
        raise RuntimeError("Selected provider connection has no API key")
    return EngineConfig(model=model, api_key=api_key, provider=provider,
                        base_url=_safe_url(base_url, provider), context=context,
                        agent=agent, task_instructions=task_instructions, team=team, agent_id=agent_id,
                        user_id=user_id, conversation_id=conversation_id,
                        allow_task_creation=delegated is None, read_only=read_only, memory_only=memory_only,
                        memory_author=memory_author, notes=pending, tool_policies=tool_policies,
                            reasoning_effort=reasoning_effort)


def _agent_model(session, owner, user_id: int) -> tuple[str, ProviderConnection, str | None]:
    """The agent's own provider and model, or the user's default model; and its reasoning effort.

    The primary agent always uses the default, which the chat model picker changes. The
    effort chosen there goes with the default model only: another model may not take it.
    """
    if not owner.is_primary and owner.provider_connection_id is not None and owner.model:
        connection = session.scalar(select(ProviderConnection).where(
            ProviderConnection.id == owner.provider_connection_id, ProviderConnection.user_id == user_id))
        if connection is not None:
            return owner.model, connection, None
    row = session.execute(select(UserAgentModel.model, ProviderConnection, UserAgentModel.reasoning_effort).join(
        ProviderConnection, ProviderConnection.id == UserAgentModel.provider_connection_id
    ).where(UserAgentModel.user_id == user_id)).one_or_none()
    if row is None:
        raise RuntimeError("No agent model is configured for task owner")
    return row[0], row[1], row[2]


def _profile(agent, memory: str = "", topics: tuple[tuple[str, str], ...] = ()) -> AgentProfile:
    return AgentProfile(name=agent.name, role=agent.role, instructions=agent.instructions, goals=agent.goals, memory=memory,
                        topics=topics)


def _stage_attachments(attachments: list[MessageAttachment]) -> set[int]:
    """Copy files into the sandbox home; returns the ids copied. A failure leaves a file out."""
    try:
        settings = sandbox_settings()
    except ValueError:
        settings = None
    if settings is None or not attachments:
        return set()
    copied = set()
    with new_client() as client:
        sandbox = SandboxClient(settings, client)
        for item in attachments:
            try:
                sandbox.write(item.sandbox_path, (attachments_dir() / item.storage_path).read_bytes())
                copied.add(item.id)
            except (OSError, RuntimeError, ValueError) as exc:
                logger.warning("Could not copy attachment %s into the sandbox: %s", item.id, type(exc).__name__)
    return copied


def _attachment_note(item: MessageAttachment, available: bool) -> str:
    if not available:
        return f"[Attached file: {item.filename} ({item.mime_type}). It is not available to your tools.]"
    note = f"[Attached file: {item.filename} ({item.mime_type}), in the sandbox at {item.sandbox_path}."
    if item.mime_type.startswith("image/"):
        note += " To see it, call view_image on that path."
    return note + "]"


ALOUD_NOTE = ("[Your reply to this is also read aloud: answer briefly, in a few plain sentences, unless the "
              "answer really needs more.]")


def _history(task_id: int, token: str) -> tuple[int, list[dict]] | None:
    with SessionLocal() as session:
        task = session.scalar(select(WorkerTask).where(WorkerTask.id == task_id, WorkerTask.claim_token == token))
        if task is None:
            return None
        boundary = session.get(Message, task.message_id)
        if boundary is None:
            return None
        messages = session.scalars(select(Message).where(
            Message.conversation_id == task.conversation_id,
            Message.id <= boundary.id,
        ).order_by(Message.id)).all()
        if task.payload.get("trigger") in (*proactivity.TRIGGERS, *memory_learning.TRIGGERS):
            # A background check stands alone: its prompt says what was already told.
            messages = [boundary]
        attachments = session.scalars(select(MessageAttachment).where(
            MessageAttachment.message_id.in_([message.id for message in messages])
        ).order_by(MessageAttachment.id)).all() if messages else []
        # Messages whose reply is read aloud keep saying so, so earlier turns stay as the
        # provider cached them.
        aloud = set(session.scalars(select(WorkerTask.message_id).where(
            WorkerTask.conversation_id == task.conversation_id, WorkerTask.payload["aloud"].astext == "true")))
        session.expunge_all()
    # Files of messages not answered yet go into the sandbox (outside the session: it is a
    # network call); earlier ones were copied when those messages were answered.
    answered = max((message.id for message in messages if message.role == "assistant"), default=0)
    fresh = [item for item in attachments if item.message_id > answered]
    copied = _stage_attachments(fresh)
    sandbox_on = _sandbox_on()
    notes: dict[int, list[str]] = {}
    for item in attachments:
        available = item.id in copied if item.message_id > answered else sandbox_on
        notes.setdefault(item.message_id, []).append(_attachment_note(item, available))
    for message_id in aloud:
        notes.setdefault(message_id, []).append(ALOUD_NOTE)
    return task.conversation_id, [
        {"role": message.role, "content": "\n\n".join([message.content, *notes.get(message.id, [])]).strip(),
         "turn": message.turn, "stopped": message.stopped, "failure": message.failure,
         "sent_at": message.created_at.isoformat()}
        for message in messages
    ]


def _sandbox_on() -> bool:
    try:
        return sandbox_settings() is not None
    except ValueError:
        return False


def _delta(task_id: int, token: str, text: str) -> bool:
    with SessionLocal.begin() as session:
        task = session.scalar(select(WorkerTask).where(WorkerTask.id == task_id, WorkerTask.status == "running",
                                                   WorkerTask.claim_token == token).with_for_update())
        if task is None:
            return False
        _event(session, task_id, task.attempts, "assistant.delta", {"content": text})
        return True


TOOL_EVENTS = frozenset({"tool.composing", "tool.started", "tool.completed"})
# Tool arguments and results are shown to the conversation owner as previews;
# bound them so a large file write or command output cannot bloat the event log.
TOOL_ARGS_PREVIEW_CHARS = 2000
TOOL_RESULT_PREVIEW_CHARS = 2000
TOOL_ERROR_PREVIEW_CHARS = 500


def _preview(value: Any, limit: int) -> tuple[str, bool]:
    """Render a value as bounded text; returns (text, truncated)."""
    if isinstance(value, str):
        text = value
    else:
        try:
            text = json.dumps(value, ensure_ascii=False, default=str, separators=(",", ":"))
        except (TypeError, ValueError):
            text = repr(value)
    return (text, False) if len(text) <= limit else (text[:limit], True)


def _tool_event_data(event: dict) -> dict:
    """Whitelist and bound the fields of an engine tool event for persistence."""
    kind = event["type"]
    data: dict[str, Any] = {"tool": str(event.get("tool") or "")[:128]}
    index = event.get("index")
    if isinstance(index, int) and not isinstance(index, bool):
        data["index"] = index
    if kind == "tool.composing":
        return data
    data["call_id"] = str(event.get("call_id") or "")[:128]
    if isinstance(event.get("label"), str) and event["label"]:
        data["label"] = event["label"][:200]
    if kind == "tool.started":
        if "args" in event:
            limit = EDIT_ARGS_PREVIEW_CHARS if data["tool"] in EDIT_TOOLS else TOOL_ARGS_PREVIEW_CHARS
            data["args"], data["args_truncated"] = _preview(event["args"], limit)
        return data
    data["success"] = bool(event.get("success"))
    duration = event.get("duration_ms")
    if isinstance(duration, (int, float)) and not isinstance(duration, bool):
        data["duration_ms"] = max(0, int(duration))
    if event.get("result") not in (None, ""):
        data["result"], data["result_truncated"] = _preview(event["result"], TOOL_RESULT_PREVIEW_CHARS)
    if event.get("error"):
        data["error"], _ = _preview(event["error"], TOOL_ERROR_PREVIEW_CHARS)
    if isinstance(event.get("files"), list) and event["files"]:
        data["files"] = [{key: item[key] for key in ("id", "filename", "mime_type", "size_bytes")} for item in event["files"]]
    return data


# Types slim images may not know, so the chat can tell what a shared file is.
EXTRA_TYPES = {
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "md": "text/markdown", "csv": "text/csv", "tsv": "text/tab-separated-values", "html": "text/html",
}


def _mime_type(filename: str) -> str:
    suffix = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    return (IMAGE_TYPES.get(suffix) or EXTRA_TYPES.get(suffix) or mimetypes.guess_type(filename)[0] or "application/octet-stream")[:100]


def _is_user_attachment(task_id: int, path: str) -> bool:
    """Whether a sandbox path is a file the user attached in the run's conversation."""
    match = re.fullmatch(r"attachments/(\d+)/([^/]+)", path)
    if match is None:
        return False
    with SessionLocal() as session:
        return session.scalar(select(MessageAttachment.id).join(WorkerTask, WorkerTask.conversation_id == MessageAttachment.conversation_id).where(
            WorkerTask.id == task_id, MessageAttachment.id == int(match.group(1)),
            MessageAttachment.filename == match.group(2), MessageAttachment.call_id.is_(None))) is not None


def _share_file(task_id: int, token: str, tool: str, call_id: str, args: Any) -> list[dict]:
    """Copy the file a view_image or send_file call shared into the chat; [] when there is none.

    The file becomes an attachment of the run's reply once it is saved. Images the user
    attached are already in the chat, so viewing them shares nothing; files the agent made
    next to them (say, charts in attachments/14/) are new and are shared.
    """
    path = shared_path(args)
    if tool not in SHARING_TOOLS or path is None or (tool == "view_image" and _is_user_attachment(task_id, path)):
        return []
    try:
        settings = sandbox_settings()
    except ValueError:
        settings = None
    if settings is None:
        return []
    try:
        with new_client() as client:
            data = SandboxClient(settings, client).download(path)
    except RuntimeError as exc:
        logger.warning("Could not copy a shared file from the sandbox task_id=%s: %s", task_id, exc)
        return []
    if not data or len(data) > MAX_SHARED_BYTES:
        return []
    filename = safe_filename(path)
    with SessionLocal.begin() as session:
        task = session.scalar(select(WorkerTask).where(
            WorkerTask.id == task_id, WorkerTask.status == "running", WorkerTask.claim_token == token,
        ).with_for_update())
        if task is None:
            return []
        user_id = session.scalar(select(Conversation.user_id).where(Conversation.id == task.conversation_id))
        relative = f"{task.conversation_id}/{uuid.uuid4().hex}-{filename}"
        target = attachments_dir() / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        row = MessageAttachment(conversation_id=task.conversation_id, user_id=user_id, filename=filename,
                                mime_type=_mime_type(filename), size_bytes=len(data), storage_path=relative,
                                worker_task_id=task_id, call_id=call_id[:128], source_path=path[:512])
        session.add(row)
        session.flush()
        return [{"id": row.id, "filename": row.filename, "mime_type": row.mime_type, "size_bytes": row.size_bytes,
                 "source_path": row.source_path}]


# ![alt](target) and [text](target), with an optional <...> wrapper and "title".
_MARKDOWN_TARGET_RE = re.compile(r"!?\[[^\]\n]*\]\(\s*<?([^)\s>]+)>?(?:\s+\"[^\"]*\")?\s*\)")
_URL_SCHEME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")
REPLY_FILES_CALL_ID = "reply"
MAX_REPLY_FILES = 20
# The reply is saved without the files that take longer than this to copy.
REPLY_FILES_TIMEOUT = 60.0


def reply_file_paths(text: str) -> list[str]:
    """Sandbox files a reply points at with markdown images or links, in order, without repeats.

    Web addresses, anchors and app routes are left alone; so is anything outside the
    agent's home, which a relative path cannot leave.
    """
    paths: list[str] = []
    for match in _MARKDOWN_TARGET_RE.finditer(text):
        target = match.group(1).split("#", 1)[0].split("?", 1)[0]
        if not target or _URL_SCHEME_RE.match(target) or target.startswith(("//", "#")):
            continue
        if target.startswith("/") and not target.startswith("/home/phos/"):
            continue
        path = shared_path({"path": unquote(target)})
        if path and ".." not in path.split("/") and path not in paths:
            paths.append(path)
    return paths[:MAX_REPLY_FILES]


def _shared_paths(task_id: int) -> set[str]:
    with SessionLocal() as session:
        return set(session.scalars(select(MessageAttachment.source_path).where(
            MessageAttachment.worker_task_id == task_id, MessageAttachment.source_path.is_not(None))))


def _holds_claim(task_id: int, token: str) -> bool:
    with SessionLocal() as session:
        return session.scalar(select(WorkerTask.id).where(
            WorkerTask.id == task_id, WorkerTask.claim_token == token, WorkerTask.status == "running")) is not None


def _share_reply_files(task_id: int, token: str, text: str) -> None:
    """Copy the sandbox files the reply shows or links into the chat, once each."""
    paths = reply_file_paths(text)
    if not paths:
        return
    done = _shared_paths(task_id)
    for path in paths:
        if path in done or _is_user_attachment(task_id, path):
            continue
        if not _holds_claim(task_id, token):
            return  # The user stopped the run, or it was saved without waiting for the rest.
        try:
            _share_file(task_id, token, "send_file", REPLY_FILES_CALL_ID, {"path": path})
        except Exception:  # noqa: BLE001 - the reply is saved without the file
            logger.warning("Could not share a file the reply points at task_id=%s", task_id, exc_info=True)


def _tool_event(task_id: int, token: str, event: dict) -> bool:
    with SessionLocal.begin() as session:
        task = session.scalar(select(WorkerTask).where(
            WorkerTask.id == task_id, WorkerTask.status == "running", WorkerTask.claim_token == token,
        ).with_for_update())
        if task is None:
            return False
        _event(session, task_id, task.attempts, event["type"], _tool_event_data(event))
        return True


def _usage(task_id: int, event: dict, config: EngineConfig | None) -> None:
    """Record what a model call used. Spend is real even if the run is stopped, so no claim check."""
    try:
        with SessionLocal.begin() as session:
            record_usage(session, task_id, event, provider=config.provider if config else "",
                         agent_id=config.agent_id if config else None)
    except Exception:  # noqa: BLE001 - the reply matters more than its accounting
        logger.warning("Could not record usage task_id=%s", task_id, exc_info=True)


def _complete(task_id: int, token: str, conversation_id: int, response: str, turn: list | None = None) -> bool:
    with SessionLocal.begin() as session:
        task = session.scalar(select(WorkerTask).where(
            WorkerTask.id == task_id, WorkerTask.status == "running", WorkerTask.claim_token == token,
        ).with_for_update())
        if task is None:
            return False
        message = Message(conversation_id=conversation_id, role="assistant", content=response, turn=turn or None)
        session.add(message)
        session.flush()
        link_run_files(session, task_id, message.id)
        if task.payload.get("trigger") == suggestions.TRIGGER:
            owner = session.get(Conversation, conversation_id).user_id
            message.content = suggestions.save(session, owner, response)
        proactivity.publish(session, task, response)
        _event(session, task_id, task.attempts, "assistant.completed", {"content": message.content})
        task.status = "done"
        task.resume = None
        task.claim_token = None
        task.lease_expires_at = None
        return True


def _renew_lease(task_id: int, token: str, lease_seconds: int = DEFAULT_LEASE_SECONDS) -> None:
    with SessionLocal.begin() as session:
        session.execute(update(WorkerTask).where(
            WorkerTask.id == task_id, WorkerTask.claim_token == token, WorkerTask.status.in_(("running", "cancelling")),
        ).values(lease_expires_at=func.now() + timedelta(seconds=lease_seconds)))


def _cancel_requested(task_id: int, token: str) -> bool:
    with SessionLocal() as session:
        return session.scalar(select(WorkerTask.id).where(
            WorkerTask.id == task_id, WorkerTask.claim_token == token, WorkerTask.status == "cancelling")) is not None


def _finish_stopped(task_id: int, token: str, text: str, turn: list | None) -> bool:
    """Save what a stopped attempt produced and end the run."""
    with SessionLocal.begin() as session:
        task = session.scalar(select(WorkerTask).where(
            WorkerTask.id == task_id, WorkerTask.claim_token == token, WorkerTask.status == "cancelling",
        ).with_for_update())
        if task is None:
            return False
        finish_cancelled(session, task, text=text, turn=turn, was_running=True)
        return True


def _resume_state(task_id: int, token: str) -> tuple[dict | None, dict | None]:
    """A resuming run's saved turn and the decision it resumes after."""
    with SessionLocal() as session:
        task = session.scalar(select(WorkerTask).where(WorkerTask.id == task_id, WorkerTask.claim_token == token))
        if task is None or task.resume is None:
            return None, None
        decided = session.scalar(select(Approval).where(
            Approval.worker_task_id == task_id, Approval.status.in_(("approved", "rejected", "answered")),
        ).order_by(Approval.decided_at.desc(), Approval.id.desc()).limit(1))
        decision = None if decided is None else {
            "call_id": decided.call_id, "approved": decided.status in ("approved", "answered"),
            # For ask_user: what was asked and the answers.
            "asked": decided.args, "answer": decided.answer,
        }
        return dict(task.resume), decision


def _suspend(task_id: int, token: str, request: dict, turn: list, text: str, agent_id: int | None) -> bool:
    """Pause the run until the user decides on the tool call it wants to make."""
    with SessionLocal.begin() as session:
        task = session.scalar(select(WorkerTask).where(
            WorkerTask.id == task_id, WorkerTask.status == "running", WorkerTask.claim_token == token,
        ).with_for_update())
        if task is None:
            return False
        user_id = session.scalar(select(Conversation.user_id).where(Conversation.id == task.conversation_id))
        args = request.get("args") if isinstance(request.get("args"), dict) else {}
        if len(json.dumps(args, default=str)) > MAX_APPROVAL_ARGS_CHARS:
            # The user still sees what was asked; the full call stays in the saved turn.
            args = {"_preview": json.dumps(args, default=str)[:MAX_APPROVAL_ARGS_CHARS]}
        approval = Approval(user_id=user_id, worker_task_id=task_id, agent_id=agent_id,
                            tool_name=str(request.get("tool") or "")[:100], call_id=str(request.get("call_id") or "")[:128],
                            args=args)
        session.add(approval)
        session.flush()
        # Shown whole, so the user knows what they decide on; the size is bounded above.
        preview, truncated = _preview(args, 2 * MAX_APPROVAL_ARGS_CHARS)
        _event(session, task_id, task.attempts, "approval.requested", {
            "approval_id": approval.id, "tool": approval.tool_name, "call_id": approval.call_id,
            "args": preview, "args_truncated": truncated})
        task.status = "waiting"
        task.resume = {"turn": turn, "text": text}
        task.claim_token = None
        task.lease_expires_at = None
        return True


def _pending_calls(turn: list) -> list[tuple[dict, str, dict]]:
    """The calls of the turn's last tool step still to run: (their result item, tool name, args)."""
    step = next((i for i in range(len(turn) - 1, -1, -1) if turn[i].get("role") == "assistant"
                 and isinstance(turn[i].get("content"), list)
                 and any(item.get("type") == "tool_use" for item in turn[i]["content"])), None)
    if step is None:
        return []
    calls = {item["id"]: item for item in turn[step]["content"] if item.get("type") == "tool_use"}
    pending = []
    for entry in turn[step + 1:]:
        for item in entry.get("content") if isinstance(entry.get("content"), list) else []:
            if (item.get("type") == "tool_result" and item.get("error") and item.get("result") == CANCELLED_TOOL_RESULT
                    and item.get("id") in calls):
                call = calls[item["id"]]
                pending.append((item, call.get("name", ""), call.get("args") or {}))
    return pending


async def _settle(runtime: Any, turn: list, decision: dict | None, emit, share=None) -> dict | None:
    """Run the calls a paused turn left pending, now that the user decided.

    The decided call runs if approved and is refused if rejected; the others go through
    the policies again, so a second call that needs approval pauses the run once more.
    Results replace the pending ones in `turn`. Returns the next approval request, if any.
    """
    for item, name, args in _pending_calls(turn):
        if decision is not None and item["id"] == decision["call_id"]:
            level = "allow" if decision["approved"] else "rejected"
        else:
            level = runtime.policy(name, args)
        if level == "ask":
            if name != ASK_USER:
                return {"type": "approval.requested", "tool": name, "call_id": item["id"], "args": args}
            try:
                return {"type": "approval.requested", "tool": name, "call_id": item["id"], "args": normalize_questions(args)}
            except ValueError as exc:
                # Like the middleware: a malformed question goes back to the model.
                level, invalid = "invalid", f"ask_user was not sent: {exc}"
        event = {"tool": name, "call_id": item["id"], "index": 0}
        await emit({**event, "type": "tool.started", "args": args})
        started = datetime.now(timezone.utc)
        if level == "invalid":
            result, error = invalid, True
        elif name == ASK_USER and level != "deny":
            # Answered by the user, not run: the answers, or a note that they skipped.
            answered = decision is not None and item["id"] == decision["call_id"] and decision.get("answer")
            result = format_answers(decision["asked"], decision["answer"]) if answered else SKIPPED_RESULT
            error, level = False, "allow"
        elif level == "allow":
            result, error = await runtime.run_tool(name, args)
        else:
            result, error = (REJECTED_RESULT if level == "rejected" else denied_result(name)), True
        duration = int((datetime.now(timezone.utc) - started).total_seconds() * 1000)
        shown = REJECTED_LABEL if level == "rejected" else DENIED_LABEL if level == "deny" else result
        files = await share(name, item["id"], args) if share is not None and not error and name in SHARING_TOOLS else []
        await emit({**event, "type": "tool.completed", "success": not error, "duration_ms": duration,
                    "result": None if error else result, "error": shown if error else None, "files": files})
        item["result"], item["error"] = clip_result(result), error
    return None


def _fail(task_id: int, token: str, error: BaseException, *, reason: str = "error", retryable: bool = True,
          partial: tuple[str, list] | None = None) -> None:
    """Record a failed attempt; retry later unless retries are exhausted or the attempt must not repeat.

    A final failure keeps what the attempt wrote and did (`partial`: its text and turn) as
    the reply, so the conversation shows and remembers the work instead of losing it.
    """
    with SessionLocal.begin() as session:
        task = session.scalar(select(WorkerTask).where(
            WorkerTask.id == task_id, WorkerTask.status == "running", WorkerTask.claim_token == token,
        ).with_for_update())
        if task is None:
            logger.info("WorkerTask claim is stale; ignoring failure task_id=%s", task_id)
            return
        final = not retryable or task.attempts >= MAX_ATTEMPTS
        detail = _failure_detail(error)
        task.status = "failed" if final else "queued"
        if final:
            task.retry_after = None
        else:
            delay = RETRY_DELAYS[min(task.attempts, len(RETRY_DELAYS)) - 1] if RETRY_DELAYS else 0
            task.retry_after = func.now() + timedelta(seconds=delay)
        if final and partial is not None and (partial[0] or partial[1]):
            message = Message(conversation_id=task.conversation_id, role="assistant", content=partial[0],
                              turn=partial[1] or None, failure=detail or type(error).__name__)
            session.add(message)
            session.flush()
            link_run_files(session, task_id, message.id)
        _event(session, task_id, task.attempts, "task.failed" if final else "attempt.failed", {"reason": reason, "detail": detail})
        task.resume = None
        task.claim_token = None
        task.lease_expires_at = None
        logger.warning("WorkerTask execution failed task_id=%s attempt=%s final=%s reason=%s error_type=%s detail=%s",
                       task_id, task.attempts, final, reason, type(error).__name__, detail)


def _blocked(task_id: int, token: str) -> str | None:
    """Why this run may not start: the user paused their agents or reached their limit."""
    with SessionLocal.begin() as session:
        row = session.execute(select(Conversation.user_id, WorkerTask.payload).join(
            WorkerTask, WorkerTask.conversation_id == Conversation.id
        ).where(WorkerTask.id == task_id, WorkerTask.claim_token == token)).one_or_none()
        if row is None:
            return None
        user_id, payload = row
        if (payload or {}).get("trigger") in memory_learning.TRIGGERS:
            learning = memory_learning.blocked_reason(session, user_id)
            if learning:
                return learning
        return safety.blocked_reason(session, user_id)


SCHEDULER_BATCH = 20


def enqueue_due_tasks(now: datetime | None = None) -> int:
    """Create one queued run for each scheduled or one-time task whose next_run_at is due."""
    now = now or datetime.now(timezone.utc)
    with SessionLocal.begin() as session:
        due = session.scalars(select(DelegatedTask).where(
            DelegatedTask.trigger_kind.in_(("schedule", "once")),
            DelegatedTask.enabled.is_(True),
            DelegatedTask.next_run_at.is_not(None),
            DelegatedTask.next_run_at <= now,
        ).order_by(DelegatedTask.next_run_at, DelegatedTask.id)
         .with_for_update(skip_locked=True).limit(SCHEDULER_BATCH)).all()
        count = 0
        for task in due:
            if task.trigger_kind == "once":
                # Fires once, then has nothing left to schedule.
                upcoming = None
            else:
                try:
                    upcoming = next_run_at(task.schedule_cron or "", task.schedule_timezone or "UTC", after=now)
                except Exception:
                    logger.warning("Scheduled task has an invalid cron expression task_id=%s", task.id)
                    continue
            # A repeating task skips the time it is blocked, instead of piling up failed runs.
            # A one-time task runs, and says why it could not.
            if task.trigger_kind == "schedule" and safety.blocked_reason(session, task.user_id, now):
                task.next_run_at = upcoming
                continue
            enqueue_message(session, task.conversation_id, task.instructions, {"trigger": task.trigger_kind})
            task.next_run_at = upcoming
            task.last_run_at = now
            count += 1
        return count


class _Stopped(Exception):
    """The user stopped the attempt."""


async def process_one(runtime: Any = None, *, timeout: int = DEFAULT_RUN_TIMEOUT) -> bool:
    claimed = await asyncio.to_thread(_claim)
    if claimed is None:
        return False
    task_id, token = claimed
    logger.info("WorkerTask claimed task_id=%s", task_id)
    # Once a tool ran, retrying the whole turn could repeat its effects (a second task,
    # a duplicate review comment), so a failure after that point is final.
    tools_ran = False
    chunks: list[str] = []
    # Text streamed since the agent's last tool call: the part of the reply the engine
    # has not recorded in its history yet when the attempt is stopped mid-sentence.
    segment: list[str] = []
    task_runtime: Any = None
    settled: list = []
    try:
        snapshot = await asyncio.to_thread(_history, task_id, token)
        if snapshot is None:
            logger.info("WorkerTask claim became stale task_id=%s", task_id)
            return True
        conversation_id, history = snapshot
        # A run resuming after an approval: its turn so far, and the text it had written.
        resume, decision = await asyncio.to_thread(_resume_state, task_id, token)
        settled: list = list(resume["turn"]) if resume else []
        if resume:
            tools_ran = True
            if resume.get("text"):
                chunks.append(resume["text"])
        blocked = await asyncio.to_thread(_blocked, task_id, token)
        if blocked:
            text = "".join(chunks)
            await asyncio.to_thread(_fail, task_id, token, RuntimeError(blocked), reason="blocked", retryable=False,
                                    partial=(text, settled))
            # A pause that landed after the claim left the run stopping, which _fail leaves alone.
            await asyncio.to_thread(_finish_stopped, task_id, token, text, settled or None)
            return True
        requested: list[dict] = []
        # Text after a tool call is a new paragraph of the stored reply, not a continuation
        # of the sentence before it ("...the sandbox.Results:").
        after_tool = bool(resume)
        config = None
        if runtime is None:
            config = await asyncio.to_thread(_task_engine_config, task_id, token)
            if config is None:
                raise RuntimeError("WorkerTask claim became stale")
            # Off the loop: building the tools asks the sandbox whether it offers root.
            task_runtime = await asyncio.to_thread(EngineRuntime.from_config, config)
        else:
            task_runtime = runtime

        async def emit(event: dict) -> None:
            if not await asyncio.to_thread(_tool_event, task_id, token, event):
                raise RuntimeError("WorkerTask claim is stale")

        async def share(tool: str, call_id: str, args: Any) -> list[dict]:
            try:
                return await asyncio.to_thread(_share_file, task_id, token, tool, call_id, args)
            except Exception:  # noqa: BLE001 - the reply goes on without the file
                logger.warning("Could not share a file task_id=%s", task_id, exc_info=True)
                return []

        # The arguments of each call, to find the file a sharing tool used once it completes.
        call_args: dict[str, Any] = {}

        async def collect():
            nonlocal tools_ran, after_tool
            stream_history = history
            if resume:
                request = await _settle(task_runtime, settled, decision, emit, share)
                if request is not None:
                    requested.append(request)
                    return
                stream_history = [*history, {"role": "assistant", "content": "", "turn": settled, "stopped": False}]
            stream_method = getattr(task_runtime, "stream_events", None) or getattr(task_runtime, "stream")
            parameters = inspect.signature(stream_method).parameters
            accepts_context = "context" in parameters or any(
                parameter.kind == inspect.Parameter.VAR_KEYWORD
                for parameter in parameters.values()
            )
            if config is not None and accepts_context:
                stream = stream_method(stream_history, context=config.context)
            else:
                stream = stream_method(stream_history)
            async for delta in stream:
                if isinstance(delta, dict) and delta.get("type") == "usage":
                    await asyncio.to_thread(_usage, task_id, delta, config)
                    continue
                if isinstance(delta, dict) and delta.get("type") == "approval.requested":
                    requested.append(delta)
                    continue
                if isinstance(delta, dict) and delta.get("type") in TOOL_EVENTS:
                    if delta["type"] == "tool.started":
                        tools_ran = True
                        after_tool = True
                        segment.clear()
                        if delta.get("tool") in SHARING_TOOLS:
                            call_args[str(delta.get("call_id") or "")] = delta.get("args")
                    elif delta["type"] == "tool.completed" and delta.get("tool") in SHARING_TOOLS and delta.get("success"):
                        call_id = str(delta.get("call_id") or "")
                        delta = {**delta, "files": await share(delta["tool"], call_id, call_args.pop(call_id, None))}
                    if not await asyncio.to_thread(_tool_event, task_id, token, delta):
                        raise RuntimeError("WorkerTask claim is stale")
                    continue
                if not isinstance(delta, str):
                    raise TypeError("Engine stream yielded unsupported data")
                if not await asyncio.to_thread(_delta, task_id, token, delta):
                    raise RuntimeError("WorkerTask claim is stale")
                if after_tool and delta.strip():
                    if chunks and not "".join(chunks)[-1:].isspace() and not delta[:1].isspace():
                        chunks.append("\n\n")
                    after_tool = False
                chunks.append(delta)
                segment.append(delta)

        async def run():
            await collect()
            if requested:
                return
            segment.clear()  # The finished reply is in the runtime's own turn.
            # Part of the run, so stopping it and renewing its lease still work, but within
            # its deadline: slow files must not fail a reply that is already written.
            budget = REPLY_FILES_TIMEOUT
            if timeout:
                budget = min(budget, max(0.0, started + timeout - 1 - time.monotonic()))
            try:
                await asyncio.wait_for(asyncio.to_thread(_share_reply_files, task_id, token, "".join(chunks)), timeout=budget)
            except TimeoutError:
                logger.warning("Saving the reply without all its files: copying them took too long task_id=%s", task_id)

        started = time.monotonic()
        work = asyncio.create_task(run())

        async def watch():
            # Stop the agent where it is, as soon as the user asks: mid-sentence or mid-tool.
            renewed = time.monotonic()
            while not work.done():
                await asyncio.sleep(CANCEL_POLL_SECONDS)
                if await asyncio.to_thread(_cancel_requested, task_id, token):
                    work.cancel()
                    return
                if time.monotonic() - renewed >= LEASE_RENEW_SECONDS:
                    renewed = time.monotonic()
                    await asyncio.to_thread(_renew_lease, task_id, token)

        watcher = asyncio.create_task(watch())
        try:
            try:
                await asyncio.wait_for(asyncio.shield(work), timeout=timeout or None)
            except TimeoutError:
                work.cancel()
                await asyncio.gather(work, return_exceptions=True)
                raise
            except asyncio.CancelledError:
                current = asyncio.current_task()
                if current is not None and current.cancelling():
                    # The worker itself is shutting down: take the agent down with it.
                    work.cancel()
                    await asyncio.gather(work, return_exceptions=True)
                    raise
                raise _Stopped from None
        except Exception as exc:
            # A write refused because the user stopped the run is a stop, not a failure.
            if not isinstance(exc, _Stopped) and await asyncio.to_thread(_cancel_requested, task_id, token):
                exc = _Stopped()
            if isinstance(exc, _Stopped):
                turn = settled + _turn(task_runtime)
                if segment:
                    turn.append({"role": "assistant", "content": "".join(segment)})
                if await asyncio.to_thread(_finish_stopped, task_id, token, "".join(chunks), turn):
                    logger.info("WorkerTask stopped by the user task_id=%s", task_id)
                return True
            raise
        finally:
            watcher.cancel()
            if runtime is None:
                await task_runtime.aclose()
        response = "".join(chunks)
        turn = settled + _turn(task_runtime)
        if requested:
            agent_id = config.agent_id if config is not None else None
            if await asyncio.to_thread(_suspend, task_id, token, requested[0], turn, response, agent_id):
                logger.info("WorkerTask waiting for approval task_id=%s tool=%s", task_id, requested[0].get("tool"))
            elif await asyncio.to_thread(_finish_stopped, task_id, token, response, turn):
                logger.info("WorkerTask stopped by the user task_id=%s", task_id)
            return True
        if await asyncio.to_thread(_complete, task_id, token, conversation_id, response, turn):
            logger.info("WorkerTask completed task_id=%s", task_id)
        elif await asyncio.to_thread(_finish_stopped, task_id, token, response, turn):
            # The user pressed stop just as the reply finished: keep all of it.
            logger.info("WorkerTask stopped by the user task_id=%s", task_id)
        else:
            logger.info("Discarded stale task result task_id=%s", task_id)
    except asyncio.CancelledError:
        await asyncio.to_thread(_fail, task_id, token, RuntimeError("worker shutting down"),
                                reason="stopped_after_tools" if tools_ran else "worker_shutdown", retryable=not tools_ran)
        raise
    except Exception as exc:
        if tools_ran:
            reason = "stopped_after_tools"
        elif isinstance(exc, TimeoutError):
            reason = "timeout"
        else:
            reason = "error"
        partial = None
        if tools_ran and task_runtime is not None:
            turn = settled + _turn(task_runtime)
            if segment:
                turn.append({"role": "assistant", "content": "".join(segment)})
            partial = ("".join(chunks), turn)
        await asyncio.to_thread(_fail, task_id, token, exc, reason=reason, retryable=not tools_ran, partial=partial)
    return True


def _turn(runtime: Any) -> list:
    """The structured turn the runtime produced, when it can report one."""
    turn_messages = getattr(runtime, "turn_messages", None)
    if not callable(turn_messages):
        return []
    try:
        return list(turn_messages())
    except Exception:  # noqa: BLE001 - the visible reply is still worth saving
        logger.warning("Could not read the structured turn", exc_info=True)
        return []


async def _follow_tunnel(stopping: asyncio.Event) -> None:
    """Keep GitHub's webhook pointed at the tunnel. Apart from the run loop, which a long run blocks."""
    while not stopping.is_set():
        try:
            url = await asyncio.to_thread(tunnel.webhook_url)
            if url:
                await asyncio.to_thread(tunnel.sync_webhook_urls, url)
        except Exception:
            logger.exception("Could not follow the webhook tunnel")
        try:
            await asyncio.wait_for(stopping.wait(), timeout=tunnel.SYNC_INTERVAL)
        except TimeoutError:
            pass


def _erase_old_event_bodies() -> int:
    with SessionLocal.begin() as session:
        return pipeline.erase_old_bodies(session)


async def run_worker(*, poll_interval: float = 1.0, timeout: int = DEFAULT_RUN_TIMEOUT) -> None:
    """Run until SIGINT/SIGTERM; active work is cancelled and released for retry."""
    stopping = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stopping.set)
        except (NotImplementedError, RuntimeError):
            pass
    follower = asyncio.create_task(_follow_tunnel(stopping)) if tunnel.metrics_url() else None
    next_cleanup = 0.0
    while not stopping.is_set():
        if time.monotonic() >= next_cleanup:
            next_cleanup = time.monotonic() + EVENT_CLEANUP_SECONDS
            try:
                await asyncio.to_thread(_erase_old_event_bodies)
            except Exception:
                logger.exception("Could not erase old event bodies")
            try:
                await asyncio.to_thread(browser_live.sweep)
            except Exception:
                logger.exception("Could not remove old browser views")
        try:
            scheduled = await asyncio.to_thread(enqueue_due_tasks)
            if scheduled:
                logger.info("Enqueued scheduled task runs count=%s", scheduled)
        except Exception:
            logger.exception("Scheduler tick failed")
        try:
            checks = await asyncio.to_thread(proactivity.enqueue_due_checks, SessionLocal)
            if checks:
                logger.info("Enqueued background checks count=%s", checks)
        except Exception:
            logger.exception("Background check tick failed")
        try:
            learning = await asyncio.to_thread(memory_learning.enqueue_due, SessionLocal)
            if learning:
                logger.info("Enqueued memory reviews count=%s", learning)
        except Exception:
            logger.exception("Memory review tick failed")
        try:
            worked = await process_one(timeout=timeout)
            wait = poll_interval
        except Exception:
            # Claiming can fail before any task is held, for example while the database is
            # not migrated or reachable yet; keep the worker alive and try again later.
            logger.exception("Worker loop failed; retrying in %ss", LOOP_ERROR_BACKOFF)
            worked, wait = False, LOOP_ERROR_BACKOFF
        if not worked:
            try:
                await asyncio.wait_for(stopping.wait(), timeout=wait)
            except TimeoutError:
                pass
    if follower is not None:
        await follower


def run_timeout(environ: Mapping[str, str] | None = None) -> int:
    """Seconds one run may take, from PHOSON_AGENT_RUN_TIMEOUT; 0 means no limit."""
    raw = (os.environ if environ is None else environ).get("PHOSON_AGENT_RUN_TIMEOUT", "").strip()
    try:
        return max(0, int(raw)) if raw else DEFAULT_RUN_TIMEOUT
    except ValueError:
        logger.warning("PHOSON_AGENT_RUN_TIMEOUT is not a number; using %ss", DEFAULT_RUN_TIMEOUT)
        return DEFAULT_RUN_TIMEOUT


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    # Request URLs can carry secrets or private addresses; keep them out of the logs.
    logging.getLogger("httpx").setLevel(logging.WARNING)
    asyncio.run(run_worker(timeout=run_timeout()))
