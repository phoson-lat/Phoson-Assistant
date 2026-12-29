"""Agent memory, kept across conversations: general notes always in the prompt, and topics
opened when needed. Every change is recorded, so it can be undone."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from backend.models.agent_memory import AgentMemory, MemoryRevision, MemoryTopic

# Memory is read into every conversation the agent runs, so its size bounds the cost of each turn.
MAX_MEMORY_CHARS = 12_000
ACTIONS = ("append", "replace", "rewrite")
MAX_TOPIC_CHARS = 8_000
MAX_TOPICS = 30
MAX_NAME = 60
KEEP_REVISIONS = 100


class Changed(ValueError):
    """The memory is not what the caller read."""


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


def edit(content: str, action: str, text: str, old_text: str | None = None, limit: int = MAX_MEMORY_CHARS) -> str:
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
    check_size(new, limit)
    return new


def check_size(content: str, limit: int = MAX_MEMORY_CHARS) -> None:
    if len(content) > limit:
        raise ValueError(f"Memory would be {len(content)} characters; the limit is {limit}. "
                         "Condense it with action 'rewrite'.")


def topic_name(name: str) -> str:
    cleaned = " ".join(name.split())
    if not cleaned or len(cleaned) > MAX_NAME:
        raise ValueError(f"A topic name has 1 to {MAX_NAME} characters")
    return cleaned


def topics(session: Session, agent_id: int) -> list[MemoryTopic]:
    return list(session.scalars(select(MemoryTopic).where(MemoryTopic.agent_id == agent_id)
                                .order_by(func.lower(MemoryTopic.name))))


def find_topic(session: Session, agent_id: int, name: str) -> MemoryTopic | None:
    wanted = topic_name(name).lower()
    return next((item for item in topics(session, agent_id) if item.name.lower() == wanted), None)


def write(session: Session, agent_id: int, topic: str | None, change, *, author: str) -> str:
    """Change the general notes, or one topic, with `change(content) -> content`.

    A topic left empty is deleted. Returns the new content.
    """
    # The general notes' row is the lock for all of the agent's memory.
    memory = lock_memory(session, agent_id)
    if topic is None:
        before, after = memory.content, change(memory.content)
        if after != before:
            memory.content, memory.version = after, memory.version + 1
    else:
        name = topic_name(topic)
        row = find_topic(session, agent_id, name)
        name = row.name if row else name
        before = row.content if row else ""
        after = change(before)
        check_size(after, MAX_TOPIC_CHARS)
        if after != before:
            if not after:
                session.delete(row)
            elif row:
                row.content = after
            else:
                if len(topics(session, agent_id)) >= MAX_TOPICS:
                    raise ValueError(f"There are already {MAX_TOPICS} topics; add to one of them")
                session.add(MemoryTopic(agent_id=agent_id, name=name, content=after))
        topic = name
    if after != before:
        revision = MemoryRevision(agent_id=agent_id, topic=topic, before=before, after=after, author=author)
        session.add(revision)
        session.flush()
        if topic is not None and after:
            # Never reused, so an edit of a deleted topic cannot pass for one of its successor.
            find_topic(session, agent_id, topic).version = revision.id
        kept = select(MemoryRevision.id).where(MemoryRevision.agent_id == agent_id).order_by(MemoryRevision.id.desc()).limit(KEEP_REVISIONS)
        session.execute(delete(MemoryRevision).where(MemoryRevision.agent_id == agent_id, MemoryRevision.id.not_in(kept)))
    return after


def history(session: Session, agent_id: int, limit: int = 30) -> list[MemoryRevision]:
    return list(session.scalars(select(MemoryRevision).where(MemoryRevision.agent_id == agent_id)
                                .order_by(MemoryRevision.id.desc()).limit(limit)))


def undo(session: Session, agent_id: int, revision_id: int) -> None:
    """Put back what a change replaced, unless something changed there since."""
    revision = session.scalar(select(MemoryRevision).where(
        MemoryRevision.id == revision_id, MemoryRevision.agent_id == agent_id))
    if revision is None:
        raise LookupError("Change not found")

    def back(content: str) -> str:
        if content != revision.after:
            raise Changed("That memory has changed since; undo the later change first")
        return revision.before

    write(session, agent_id, revision.topic, back, author="user")
