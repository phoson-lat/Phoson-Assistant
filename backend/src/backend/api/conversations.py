from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import delete, select

from backend.api.auth import current_user
from backend.infrastructure.database.session import SessionLocal
from backend.models.conversation import Conversation, Message
from backend.models.delegated_task import DelegatedTask
from backend.models.worker_task import WorkerTask
from backend.schemas.auth import CurrentUser
from backend.integrations.engine.turns import display_parts
from backend.worker_status import PENDING
from backend.schemas.conversation import ConversationCreate, ConversationResult, MessageCreate, MessageResult

router = APIRouter(prefix="/conversations", tags=["conversations"])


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


@router.post("/{conversation_id}/messages", status_code=202, response_model=MessageResult)
def post_message(conversation_id: int, payload: MessageCreate, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        conversation = session.scalar(select(Conversation).where(
            Conversation.id == conversation_id, Conversation.user_id == user.id
        ).with_for_update())
        if conversation is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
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
        session.add(WorkerTask(conversation_id=conversation.id, message_id=message.id,
                               status="queued", attempts=0, payload={}))
        session.flush()
        session.refresh(message)
        return message


@router.get("/{conversation_id}/messages/{message_id}/task")
def get_message_task(conversation_id: int, message_id: int, user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        task = session.scalar(select(WorkerTask).join(Conversation, WorkerTask.conversation_id == Conversation.id).where(
            Conversation.id == conversation_id, Conversation.user_id == user.id, WorkerTask.message_id == message_id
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
                                   .order_by(Message.created_at, Message.id))
        return [MessageResult.model_validate(message, from_attributes=True).model_copy(
            update={"parts": display_parts(message.turn)}) for message in messages]
