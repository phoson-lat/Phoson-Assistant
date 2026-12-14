"""Pending approvals/questions for the chat thread (poll + decide/answer)."""
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select

from backend.api.auth import current_user
from backend.infrastructure.database.session import SessionLocal
from backend.models.interaction import AgentQuestion, Approval
from backend.schemas.auth import CurrentUser
from backend.schemas.interaction import (
    ApprovalDecide,
    ApprovalView,
    PendingInteractions,
    QuestionAnswer,
    QuestionView,
)

router = APIRouter(prefix="/users/me/interactions", tags=["interactions"])
approvals_router = APIRouter(prefix="/users/me/approvals", tags=["interactions"])
questions_router = APIRouter(prefix="/users/me/questions", tags=["interactions"])


def _expire_stale(session, model, now):
    stale = session.scalars(
        select(model).where(model.status == "pending", model.expires_at < now)
    ).all()
    for row in stale:
        row.status = "expired"
        row.decided_at = now
    return stale


@router.get("/pending", response_model=PendingInteractions)
def pending_interactions(user: CurrentUser = Depends(current_user)):
    now = datetime.now(timezone.utc)
    with SessionLocal.begin() as session:
        _expire_stale(session, Approval, now)
        _expire_stale(session, AgentQuestion, now)
        approvals = session.scalars(
            select(Approval).where(Approval.user_id == user.id, Approval.status == "pending").order_by(Approval.id)
        ).all()
        questions = session.scalars(
            select(AgentQuestion).where(AgentQuestion.user_id == user.id, AgentQuestion.status == "pending").order_by(AgentQuestion.id)
        ).all()
        return PendingInteractions(
            approvals=[ApprovalView.model_validate(row, from_attributes=True) for row in approvals],
            questions=[QuestionView.model_validate(row, from_attributes=True) for row in questions],
        )


@router.get("/recent", response_model=PendingInteractions)
def recent_interactions(conversation_id: int, limit: int = 20, user: CurrentUser = Depends(current_user)):
    """Settled interactions for a conversation, so the thread can render them in place after a reload."""
    capped = max(1, min(limit, 50))
    with SessionLocal() as session:
        approvals = session.scalars(
            select(Approval).where(
                Approval.user_id == user.id,
                Approval.conversation_id == conversation_id,
                Approval.status.in_(("approved", "rejected")),
            ).order_by(Approval.created_at, Approval.id).limit(capped)
        ).all()
        questions = session.scalars(
            select(AgentQuestion).where(
                AgentQuestion.user_id == user.id,
                AgentQuestion.conversation_id == conversation_id,
                AgentQuestion.status.in_(("answered", "cancelled")),
            ).order_by(AgentQuestion.created_at, AgentQuestion.id).limit(capped)
        ).all()
        return PendingInteractions(
            approvals=[ApprovalView.model_validate(row, from_attributes=True) for row in approvals],
            questions=[QuestionView.model_validate(row, from_attributes=True) for row in questions],
        )


@approvals_router.post("/{approval_id}/decide", response_model=ApprovalView)
def decide_approval(approval_id: int, payload: ApprovalDecide, user: CurrentUser = Depends(current_user)):
    now = datetime.now(timezone.utc)
    with SessionLocal.begin() as session:
        row = session.scalar(
            select(Approval).where(Approval.id == approval_id, Approval.user_id == user.id).with_for_update()
        )
        if row is None:
            raise HTTPException(status_code=404, detail="Approval not found")
        if row.status != "pending":
            raise HTTPException(status_code=409, detail="Approval is no longer pending")
        if row.expires_at < now:
            row.status = "expired"
            row.decided_at = now
            raise HTTPException(status_code=409, detail="Approval has expired")
        row.status = payload.decision
        row.decided_at = now
        session.flush()
        return ApprovalView.model_validate(row, from_attributes=True)


def _validate_answer(payload: dict, answer: QuestionAnswer) -> None:
    questions = {q.get("id"): q for q in payload.get("questions") or []}
    for question_id, option_ids in answer.selections.items():
        question = questions.get(question_id)
        if question is None:
            raise HTTPException(status_code=422, detail=f"Unknown question: {question_id}")
        valid = {option.get("id") for option in question.get("options") or []}
        if any(option_id not in valid for option_id in option_ids):
            raise HTTPException(status_code=422, detail=f"Unknown option for question: {question_id}")
        if not question.get("multi_select", False) and len(option_ids) > 1:
            raise HTTPException(status_code=422, detail=f"Question allows a single choice: {question_id}")


@questions_router.post("/{question_id}/answer", response_model=QuestionView)
def answer_question(question_id: int, payload: QuestionAnswer, user: CurrentUser = Depends(current_user)):
    now = datetime.now(timezone.utc)
    with SessionLocal.begin() as session:
        row = session.scalar(
            select(AgentQuestion).where(AgentQuestion.id == question_id, AgentQuestion.user_id == user.id).with_for_update()
        )
        if row is None:
            raise HTTPException(status_code=404, detail="Question not found")
        if row.status != "pending":
            raise HTTPException(status_code=409, detail="Question is no longer pending")
        if row.expires_at < now:
            row.status = "expired"
            row.decided_at = now
            raise HTTPException(status_code=409, detail="Question has expired")
        _validate_answer(row.payload, payload)
        row.answer = payload.model_dump()
        row.status = "answered"
        row.decided_at = now
        session.flush()
        return QuestionView.model_validate(row, from_attributes=True)


@questions_router.post("/{question_id}/cancel", response_model=QuestionView)
def cancel_question(question_id: int, user: CurrentUser = Depends(current_user)):
    now = datetime.now(timezone.utc)
    with SessionLocal.begin() as session:
        row = session.scalar(
            select(AgentQuestion).where(AgentQuestion.id == question_id, AgentQuestion.user_id == user.id).with_for_update()
        )
        if row is None:
            raise HTTPException(status_code=404, detail="Question not found")
        if row.status != "pending":
            raise HTTPException(status_code=409, detail="Question is no longer pending")
        row.status = "cancelled"
        row.decided_at = now
        session.flush()
        return QuestionView.model_validate(row, from_attributes=True)
