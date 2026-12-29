"""Pausing all agents and limiting their monthly spend. Only the user changes these."""
from __future__ import annotations

import os
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from backend import memory_learning, safety
from backend.api.auth import current_user
from backend.infrastructure.database.session import SessionLocal
from backend.models.agent_memory import MemoryLearning
from backend.models.safety import Safety
from backend.schemas.auth import CurrentUser
from backend.schemas.safety import SafetyUpdate, SafetyView

router = APIRouter(prefix="/safety", tags=["safety"])


def _commands_run_on() -> str:
    if os.environ.get("SANDBOX_ENABLED", "").strip().lower() not in {"1", "true", "yes", "on"}:
        return "off"
    host = urlsplit(os.environ.get("SANDBOX_URL", "").strip()).hostname
    if host == "sandbox":
        return "sandbox"
    # "host" is the same test the updater uses; elsewhere, nobody can tell what runs them.
    return "host" if host == "host.docker.internal" else "other"


def _view(session: Session, user_id: int) -> SafetyView:
    settings = session.get(Safety, user_id)
    spent, unpriced = safety.spent_this_month(session, user_id)
    limit = settings.monthly_limit_usd if settings else None
    return SafetyView(paused=bool(settings and settings.paused), monthly_limit_usd=None if limit is None else float(limit),
                      spent_usd=spent, unpriced=unpriced, commands=_commands_run_on(),
                      learn=(learning := session.get(MemoryLearning, user_id)) is None or learning.enabled)


@router.get("", response_model=SafetyView)
def get_safety(user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        return _view(session, user.id)


@router.patch("", response_model=SafetyView)
def set_safety(payload: SafetyUpdate, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        # Before the safety row: the scheduler locks the user first.
        if payload.learn is not None:
            learning = memory_learning.learning_record(session, user.id)
            learning.enabled = payload.learn
            if not payload.learn:
                memory_learning.stop_runs(session, learning)
        settings = safety.settings_to_change(session, user.id)
        if payload.paused is not None:
            settings.paused = payload.paused
        if "monthly_limit_usd" in payload.model_fields_set:
            settings.monthly_limit_usd = payload.monthly_limit_usd
    # Stopped only once the pause is committed: a run claimed before then may not have seen it
    # (the first time there is no row to lock), and this sweep is what catches it.
    if payload.paused:
        with SessionLocal.begin() as session:
            safety.stop_runs(session, user.id)
    with SessionLocal() as session:
        return _view(session, user.id)
