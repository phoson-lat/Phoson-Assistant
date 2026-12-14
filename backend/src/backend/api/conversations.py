from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import delete, select

from backend.api.auth import current_user
from backend.infrastructure.database.session import SessionLocal
from backend.models.attachment import MessageAttachment
from backend.models.conversation import Conversation, Message
from backend.models.task import Task
from backend.schemas.auth import CurrentUser
from backend.schemas.conversation import AttachmentView, ConversationCreate, ConversationResult, MessageCreate, MessageResult

router = APIRouter(prefix="/conversations", tags=["conversations"])


def _message_result(session, message) -> dict:
    attachments = session.scalars(
        select(MessageAttachment).where(MessageAttachment.message_id == message.id).order_by(MessageAttachment.id)
    ).all()
    task_id = None
    if message.role == "user":
        task_id = session.scalar(select(Task.id).where(Task.message_id == message.id))
    return {
        "id": message.id,
        "conversation_id": message.conversation_id,
        "role": message.role,
        "content": message.content,
        "created_at": message.created_at,
        "task_id": task_id,
        "attachments": [
            AttachmentView(id=row.id, filename=row.filename, mime_type=row.mime_type, size_bytes=row.size_bytes).model_dump()
            for row in attachments
        ],
    }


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
        pending = session.scalar(select(Task.id).where(
            Task.conversation_id == conversation_id, Task.status.in_(("queued", "running"))
        ).limit(1))
        if pending is not None:
            raise HTTPException(status_code=409, detail="Conversation has a pending response")
        session.execute(delete(Conversation).where(Conversation.id == conversation_id))


@router.post("/{conversation_id}/messages", status_code=202, response_model=MessageResult)
def post_message(conversation_id: int, payload: MessageCreate, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        conversation = session.scalar(select(Conversation).where(
            Conversation.id == conversation_id, Conversation.user_id == user.id
        ).with_for_update())
        if conversation is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        pending = session.scalar(select(Task.id).where(
            Task.conversation_id == conversation.id, Task.status.in_(("queued", "running"))
        ).limit(1))
        if pending is not None:
            raise HTTPException(status_code=409, detail="Conversation already has a pending response")
        message = Message(conversation_id=conversation.id, role="user", content=payload.content)
        session.add(message)
        session.flush()
        if payload.attachment_ids:
            unique_ids = list(dict.fromkeys(payload.attachment_ids))
            rows = session.scalars(select(MessageAttachment).where(
                MessageAttachment.id.in_(unique_ids),
                MessageAttachment.conversation_id == conversation.id,
                MessageAttachment.user_id == user.id,
                MessageAttachment.message_id.is_(None),
            ).with_for_update()).all()
            if len(rows) != len(unique_ids):
                raise HTTPException(status_code=422, detail="Attachments not found for this conversation")
            for row in rows:
                row.message_id = message.id
        session.add(Task(conversation_id=conversation.id, message_id=message.id,
                         status="queued", attempts=0, payload={}))
        session.flush()
        session.refresh(message)
        return _message_result(session, message)


@router.post("/{conversation_id}/messages/{message_id}/task/stop")
def stop_message_task(conversation_id: int, message_id: int, user: CurrentUser = Depends(current_user)):
    """Persist a stop request; the worker honors it at the next token/tool boundary."""
    from datetime import datetime, timezone

    with SessionLocal.begin() as session:
        task = session.scalar(select(Task).join(Conversation, Task.conversation_id == Conversation.id).where(
            Conversation.id == conversation_id, Conversation.user_id == user.id, Task.message_id == message_id
        ).with_for_update())
        if task is None:
            raise HTTPException(status_code=404, detail="Task not found")
        if task.status in ("queued", "running") and task.stop_requested_at is None:
            task.stop_requested_at = datetime.now(timezone.utc)
            session.flush()
        return {"id": task.id, "status": task.status, "stop_requested": task.stop_requested_at is not None}


@router.get("/{conversation_id}/messages/{message_id}/task")
def get_message_task(conversation_id: int, message_id: int, user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        task = session.scalar(select(Task).join(Conversation, Task.conversation_id == Conversation.id).where(
            Conversation.id == conversation_id, Conversation.user_id == user.id, Task.message_id == message_id
        ))
        if task is None:
            raise HTTPException(status_code=404, detail="Task not found")
        return {"id": task.id, "status": task.status, "attempts": task.attempts}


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
        return [_message_result(session, message) for message in messages]
