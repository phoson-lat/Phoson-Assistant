"""What the agent proposes, and the user's answer to it."""
from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend import proactivity, safety, suggestions
from backend.api.auth import current_user
from backend.api.proactivity import proactivity_record
from backend.infrastructure.database.session import SessionLocal
from backend.models.conversation import Conversation
from backend.models.worker_task import WorkerTask
from backend.schemas.auth import CurrentUser
from backend.schemas.suggestion import Accepted, SuggestionsView, SuggestionView
from backend.tasks.service import enqueue_message
from backend.worker_status import PENDING

router = APIRouter(prefix="/suggestions", tags=["suggestions"])


def _view(session: Session, user_id: int) -> SuggestionsView:
    latest = session.scalar(select(WorkerTask.status).join(Conversation, Conversation.id == WorkerTask.conversation_id).where(
        Conversation.user_id == user_id, WorkerTask.payload["trigger"].astext == suggestions.TRIGGER)
        .order_by(WorkerTask.id.desc()).limit(1))
    return SuggestionsView(items=[SuggestionView.model_validate(item) for item in suggestions.pending(session, user_id)],
                           generating=latest in PENDING, failed=latest == "failed")


@router.get("", response_model=SuggestionsView)
def list_suggestions(user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        return _view(session, user.id)


@router.post("/generate", response_model=SuggestionsView)
def generate(user: CurrentUser = Depends(current_user)):
    """Ask for suggestions now, whether or not the background checks are on."""
    with SessionLocal.begin() as session:
        record = proactivity_record(session, user.id)
        blocked = safety.blocked_reason(session, user.id)
        if blocked:
            raise HTTPException(status_code=409, detail=blocked)
        if not proactivity.start_suggestions(session, record, datetime.now(UTC), forced=True):
            raise HTTPException(status_code=409, detail="Your agent is already looking.")
        session.flush()
        return _view(session, user.id)


def _decide(session: Session, user_id: int, suggestion_id: int, status: str):
    suggestion = suggestions.decide(session, user_id, suggestion_id, status)
    if suggestion is None:
        raise HTTPException(status_code=404, detail="That suggestion is no longer open.")
    return suggestion


@router.post("/{suggestion_id}/accept", response_model=Accepted)
def accept(suggestion_id: int, user: CurrentUser = Depends(current_user)):
    """An action starts in a new conversation; an automation is accepted by saving its task."""
    with SessionLocal.begin() as session:
        suggestion = _decide(session, user.id, suggestion_id, "accepted")
        if suggestion.kind != "action":
            raise HTTPException(status_code=409, detail="Review it and save it as a task.")
        conversation = Conversation(user_id=user.id, title=suggestion.title)
        session.add(conversation)
        session.flush()
        enqueue_message(session, conversation.id, suggestion.request)
        return Accepted(conversation_id=conversation.id)


@router.post("/{suggestion_id}/dismiss", status_code=204)
def dismiss(suggestion_id: int, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        _decide(session, user.id, suggestion_id, "dismissed")
