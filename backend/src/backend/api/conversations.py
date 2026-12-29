from fastapi import APIRouter, Depends, HTTPException, Response
from fastapi.responses import JSONResponse
from sqlalchemy import delete, func, select

from backend import browser_live
from backend.api.auth import current_user
from backend.infrastructure.database.session import SessionLocal
from backend.api.attachments import remove_conversation_files
from backend.models.attachment import MessageAttachment
from backend.models.conversation import Conversation, Message
from backend.models.agent_memory import MemoryLearning
from backend.models.delegated_task import DelegatedTask
from backend.models.proactivity import Proactivity
from backend.models.worker_task import WorkerTask
from backend.models.worker_task_event import WorkerTaskEvent
from backend.schemas.auth import CurrentUser
from backend.integrations.engine.turns import display_parts
from backend.worker_status import PENDING
from backend.usage import by_worker_task
from backend.schemas.usage import MessageUsage
from backend.schemas.conversation import (AttachmentView, ConversationCreate, ConversationResult, ConversationSummary, MessageCreate,
                                          MessageResult)

router = APIRouter(prefix="/conversations", tags=["conversations"])


def _attachment_view(item: MessageAttachment) -> AttachmentView:
    return AttachmentView(id=item.id, filename=item.filename, mime_type=item.mime_type, size_bytes=item.size_bytes,
                          source_path=item.source_path)


MAX_LISTED = 200


def _summaries(session, user_id: int, *where, limit: int = MAX_LISTED) -> list[ConversationSummary]:
    updated = func.coalesce(func.max(Message.created_at), Conversation.created_at)
    rows = session.execute(
        select(Conversation.id, Conversation.title, Conversation.channel, Conversation.created_at, updated.label("updated_at"))
        .outerjoin(Message, Message.conversation_id == Conversation.id)
        .where(Conversation.user_id == user_id, *where)
        .group_by(Conversation.id).order_by(updated.desc(), Conversation.id.desc()).limit(limit)).all()
    own = {conversation_id for model in (Proactivity, MemoryLearning)
           for conversation_id in session.scalars(select(model.conversation_id).where(model.user_id == user_id))}
    return [ConversationSummary(id=row.id, title=row.title, created_at=row.created_at, updated_at=row.updated_at,
                                channel="auto" if row.id in own else "telegram" if row.channel == "telegram" else "web")
            for row in rows]


@router.get("", response_model=list[ConversationSummary])
def list_conversations(user: CurrentUser = Depends(current_user)):
    """The user's conversations, the most recently written first. Delegated tasks have their own page."""
    with SessionLocal() as session:
        return _summaries(
            session, user.id, Conversation.id.in_(select(Message.conversation_id).correlate(None)),
            Conversation.id.not_in(select(DelegatedTask.conversation_id).where(DelegatedTask.user_id == user.id)))


@router.get("/{conversation_id}", response_model=ConversationSummary)
def get_conversation(conversation_id: int, user: CurrentUser = Depends(current_user)):
    """One conversation, also when it is too old to be listed."""
    with SessionLocal() as session:
        found = _summaries(session, user.id, Conversation.id == conversation_id, limit=1)
    if not found:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return found[0]


@router.post("", status_code=201, response_model=ConversationResult)
def create_conversation(payload: ConversationCreate, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        conversation = Conversation(user_id=user.id, title=payload.title)
        session.add(conversation)
        session.flush()
        session.refresh(conversation)
        return conversation


@router.delete("/{conversation_id}", status_code=204)
def delete_conversation(conversation_id: int, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        conversation = session.scalar(select(Conversation.id).where(
            Conversation.id == conversation_id, Conversation.user_id == user.id
        ).with_for_update())
        if conversation is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        pending = session.scalar(select(WorkerTask.id).where(
            WorkerTask.conversation_id == conversation_id, WorkerTask.status.in_(PENDING)
        ).limit(1))
        if pending is not None:
            raise HTTPException(status_code=409, detail="Conversation has a pending response")
        session.execute(delete(Conversation).where(Conversation.id == conversation_id))
    remove_conversation_files(conversation_id)


@router.get("/{conversation_id}/browser")
def browser_view(conversation_id: int, user: CurrentUser = Depends(current_user)):
    """The last thing the agent's browser showed in this conversation; 204 when there is nothing."""
    with SessionLocal() as session:
        owned = session.scalar(select(Conversation.id).where(
            Conversation.id == conversation_id, Conversation.user_id == user.id))
    if owned is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    view = browser_live.load(conversation_id)
    if view is None:
        return Response(status_code=204)
    return JSONResponse(view, headers={"Cache-Control": "no-store"})


@router.post("/{conversation_id}/messages", status_code=202, response_model=MessageResult)
def post_message(conversation_id: int, payload: MessageCreate, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        conversation = session.scalar(select(Conversation).where(
            Conversation.id == conversation_id, Conversation.user_id == user.id
        ).with_for_update())
        if conversation is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        # A message written here would never reach the Telegram chat, so it reads only.
        if conversation.channel == "telegram":
            raise HTTPException(status_code=409, detail="Reply in Telegram: this conversation is read-only here")
        pending = session.scalar(select(WorkerTask.id).where(
            WorkerTask.conversation_id == conversation.id, WorkerTask.status.in_(PENDING)
        ).limit(1))
        # Task conversations queue follow-up messages after the current turn, as the
        # proposal requires; ordinary chats still allow only one pending response.
        task_conversation = session.scalar(select(DelegatedTask).where(
            DelegatedTask.conversation_id == conversation.id
        ))
        if task_conversation is not None and not task_conversation.enabled:
            raise HTTPException(status_code=409, detail="Task is paused")
        if pending is not None and task_conversation is None:
            raise HTTPException(status_code=409, detail="Conversation already has a pending response")
        message = Message(conversation_id=conversation.id, role="user", content=payload.content)
        session.add(message)
        session.flush()
        attachments = []
        if payload.attachment_ids:
            wanted = list(dict.fromkeys(payload.attachment_ids))
            attachments = session.scalars(select(MessageAttachment).where(
                MessageAttachment.id.in_(wanted), MessageAttachment.conversation_id == conversation.id,
                MessageAttachment.user_id == user.id, MessageAttachment.message_id.is_(None),
                MessageAttachment.call_id.is_(None),
            ).order_by(MessageAttachment.id).with_for_update()).all()
            if len(attachments) != len(wanted):
                raise HTTPException(status_code=422, detail="Some attachments were not found or were already sent")
            for attachment in attachments:
                attachment.message_id = message.id
        session.add(WorkerTask(conversation_id=conversation.id, message_id=message.id,
                               status="queued", attempts=0, payload={}))
        session.flush()
        session.refresh(message)
        return MessageResult.model_validate(message, from_attributes=True).model_copy(
            update={"attachments": [_attachment_view(item) for item in attachments]})


@router.get("/{conversation_id}/messages/{message_id}/task")
def get_message_task(conversation_id: int, message_id: int, user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        task = session.scalar(select(WorkerTask).join(Conversation, WorkerTask.conversation_id == Conversation.id).where(
            Conversation.id == conversation_id, Conversation.user_id == user.id, WorkerTask.message_id == message_id
        ))
        if task is None:
            raise HTTPException(status_code=404, detail="Task not found")
        result = {"id": task.id, "status": task.status, "attempts": task.attempts}
        if task.status == "failed":
            failed = session.scalar(select(WorkerTaskEvent.data).where(
                WorkerTaskEvent.worker_task_id == task.id, WorkerTaskEvent.type == "task.failed",
            ).order_by(WorkerTaskEvent.sequence.desc()).limit(1)) or {}
            result |= {key: failed[key] for key in ("reason", "detail") if failed.get(key)}
        return result


@router.get("/{conversation_id}/messages", response_model=list[MessageResult])
def list_messages(conversation_id: int, user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        owned = session.scalar(select(Conversation.id).where(
            Conversation.id == conversation_id, Conversation.user_id == user.id
        ))
        if owned is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        messages = session.scalars(select(Message).where(Message.conversation_id == conversation_id)
                                   .order_by(Message.created_at, Message.id)).all()
        attached: dict[int, list[MessageAttachment]] = {}
        for item in session.scalars(select(MessageAttachment).where(
                MessageAttachment.conversation_id == conversation_id, MessageAttachment.message_id.is_not(None))
                .order_by(MessageAttachment.id)):
            attached.setdefault(item.message_id, []).append(item)
        # A run answers the user message it was queued for, so a reply's usage is that of the run
        # of the user message before it.
        runs = dict(session.execute(select(WorkerTask.message_id, WorkerTask.id).where(
            WorkerTask.conversation_id == conversation_id)).all())
        usage = by_worker_task(session, runs.values())
        results = []
        asked: int | None = None
        for message in messages:
            if message.role == "user":
                asked = message.id
            spent = usage.get(runs.get(asked)) if message.role == "assistant" and asked is not None else None
            parts, files = _with_shared_files(display_parts(message.turn), attached.get(message.id, []))
            results.append(MessageResult.model_validate(message, from_attributes=True).model_copy(
                update={"parts": parts, "attachments": files, "usage": MessageUsage(**spent) if spent else None}))
        return results


def _with_shared_files(parts: list[dict] | None, items: list[MessageAttachment]) -> tuple[list[dict] | None, list[AttachmentView]]:
    """Files an agent shared go with the tool call that shared them; the rest stay with the message."""
    calls = {part["tool"]["callId"]: part["tool"] for part in parts or [] if part.get("kind") == "tool"}
    rest = []
    for item in items:
        call = calls.get(item.call_id) if item.call_id else None
        if call is None:
            rest.append(_attachment_view(item))
        else:
            call.setdefault("files", []).append(_attachment_view(item).model_dump())
    return parts, rest
