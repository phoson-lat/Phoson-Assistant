"""The user's background checks."""
from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend import proactivity, safety
from backend.api.auth import current_user
from backend.infrastructure.database.session import SessionLocal
from backend.models.proactivity import Proactivity
from backend.models.telegram import TelegramBot
from backend.models.user import User
from backend.schemas.auth import CurrentUser
from backend.schemas.proactivity import ProactivitySettings, ProactivityView

router = APIRouter(prefix="/proactivity", tags=["proactivity"])


def _view(session: Session, user_id: int, record: Proactivity | None) -> ProactivityView:
    telegram = session.scalar(select(TelegramBot.chat_id).where(TelegramBot.user_id == user_id)) is not None
    if record is None:
        return ProactivityView(telegram=telegram)
    saved = {name: getattr(record, name) for name in ProactivitySettings.model_fields}
    return ProactivityView(**saved | {"daily_budget_usd": float(record.daily_budget_usd)},
                           last_check_at=record.last_check_at, conversation_id=record.conversation_id, telegram=telegram)


def proactivity_record(session: Session, user_id: int) -> Proactivity:
    # Serialize first saves: two requests must not both insert the row.
    session.scalar(select(User.id).where(User.id == user_id).with_for_update())
    record = session.get(Proactivity, user_id)
    if record is None:
        record = Proactivity(user_id=user_id)
        session.add(record)
        session.flush()
    return record


@router.get("", response_model=ProactivityView)
def get_proactivity(user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        return _view(session, user.id, session.get(Proactivity, user.id))


@router.put("", response_model=ProactivityView)
def save_proactivity(payload: ProactivitySettings, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        record = proactivity_record(session, user.id)
        for name, value in payload.model_dump().items():
            setattr(record, name, Decimal(str(value)) if name == "daily_budget_usd" else value)
        # The new interval and hours count from now.
        record.next_check_at = None
        session.flush()
        return _view(session, user.id, record)


@router.post("/check", response_model=ProactivityView)
def check_now(user: CurrentUser = Depends(current_user)):
    """A check right away, whatever the hours, to try the settings."""
    with SessionLocal.begin() as session:
        record = proactivity_record(session, user.id)
        blocked = safety.blocked_reason(session, user.id)
        if blocked:
            raise HTTPException(status_code=409, detail=blocked)
        if not proactivity.start_check(session, record, datetime.now(UTC), forced=True):
            raise HTTPException(status_code=409, detail="A check is already running.")
        session.flush()
        return _view(session, user.id, record)
