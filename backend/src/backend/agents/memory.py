"""Agent memory: one Markdown document per agent that the agent keeps across conversations."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from backend.models.agent_memory import AgentMemory

# Memory is read into every conversation the agent runs, so its size bounds the cost of each turn.
MAX_MEMORY_CHARS = 12_000
ACTIONS = ("append", "replace", "rewrite")


@dataclass(frozen=True)
class MemorySnapshot:
    content: str
    version: int
    updated_at: datetime | None


def read_memory(session: Session, agent_id: int) -> MemorySnapshot:
    row = session.get(AgentMemory, agent_id)
    if row is None:
        return MemorySnapshot("", 0, None)
    return MemorySnapshot(row.content, row.version, row.updated_at)


def lock_memory(session: Session, agent_id: int) -> AgentMemory:
    """The agent's memory row, created if missing and locked until the transaction ends."""
    session.execute(pg_insert(AgentMemory).values(agent_id=agent_id).on_conflict_do_nothing())
    return session.scalar(select(AgentMemory).where(AgentMemory.agent_id == agent_id).with_for_update().execution_options(populate_existing=True))


def edit(content: str, action: str, text: str, old_text: str | None = None) -> str:
    """Apply one memory edit and return the new content. Raises ValueError with a message for the agent."""
    if action == "append":
        if not text.strip():
            raise ValueError("text must not be empty")
        new = (content.rstrip("\n") + "\n\n" + text.strip()) if content.strip() else text.strip()
    elif action == "replace":
        if not old_text:
            raise ValueError("old_text is required for replace")
        count = content.count(old_text)
        if count != 1:
            raise ValueError("old_text was not found in memory" if count == 0 else "old_text appears more than once; include more context")
        new = content.replace(old_text, text, 1)
    elif action == "rewrite":
        new = text.strip()
    else:
        raise ValueError(f"action must be one of: {', '.join(ACTIONS)}")
    check_size(new)
    return new


def check_size(content: str) -> None:
    if len(content) > MAX_MEMORY_CHARS:
        raise ValueError(f"Memory would be {len(content)} characters; the limit is {MAX_MEMORY_CHARS}. "
                         "Condense it with action 'rewrite'.")
