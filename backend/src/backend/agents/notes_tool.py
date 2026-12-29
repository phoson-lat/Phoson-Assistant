"""The primary agent's own list of things to follow up on; background checks read it."""
from __future__ import annotations

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from backend.models.proactivity import AgentNote
from backend.models.user import User

MAX_NOTES = 30
MAX_NOTE = 500

PROMPT = """You keep a list of pending notes: things to follow up on, such as something the user is waiting for or asked
to be reminded of. Add one with keep_note when a conversation leaves something open, and remove it with close_note once
it is settled. Your background checks look at this list. Facts about the user belong in memory, not here."""


def notes_of(session: Session, user_id: int) -> list[AgentNote]:
    return list(session.scalars(select(AgentNote).where(AgentNote.user_id == user_id).order_by(AgentNote.id)))


def note_line(note_id: int, content: str) -> str:
    return f"[{note_id}] " + " ".join(content.split()).replace("<", "&lt;")


def note_tools(*, user_id: int | None, session_factory=None):
    """keep_note and close_note, or none without a user."""
    if user_id is None:
        return []
    if session_factory is None:
        from backend.infrastructure.database.session import SessionLocal
        session_factory = SessionLocal

    def keep(args: dict, context=None):
        text = args.get("text") if isinstance(args, dict) else None
        if not isinstance(text, str) or not text.strip() or len(text) > MAX_NOTE:
            raise ValueError(f"text must be 1 to {MAX_NOTE} characters")
        with session_factory.begin() as session:
            session.scalar(select(User.id).where(User.id == user_id).with_for_update())
            if session.scalar(select(func.count()).select_from(AgentNote).where(AgentNote.user_id == user_id)) >= MAX_NOTES:
                raise ValueError("The list is full; close a note that no longer matters first")
            note = AgentNote(user_id=user_id, content=text.strip())
            session.add(note)
            session.flush()
            return {"saved": True, "id": note.id}

    def close(args: dict, context=None):
        note_id = args.get("id") if isinstance(args, dict) else None
        if not isinstance(note_id, int):
            raise ValueError("id must be a number")
        with session_factory.begin() as session:
            removed = session.execute(delete(AgentNote).where(AgentNote.id == note_id, AgentNote.user_id == user_id))
            if not removed.rowcount:
                raise ValueError(f"No note {note_id}")
        return {"closed": True}

    from phoson_agent import AgentTool
    # "read_only": they touch nothing but the agent's own list.
    return [
        AgentTool(name="keep_note", description="Add something to follow up on to your pending notes.",
                  parameters={"type": "object", "properties": {"text": {"type": "string", "maxLength": MAX_NOTE}},
                              "required": ["text"], "additionalProperties": False}, handler=keep, metadata={}),
        AgentTool(name="close_note", description="Remove a pending note once it is settled.",
                  parameters={"type": "object", "properties": {"id": {"type": "integer"}},
                              "required": ["id"], "additionalProperties": False}, handler=close,
                  metadata={"read_only": True}),
    ]
