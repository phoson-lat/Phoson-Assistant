"""Pausing a user's agents and limiting what they spend. Checked before every run."""
from __future__ import annotations

from datetime import UTC, datetime
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from backend.models.approval import Approval
from backend.models.conversation import Conversation
from backend.models.safety import Safety
from backend.models.usage import UsageRecord
from backend.models.worker_task import WorkerTask
from backend.tasks.cancel import stop_waiting
from backend.tasks.service import user_timezone

PAUSED = "Your agents are paused. Resume them in Settings → Autonomy & safety."
OVER_LIMIT = "Your monthly spending limit is reached. Raise it in Settings → Autonomy & safety."


def month_start(session: Session, user_id: int, now: datetime | None = None) -> datetime:
    """When the current month began in the user's timezone."""
    local = (now or datetime.now(UTC)).astimezone(ZoneInfo(user_timezone(session, user_id)))
    return local.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


def spent_this_month(session: Session, user_id: int, now: datetime | None = None) -> tuple[float, bool]:
    """(dollars spent, whether some calls had no known price and are not in that figure)."""
    spent, unpriced = session.execute(select(
        func.coalesce(func.sum(UsageRecord.cost_usd), 0), func.coalesce(func.bool_or(~UsageRecord.cost_known), False),
    ).where(UsageRecord.user_id == user_id, UsageRecord.created_at >= month_start(session, user_id, now))).one()
    return float(spent), bool(unpriced)


def blocked_reason(session: Session, user_id: int, now: datetime | None = None) -> str | None:
    """Why the user's agents may not start work now, or None.

    The row is share-locked, so a run being started waits for a pause being saved.
    """
    settings = session.scalar(select(Safety).where(Safety.user_id == user_id).with_for_update(read=True))
    if settings is None:
        return None
    if settings.paused:
        return PAUSED
    if settings.monthly_limit_usd is not None and spent_this_month(session, user_id, now)[0] >= float(settings.monthly_limit_usd):
        return OVER_LIMIT
    return None


def settings_to_change(session: Session, user_id: int) -> Safety:
    """The user's row, created if needed and locked until the transaction ends."""
    session.execute(insert(Safety).values(user_id=user_id).on_conflict_do_nothing())
    return session.get(Safety, user_id, with_for_update=True, populate_existing=True)


def stop_runs(session: Session, user_id: int) -> None:
    """Stop what is running or waiting for an approval. Queued runs are refused when their turn comes."""
    runs = session.scalars(select(WorkerTask).join(Conversation, Conversation.id == WorkerTask.conversation_id).where(
        Conversation.user_id == user_id, WorkerTask.status.in_(("running", "waiting")),
    ).with_for_update(of=WorkerTask)).all()
    for run in runs:
        if run.status == "running":
            run.status = "cancelling"  # The worker stops the agent where it is.
        else:
            stop_waiting(session, run)
