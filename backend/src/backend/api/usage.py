"""Spend visibility: tokens and estimated cost per run, per agent and per model."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, Query

from backend.api.auth import current_user
from backend.infrastructure.database.session import SessionLocal
from backend.models.user import UserPreferencesRecord
from backend.schemas.auth import CurrentUser
from backend.schemas.usage import RunUsage, UsageSummary
from backend.usage import recent_runs, summary

router = APIRouter(prefix="/usage", tags=["usage"])


def _timezone(session, user_id: int) -> str:
    record = session.get(UserPreferencesRecord, user_id)
    name = (record.preferences or {}).get("timezone") if record and isinstance(record.preferences, dict) else None
    try:
        ZoneInfo(str(name))
        return str(name)
    except (ZoneInfoNotFoundError, ValueError):
        return "UTC"


@router.get("", response_model=UsageSummary)
def get_usage(days: int = Query(30, ge=1, le=366), user: CurrentUser = Depends(current_user)):
    """Spend over the last `days` days, counted in whole days of the user's timezone."""
    with SessionLocal() as session:
        timezone = _timezone(session, user.id)
        today = datetime.now(ZoneInfo(timezone)).replace(hour=0, minute=0, second=0, microsecond=0)
        since = (today - timedelta(days=days - 1)).astimezone(UTC)
        return {"days": days, "since": since, "timezone": timezone, **summary(session, user.id, since, timezone)}


@router.get("/runs", response_model=list[RunUsage])
def list_runs(limit: int = Query(20, ge=1, le=100), agent_id: int | None = None,
              user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        return recent_runs(session, user.id, limit, agent_id)
