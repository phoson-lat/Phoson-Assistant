"""Queries and helpers for persistent agents."""
from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import and_, case, exists, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from backend.models.agent import Agent
from backend.models.conversation import Conversation
from backend.models.delegated_task import DelegatedTask
from backend.models.worker_task import WorkerTask

PRIMARY_NAME = "Phoson"
PRIMARY_ROLE = "Primary assistant"
# Bounds how many agents a user (or the primary agent on their behalf) can create.
MAX_AGENTS = 20


def ensure_primary_agent(session: Session, user_id: int) -> Agent:
    """Return the user's primary agent, creating it on first use. Safe under concurrency."""
    primary = session.scalar(select(Agent).where(Agent.user_id == user_id, Agent.is_primary.is_(True)))
    if primary is not None:
        return primary
    # The default name may already belong to one of the user's other agents.
    for name in (PRIMARY_NAME, f"{PRIMARY_NAME} assistant"):
        session.execute(pg_insert(Agent).values(
            user_id=user_id, name=name, role=PRIMARY_ROLE, is_primary=True,
        ).on_conflict_do_nothing())
        primary = session.scalar(select(Agent).where(Agent.user_id == user_id, Agent.is_primary.is_(True)))
        if primary is not None:
            return primary
    raise RuntimeError("Could not create the primary agent")


def find_owned_agent(session: Session, agent_id: int, user_id: int, *, for_update: bool = False) -> Agent | None:
    query = select(Agent).where(Agent.id == agent_id, Agent.user_id == user_id)
    if for_update:
        query = query.with_for_update()
    return session.scalar(query)


def find_agent_by_name(session: Session, user_id: int, name: str) -> Agent | None:
    return session.scalar(select(Agent).where(Agent.user_id == user_id, func.lower(Agent.name) == name.strip().lower()))


def list_agents(session: Session, user_id: int) -> list[Agent]:
    """The user's agents, primary first, then by name."""
    ensure_primary_agent(session, user_id)
    return list(session.scalars(select(Agent).where(Agent.user_id == user_id)
                                .order_by(Agent.is_primary.desc(), func.lower(Agent.name))))


def agent_count(session: Session, user_id: int) -> int:
    return session.scalar(select(func.count()).select_from(Agent).where(Agent.user_id == user_id)) or 0


@dataclass(frozen=True)
class AgentActivity:
    task_count: int = 0
    running_count: int = 0
    queued_count: int = 0


# A run being stopped is still working until its worker saves what it produced.
WORKING = ("running", "cancelling")


def _pending(conversation_id, *statuses: str):
    return exists(select(WorkerTask.id).where(WorkerTask.conversation_id == conversation_id, WorkerTask.status.in_(statuses)))


def agent_activity(session: Session, user_id: int) -> dict[int, AgentActivity]:
    """Per agent: how many tasks it owns and how many of them are running or queued right now.

    The primary agent also counts its own chat conversations as work in progress.
    """
    running = _pending(DelegatedTask.conversation_id, *WORKING)
    queued = _pending(DelegatedTask.conversation_id, "queued")
    rows = session.execute(
        select(
            DelegatedTask.agent_id,
            func.count(DelegatedTask.id),
            func.count(case((running, 1))),
            func.count(case((and_(~running, queued), 1))),
        ).where(DelegatedTask.user_id == user_id).group_by(DelegatedTask.agent_id)
    ).all()
    activity = {agent_id: AgentActivity(total, run, wait) for agent_id, total, run, wait in rows}

    primary = session.scalar(select(Agent.id).where(Agent.user_id == user_id, Agent.is_primary.is_(True)))
    if primary is not None:
        is_task = exists(select(DelegatedTask.id).where(DelegatedTask.conversation_id == Conversation.id))
        chats = select(Conversation.id).where(Conversation.user_id == user_id, ~is_task)
        chat_running = session.scalar(select(func.count()).select_from(WorkerTask).where(
            WorkerTask.conversation_id.in_(chats), WorkerTask.status.in_(WORKING))) or 0
        chat_queued = session.scalar(select(func.count()).select_from(WorkerTask).where(
            WorkerTask.conversation_id.in_(chats), WorkerTask.status == "queued")) or 0
        own = activity.get(primary, AgentActivity())
        activity[primary] = AgentActivity(own.task_count, own.running_count + chat_running, own.queued_count + chat_queued)
    return activity
