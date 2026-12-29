"""The user's background checks."""
from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend import proactivity, safety
from backend.proactivity import proactivity_record
from backend.api.auth import current_user
from backend.infrastructure.database.session import SessionLocal
from backend.agents.notes_tool import notes_of
from backend.mcp_servers.tools import enabled_servers, server_tools
from backend.models.mcp import McpServer
from backend.models.proactivity import AgentNote, Proactivity
from backend.models.telegram import TelegramBot
from backend.schemas.auth import CurrentUser
from backend.schemas.proactivity import STORED, NoteView, ProactivitySettings, ProactivityView, SourceView

router = APIRouter(prefix="/proactivity", tags=["proactivity"])


def _view(session: Session, user_id: int, record: Proactivity | None) -> ProactivityView:
    telegram = session.scalar(select(TelegramBot.chat_id).where(TelegramBot.user_id == user_id)) is not None
    servers = enabled_servers(session, user_id)
    extra = {
        "telegram": telegram,
        # A server turned off keeps its permission, so saving other settings must not drop it.
        "background_sources": list(session.scalars(select(McpServer.id).where(
            McpServer.user_id == user_id, McpServer.background_read.is_(True)).order_by(McpServer.id))),
        "sources": [SourceView(id=server.id, name=server.name, icon=server.icon,
                               read_tools=sum(bool(tool.get("read_only")) for _, tool in server_tools(server)))
                    for server in servers],
        "notes": [NoteView(id=note.id, content=note.content, created_at=note.created_at) for note in notes_of(session, user_id)],
    }
    if record is None:
        return ProactivityView(**extra)
    saved = {name: getattr(record, name) for name in STORED}
    return ProactivityView(**saved | {"daily_budget_usd": float(record.daily_budget_usd)}, **extra,
                           last_check_at=record.last_check_at, conversation_id=record.conversation_id)


@router.get("", response_model=ProactivityView)
def get_proactivity(user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        return _view(session, user.id, session.get(Proactivity, user.id))


@router.put("", response_model=ProactivityView)
def save_proactivity(payload: ProactivitySettings, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        record = proactivity_record(session, user.id)
        if payload.background_sources is not None:
            for server in session.scalars(select(McpServer).where(McpServer.user_id == user.id)):
                server.background_read = server.id in payload.background_sources
        for name, value in payload.model_dump(exclude={"background_sources"}).items():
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


@router.post("/brief", response_model=ProactivityView)
def brief_now(user: CurrentUser = Depends(current_user)):
    """A brief right away, to see what it says."""
    with SessionLocal.begin() as session:
        record = proactivity_record(session, user.id)
        blocked = safety.blocked_reason(session, user.id)
        if blocked:
            raise HTTPException(status_code=409, detail=blocked)
        if not proactivity.start_brief(session, record, datetime.now(UTC), forced=True):
            raise HTTPException(status_code=409, detail="A check is already running.")
        session.flush()
        return _view(session, user.id, record)


@router.delete("/notes/{note_id}", status_code=204)
def delete_note(note_id: int, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        note = session.get(AgentNote, note_id)
        if note is None or note.user_id != user.id:
            raise HTTPException(status_code=404, detail="Note not found")
        session.delete(note)
