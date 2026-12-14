"""Durable asynchronous task worker."""
from __future__ import annotations

import asyncio
import logging
import inspect
import json
import signal
import time
import uuid
from datetime import datetime, timedelta, timezone as dt_timezone
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import and_, exists, func, select, update

from backend.infrastructure.database.session import SessionLocal
from backend.integrations.engine import EngineConfig, EngineRuntime
from backend.api.attachments import attachments_dir
from backend.interactions import DbInteractionBroker
from backend.models.app_settings import get_or_create_app_settings, parse_allowlist
from backend.models.attachment import MessageAttachment
from backend.models.conversation import Conversation, Message
from backend.models.agent_model import UserAgentModel
from backend.models.provider_connection import ProviderConnection
from backend.api.provider_connections import _safe_url
from cryptography.fernet import Fernet, InvalidToken
import os
from backend.models.connector import ToolPolicy, UserAutonomySettings
from backend.models.task import Task
from backend.models.task_event import TaskEvent
from backend.models.user import User, UserPreferencesRecord

logger = logging.getLogger(__name__)


class _StopRequested(Exception):
    """Raised at a token/tool boundary when the user stopped the task."""


MAX_ATTEMPTS = 3
DEFAULT_LEASE_SECONDS = 300
DEFAULT_RUN_TIMEOUT = 240


def _next_sequence(session: Any, task_id: int) -> int:
    return (session.scalar(select(func.coalesce(func.max(TaskEvent.sequence), 0)).where(TaskEvent.task_id == task_id)) or 0) + 1


def _event(session: Any, task_id: int, attempt: int, kind: str, data: dict) -> None:
    session.add(TaskEvent(task_id=task_id, sequence=_next_sequence(session, task_id),
                          attempt=attempt, type=kind, data=data))


def _claim(lease_seconds: int = DEFAULT_LEASE_SECONDS) -> tuple[int, str] | None:
    """Atomically claim the oldest eligible task, preserving conversation order."""
    token = uuid.uuid4().hex
    with SessionLocal.begin() as session:
        # A crash during the final attempt must not leave a task running forever.
        expired_final = session.scalars(select(Task).where(
            Task.status == "running", Task.lease_expires_at < func.now(),
            Task.attempts >= MAX_ATTEMPTS,
        ).with_for_update(skip_locked=True)).all()
        for expired in expired_final:
            _event(session, expired.id, expired.attempts, "task.failed", {"reason": "lease_expired"})
            expired.status = "failed"
            expired.claim_token = None
            expired.lease_expires_at = None
        # Queued tasks the user stopped are cancelled without ever running.
        stopped_queued = session.scalars(select(Task).where(
            Task.status == "queued", Task.stop_requested_at.is_not(None),
        ).with_for_update(skip_locked=True)).all()
        for stopped in stopped_queued:
            _event(session, stopped.id, stopped.attempts, "task.cancelled", {"reason": "stop_requested"})
            stopped.status = "cancelled"
            stopped.claim_token = None
            stopped.lease_expires_at = None
        # Correlated form: a task is eligible only if no earlier nonterminal task
        # in the same conversation exists. Retry-exhausted tasks are terminal.
        earlier = Task.__table__.alias("earlier_task")
        earlier_pending = exists(select(earlier.c.id).where(
            earlier.c.conversation_id == Task.conversation_id,
            earlier.c.message_id < Task.message_id,
            earlier.c.status != "done",
            earlier.c.attempts < MAX_ATTEMPTS,
        ))
        candidate = select(Task.id).where(
            Task.stop_requested_at.is_(None),
            ((Task.status == "queued") | ((Task.status == "running") & (Task.lease_expires_at < func.now()))),
            Task.attempts < MAX_ATTEMPTS,
            ~earlier_pending,
        ).order_by(Task.created_at, Task.id).with_for_update(skip_locked=True).limit(1)
        task_id = session.scalar(candidate)
        if task_id is None:
            return None
        result = session.execute(update(Task).where(Task.id == task_id).values(
            status="running", attempts=Task.attempts + 1, claim_token=token,
            lease_expires_at=func.now() + timedelta(seconds=lease_seconds),
        ))
        if result.rowcount != 1:
            return None
        task = session.scalar(select(Task).where(Task.id == task_id).with_for_update())
        _event(session, task_id, task.attempts, "attempt.started", {})
        return task_id, token


def _task_engine_config(task_id: int, token: str) -> EngineConfig | None:
    """Load credentials; serialize ChatGPT rotating-token refresh by connection row."""
    with SessionLocal() as session:
        row = session.execute(select(Conversation.user_id, UserAgentModel.model, ProviderConnection).join(
            UserAgentModel, UserAgentModel.user_id == Conversation.user_id
        ).join(ProviderConnection, ProviderConnection.id == UserAgentModel.provider_connection_id
        ).join(Task, Task.conversation_id == Conversation.id
        ).where(Task.id == task_id, Task.claim_token == token)).one_or_none()
        if row is None:
            raise RuntimeError("No agent model is configured for task owner")
        user_id, model, connection = row
        provider, connection_id, base_url = connection.provider, connection.id, connection.base_url
        encrypted = connection.encrypted_api_key
        user = session.get(User, user_id)
        display_name = user.display_name if user else ""
        pref_record = session.get(UserPreferencesRecord, user_id)
        prefs = pref_record.preferences if pref_record and isinstance(pref_record.preferences, dict) else {}
        timezone = str(prefs.get("timezone") or "UTC")
        language = str(prefs.get("language") or "en")
        try:
            now = datetime.now(ZoneInfo(timezone))
        except (ZoneInfoNotFoundError, ValueError):
            timezone = "UTC"
            now = datetime.now(dt_timezone.utc)
        context = {
            "display_name": display_name or "",
            "language": language,
            "timezone": timezone,
            "current_datetime": now.strftime("%A, %d %B %Y, %H:%M %Z"),
        }
        autonomy = session.get(UserAutonomySettings, user_id)
        if autonomy is not None and autonomy.paused_all:
            raise RuntimeError("Agents are paused by the user (Autonomy & safety settings)")
        tool_policies = {
            row.tool_id: row.policy
            for row in session.scalars(select(ToolPolicy).where(ToolPolicy.user_id == user_id)).all()
        }
        task_row = session.get(Task, task_id)
        broker = DbInteractionBroker(
            user_id=user_id, task_id=task_id,
            conversation_id=task_row.conversation_id if task_row is not None else 0,
        )
        settings = get_or_create_app_settings(session)
        ollama_allowlist = parse_allowlist(settings.ollama_allowlist)
        vllm_allowlist = parse_allowlist(settings.vllm_allowlist)
        sandbox_kwargs = {
            "sandbox_enabled": settings.sandbox_enabled,
            "sandbox_allow_root": settings.sandbox_allow_root,
            "sandbox_url": os.getenv("SANDBOX_URL") or None,
            "sandbox_secret": os.getenv("SANDBOX_SECRET", ""),
            "tool_policies": tool_policies,
            "interaction_broker": broker,
        }
    if provider == "chatgpt":
        from backend.integrations.chatgpt_credentials import get_chatgpt_tokens
        tokens = get_chatgpt_tokens(connection_id, user_id)
        return EngineConfig(model=model, api_key=tokens.access_token, provider=provider,
                            base_url=_safe_url(base_url, provider, ollama_allowlist=ollama_allowlist, vllm_allowlist=vllm_allowlist), account_id=tokens.account_id, context=context, **sandbox_kwargs)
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
                        base_url=_safe_url(base_url, provider, ollama_allowlist=ollama_allowlist, vllm_allowlist=vllm_allowlist), context=context, **sandbox_kwargs)


def _history(task_id: int, token: str) -> tuple[int, list[dict[str, str]]] | None:
    with SessionLocal() as session:
        task = session.scalar(select(Task).where(Task.id == task_id, Task.claim_token == token))
        if task is None:
            return None
        boundary = session.get(Message, task.message_id)
        if boundary is None:
            return None
        messages = session.scalars(select(Message).where(
            Message.conversation_id == task.conversation_id,
            Message.id <= boundary.id,
        ).order_by(Message.id)).all()
        attachments = session.scalars(select(MessageAttachment).where(
            MessageAttachment.message_id.in_([message.id for message in messages])
        ).order_by(MessageAttachment.id)).all() if messages else []
        settings = get_or_create_app_settings(session)
        sandbox_url = os.getenv("SANDBOX_URL", "").strip().rstrip("/")
        sandbox_secret = os.getenv("SANDBOX_SECRET", "")
        copied: set[int] = set()
        if attachments and settings.sandbox_enabled and sandbox_url and sandbox_secret:
            import httpx

            from backend.integrations.engine.cli_tools import _SandboxTools

            client = httpx.Client(timeout=httpx.Timeout(125.0, connect=5.0), follow_redirects=False, trust_env=False)
            try:
                tools = _SandboxTools(sandbox_url, sandbox_secret, settings.sandbox_allow_root, client)
                for attachment in attachments:
                    for attempt in (1, 2):
                        try:
                            data = (attachments_dir() / attachment.storage_path).read_bytes()
                            tools.write_binary(f"attachments/{attachment.id}/{attachment.filename}", data)
                            copied.add(attachment.id)
                            break
                        except Exception as exc:
                            logger.warning(
                                "Failed to copy attachment %s into the sandbox (attempt %s): %s: %s",
                                attachment.id, attempt, type(exc).__name__, str(exc)[:200],
                            )
                            if attempt == 1:
                                time.sleep(1)
            finally:
                client.close()
        by_message: dict[int, list] = {}
        for attachment in attachments:
            if attachment.message_id is not None:
                by_message.setdefault(attachment.message_id, []).append(attachment)
        history = []
        for message in messages:
            content = message.content
            for attachment in by_message.get(message.id, []):
                rel_path = f"attachments/{attachment.id}/{attachment.filename}"
                if attachment.id in copied:
                    content += f"\n\n[Attached file: {attachment.filename} (copied to the sandbox at {rel_path}; use read_file/view_image/bash on it)]"
                    if attachment.mime_type.startswith("image/"):
                        content += " For images, call view_image on this path to actually see it — do not say you cannot see it before calling view_image."
                else:
                    content += f"\n\n[Attached file: {attachment.filename} (not copied into the sandbox; its content is unavailable to file tools)]"
            history.append({"role": message.role, "content": content})
        return task.conversation_id, history


def _delta(task_id: int, token: str, text: str) -> bool:
    with SessionLocal.begin() as session:
        task = session.scalar(select(Task).where(Task.id == task_id, Task.status == "running",
                                                   Task.claim_token == token).with_for_update())
        if task is None:
            return False
        if task.stop_requested_at is not None:
            raise _StopRequested()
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
            data["args"], data["args_truncated"] = _preview(event["args"], TOOL_ARGS_PREVIEW_CHARS)
        if data["tool"] == "view_image" and isinstance(event.get("args"), dict):
            viewed = event["args"].get("path")
            if isinstance(viewed, str) and viewed:
                data["path"] = viewed[:500]
        return data
    data["success"] = bool(event.get("success"))
    duration = event.get("duration_ms")
    if isinstance(duration, (int, float)) and not isinstance(duration, bool):
        data["duration_ms"] = max(0, int(duration))
    if event.get("result") not in (None, ""):
        data["result"], data["result_truncated"] = _preview(event["result"], TOOL_RESULT_PREVIEW_CHARS)
    if event.get("error"):
        data["error"], _ = _preview(event["error"], TOOL_ERROR_PREVIEW_CHARS)
    return data


def _tool_event(task_id: int, token: str, event: dict) -> bool:
    with SessionLocal.begin() as session:
        task = session.scalar(select(Task).where(
            Task.id == task_id, Task.status == "running", Task.claim_token == token,
        ).with_for_update())
        if task is None:
            return False
        if task.stop_requested_at is not None:
            raise _StopRequested()
        _event(session, task_id, task.attempts, event["type"], _tool_event_data(event))
        return True


def _complete(task_id: int, token: str, conversation_id: int, response: str) -> bool:
    with SessionLocal.begin() as session:
        task = session.scalar(select(Task).where(
            Task.id == task_id, Task.status == "running", Task.claim_token == token,
        ).with_for_update())
        if task is None:
            return False
        session.add(Message(conversation_id=conversation_id, role="assistant", content=response))
        _event(session, task_id, task.attempts, "assistant.completed", {"content": response})
        task.status = "done"
        task.claim_token = None
        task.lease_expires_at = None
        return True


def _is_stop_requested(task_id: int) -> bool:
    with SessionLocal() as session:
        task = session.get(Task, task_id)
        return task is not None and task.stop_requested_at is not None


def _finish_cancelled(task_id: int, token: str, partial_text: str) -> bool:
    """Terminal stop: keep any partial reply, never retry."""
    with SessionLocal.begin() as session:
        task = session.scalar(select(Task).where(
            Task.id == task_id, Task.status == "running", Task.claim_token == token,
        ).with_for_update())
        if task is None:
            return False
        if partial_text:
            session.add(Message(conversation_id=task.conversation_id, role="assistant", content=partial_text))
        _event(session, task_id, task.attempts, "task.cancelled", {"reason": "stop_requested", "partial": bool(partial_text)})
        task.status = "cancelled"
        task.claim_token = None
        task.lease_expires_at = None
        logger.info("Task cancelled by user task_id=%s partial_chars=%s", task_id, len(partial_text))
        return True


def _fail(task_id: int, token: str, error: BaseException) -> None:
    with SessionLocal.begin() as session:
        task = session.scalar(select(Task).where(
            Task.id == task_id, Task.status == "running", Task.claim_token == token,
        ).with_for_update())
        if task is None:
            logger.info("Task claim is stale; ignoring failure task_id=%s", task_id)
            return
        task.status = "failed" if task.attempts >= MAX_ATTEMPTS else "queued"
        _event(session, task_id, task.attempts, "task.failed" if task.status == "failed" else "attempt.failed", {"reason": str(error)[:200]})
        task.claim_token = None
        task.lease_expires_at = None
        logger.warning("Task execution failed task_id=%s attempt=%s error_type=%s", task_id, task.attempts, type(error).__name__)


async def process_one(runtime: Any = None, *, timeout: int = DEFAULT_RUN_TIMEOUT) -> bool:
    claimed = await asyncio.to_thread(_claim)
    if claimed is None:
        return False
    task_id, token = claimed
    logger.info("Task claimed task_id=%s", task_id)
    chunks: list[str] = []
    try:
        snapshot = await asyncio.to_thread(_history, task_id, token)
        if snapshot is None:
            logger.info("Task claim became stale task_id=%s", task_id)
            return True
        conversation_id, history = snapshot
        config = None
        if runtime is None:
            config = await asyncio.to_thread(_task_engine_config, task_id, token)
            if config is None:
                raise RuntimeError("Task claim became stale")
            task_runtime = EngineRuntime.from_config(config)
        else:
            task_runtime = runtime
        chunks: list[str] = []
        async def collect():
            stream_method = getattr(task_runtime, "stream_events", None) or getattr(task_runtime, "stream")
            parameters = inspect.signature(stream_method).parameters
            accepts_context = "context" in parameters or any(
                parameter.kind == inspect.Parameter.VAR_KEYWORD
                for parameter in parameters.values()
            )
            if config is not None and accepts_context:
                stream = stream_method(history, context=config.context)
            else:
                stream = stream_method(history)
            async for delta in stream:
                if isinstance(delta, dict) and delta.get("type") in TOOL_EVENTS:
                    if not await asyncio.to_thread(_tool_event, task_id, token, delta):
                        raise RuntimeError("Task claim is stale")
                    continue
                if not isinstance(delta, str):
                    raise TypeError("Engine stream yielded unsupported data")
                if not await asyncio.to_thread(_delta, task_id, token, delta):
                    raise RuntimeError("Task claim is stale")
                chunks.append(delta)
        try:
            await asyncio.wait_for(collect(), timeout=timeout)
        finally:
            if runtime is None:
                await task_runtime.aclose()
        response = "".join(chunks)
        completed = await asyncio.to_thread(_complete, task_id, token, conversation_id, response)
        if completed:
            logger.info("Task completed task_id=%s", task_id)
        else:
            logger.info("Discarded stale task result task_id=%s", task_id)
    except asyncio.CancelledError:
        await asyncio.to_thread(_fail, task_id, token, RuntimeError("worker shutting down"))
        raise
    except _StopRequested:
        await asyncio.to_thread(_finish_cancelled, task_id, token, "".join(chunks))
    except Exception as exc:
        if await asyncio.to_thread(_is_stop_requested, task_id):
            await asyncio.to_thread(_finish_cancelled, task_id, token, "".join(chunks))
        else:
            await asyncio.to_thread(_fail, task_id, token, exc)
    return True


async def run_worker(*, poll_interval: float = 1.0, timeout: int = DEFAULT_RUN_TIMEOUT) -> None:
    """Run until SIGINT/SIGTERM; active work is cancelled and released for retry."""
    stopping = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stopping.set)
        except (NotImplementedError, RuntimeError):
            pass
    while not stopping.is_set():
        if not await process_one(timeout=timeout):
            try:
                await asyncio.wait_for(stopping.wait(), timeout=poll_interval)
            except TimeoutError:
                pass


if __name__ == "__main__":
    asyncio.run(run_worker())
