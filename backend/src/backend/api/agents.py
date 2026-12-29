"""Authenticated CRUD for the user's persistent agents."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from backend.agents.memory import (
    MAX_MEMORY_CHARS, MAX_TOPIC_CHARS, Changed, check_size, find_topic, history, lock_memory, read_memory, topics, undo, write,
)
from backend.agents.service import (
    MAX_AGENTS, AgentActivity, agent_activity, agent_count, find_agent_by_name, find_owned_agent, list_agents,
)
from backend.api.auth import current_user
from backend.infrastructure.database.session import SessionLocal
from backend.models.agent import Agent
from backend.models.delegated_task import DelegatedTask
from backend.models.provider_connection import ProviderConnection
from backend.schemas.agent import (
    AgentCreate, AgentMemoryUpdate, AgentMemoryView, AgentUpdate, AgentView, MemoryChangeView, MemoryTopicUpdate, MemoryTopicView,
)
from backend.schemas.auth import CurrentUser

router = APIRouter(prefix="/agents", tags=["agents"])

NAME_TAKEN = "You already have an agent with this name"
PRIMARY_MODEL = "The primary agent uses your default model; change it from the chat model picker"
MODEL_FIELDS = ("provider_connection_id", "model")


def _check_connection(session, user_id: int, connection_id: int | None) -> None:
    if connection_id is None:
        return
    owned = session.scalar(select(ProviderConnection.id).where(
        ProviderConnection.id == connection_id, ProviderConnection.user_id == user_id))
    if owned is None:
        raise HTTPException(status_code=404, detail="Provider connection not found")


def agent_view(agent: Agent, activity: AgentActivity | None = None) -> AgentView:
    activity = activity or AgentActivity()
    connection = agent.provider_connection
    return AgentView(
        id=agent.id, name=agent.name, role=agent.role, instructions=agent.instructions, goals=agent.goals,
        is_primary=agent.is_primary,
        provider_connection_id=connection.id if connection else None,
        provider_connection_name=connection.name if connection else None,
        provider=connection.provider if connection else None,
        model=agent.model if connection else None, task_count=activity.task_count, running_count=activity.running_count,
        queued_count=activity.queued_count, created_at=agent.created_at, updated_at=agent.updated_at,
    )


@router.get("", response_model=list[AgentView])
def get_agents(user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        agents = list_agents(session, user.id)
        activity = agent_activity(session, user.id)
        return [agent_view(agent, activity.get(agent.id)) for agent in agents]


@router.post("", status_code=201, response_model=AgentView)
def create_agent(payload: AgentCreate, user: CurrentUser = Depends(current_user)):
    try:
        with SessionLocal.begin() as session:
            list_agents(session, user.id)  # The primary agent always exists before others.
            if agent_count(session, user.id) >= MAX_AGENTS:
                raise HTTPException(status_code=409, detail=f"Agent limit reached ({MAX_AGENTS})")
            if find_agent_by_name(session, user.id, payload.name) is not None:
                raise HTTPException(status_code=409, detail=NAME_TAKEN)
            _check_connection(session, user.id, payload.provider_connection_id)
            agent = Agent(user_id=user.id, **payload.model_dump())
            session.add(agent)
            session.flush()
            session.refresh(agent)
            return agent_view(agent)
    except IntegrityError:
        # A concurrent request created the same name first.
        raise HTTPException(status_code=409, detail=NAME_TAKEN)


@router.get("/{agent_id}", response_model=AgentView)
def get_agent(agent_id: int, user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        agent = find_owned_agent(session, agent_id, user.id)
        if agent is None:
            raise HTTPException(status_code=404, detail="Agent not found")
        return agent_view(agent, agent_activity(session, user.id).get(agent.id))


@router.patch("/{agent_id}", response_model=AgentView)
def update_agent(agent_id: int, payload: AgentUpdate, user: CurrentUser = Depends(current_user)):
    try:
        with SessionLocal.begin() as session:
            agent = find_owned_agent(session, agent_id, user.id, for_update=True)
            if agent is None:
                raise HTTPException(status_code=404, detail="Agent not found")
            sent = payload.model_dump(exclude_unset=True)
            # Profile fields ignore nulls; the model pair may be null to go back to the default model.
            changes = {key: value for key, value in sent.items() if value is not None or key in MODEL_FIELDS}
            if any(key in changes for key in MODEL_FIELDS):
                if not all(key in changes for key in MODEL_FIELDS):
                    raise HTTPException(status_code=422, detail="Send provider_connection_id and model together")
                if agent.is_primary and changes["provider_connection_id"] is not None:
                    raise HTTPException(status_code=409, detail=PRIMARY_MODEL)
                _check_connection(session, user.id, changes["provider_connection_id"])
            if "name" in changes:
                other = find_agent_by_name(session, user.id, changes["name"])
                if other is not None and other.id != agent.id:
                    raise HTTPException(status_code=409, detail=NAME_TAKEN)
            for field, value in changes.items():
                setattr(agent, field, value)
            session.flush()
            session.refresh(agent)
            return agent_view(agent, agent_activity(session, user.id).get(agent.id))
    except IntegrityError:
        raise HTTPException(status_code=409, detail=NAME_TAKEN)


@router.delete("/{agent_id}", status_code=204)
def delete_agent(agent_id: int, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        agent = find_owned_agent(session, agent_id, user.id, for_update=True)
        if agent is None:
            raise HTTPException(status_code=404, detail="Agent not found")
        if agent.is_primary:
            raise HTTPException(status_code=409, detail="The primary agent cannot be deleted")
        owned = session.scalar(select(func.count()).select_from(DelegatedTask).where(DelegatedTask.agent_id == agent.id))
        if owned:
            raise HTTPException(status_code=409, detail="Delete this agent's tasks before deleting the agent")
        session.delete(agent)
    return Response(status_code=204)


@router.get("/{agent_id}/memory", response_model=AgentMemoryView)
def get_agent_memory(agent_id: int, user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        if find_owned_agent(session, agent_id, user.id) is None:
            raise HTTPException(status_code=404, detail="Agent not found")
        memory = read_memory(session, agent_id)
        return AgentMemoryView(content=memory.content, version=memory.version, updated_at=memory.updated_at,
                               limit=MAX_MEMORY_CHARS)


@router.put("/{agent_id}/memory", response_model=AgentMemoryView)
def put_agent_memory(agent_id: int, payload: AgentMemoryUpdate, user: CurrentUser = Depends(current_user)):
    content = payload.content.strip()
    try:
        check_size(content)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    with SessionLocal.begin() as session:
        if find_owned_agent(session, agent_id, user.id) is None:
            raise HTTPException(status_code=404, detail="Agent not found")
        memory = lock_memory(session, agent_id)
        if memory.version != payload.version:
            raise HTTPException(status_code=409, detail="The agent updated its memory while you were editing. Reload to see the latest notes.")
        write(session, agent_id, None, lambda _: content, author="user")
        session.flush()
        session.refresh(memory)
        return AgentMemoryView(content=memory.content, version=memory.version, updated_at=memory.updated_at,
                               limit=MAX_MEMORY_CHARS)


def _owned_or_404(session, agent_id: int, user_id: int) -> None:
    if find_owned_agent(session, agent_id, user_id) is None:
        raise HTTPException(status_code=404, detail="Agent not found")


def _topic_views(session, agent_id: int) -> list[MemoryTopicView]:
    return [MemoryTopicView(name=item.name, content=item.content, version=item.version, updated_at=item.updated_at,
                            limit=MAX_TOPIC_CHARS) for item in topics(session, agent_id)]


@router.get("/{agent_id}/memory/topics", response_model=list[MemoryTopicView])
def get_memory_topics(agent_id: int, user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        _owned_or_404(session, agent_id, user.id)
        return _topic_views(session, agent_id)


@router.put("/{agent_id}/memory/topics", response_model=list[MemoryTopicView])
def put_memory_topic(agent_id: int, payload: MemoryTopicUpdate, user: CurrentUser = Depends(current_user)):
    try:
        with SessionLocal.begin() as session:
            _owned_or_404(session, agent_id, user.id)
            lock_memory(session, agent_id)
            current = find_topic(session, agent_id, payload.name)
            if (current.version if current else 0) != payload.version:
                raise HTTPException(status_code=409, detail="That topic changed while you were editing. Reload to see it.")
            write(session, agent_id, payload.name, lambda _: payload.content.strip(), author="user")
            session.flush()
            session.expire_all()
            return _topic_views(session, agent_id)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None


@router.get("/{agent_id}/memory/history", response_model=list[MemoryChangeView])
def get_memory_history(agent_id: int, user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        _owned_or_404(session, agent_id, user.id)
        return [MemoryChangeView(id=item.id, topic=item.topic, before=item.before, after=item.after, author=item.author,
                                 created_at=item.created_at) for item in history(session, agent_id)]


@router.post("/{agent_id}/memory/history/{revision_id}/undo", status_code=204)
def undo_memory_change(agent_id: int, revision_id: int, user: CurrentUser = Depends(current_user)):
    try:
        with SessionLocal.begin() as session:
            _owned_or_404(session, agent_id, user.id)
            undo(session, agent_id, revision_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    except Changed as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    return Response(status_code=204)
