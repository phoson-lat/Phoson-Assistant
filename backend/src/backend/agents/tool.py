"""Agent tool that lets the primary agent create new agents when the user asks for one."""
from __future__ import annotations

import os
from typing import Mapping

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from backend.agents.service import MAX_AGENTS, agent_count, find_agent_by_name, list_agents
from backend.models.agent import Agent
from backend.models.conversation import Conversation
from backend.models.delegated_task import DelegatedTask
from backend.schemas.agent import AgentCreate

AGENT_CREATION_PROMPT = """A create_agent tool is available to add a persistent agent to the user's team.
Use it only when the user explicitly asks for a new agent; to hand work to an existing agent, use create_task.
Give the agent a short role and clear instructions based on what the user asked; never include credentials
or secrets. Never claim an agent was created unless the tool call succeeds."""

TOOL_DESCRIPTION = (
    "Create a persistent agent with a name, role, instructions and goals. "
    "Use only when the user explicitly asks to create an agent."
)

TOOL_PARAMETERS = {
    "type": "object",
    "properties": {
        "name": {"type": "string", "minLength": 1, "maxLength": 100, "description": "Unique, short agent name."},
        "role": {"type": "string", "maxLength": 200, "description": "One line describing what the agent does."},
        "instructions": {"type": "string", "maxLength": 20000, "description": "How the agent should work."},
        "goals": {"type": "string", "maxLength": 5000, "description": "What the agent is trying to achieve."},
    },
    "required": ["name", "role"],
    "additionalProperties": False,
}


def _enabled(values: Mapping[str, str]) -> bool:
    return values.get("AGENT_CREATION_ENABLED", "true").strip().lower() not in {"0", "false", "no", "off"}


def _validation_message(exc: ValidationError) -> str:
    parts = []
    for error in exc.errors()[:3]:
        location = ".".join(str(item) for item in error.get("loc", ())) or "input"
        parts.append(f"{location}: {error.get('msg', 'invalid value')}")
    return "; ".join(parts) or "Invalid agent arguments"


def create_agent_tool(
    *,
    user_id: int | None,
    conversation_id: int | None,
    environ: Mapping[str, str] | None = None,
    session_factory=None,
):
    """Return the create_agent AgentTool, or None when disabled or not bound to a conversation."""
    values = os.environ if environ is None else environ
    if not _enabled(values) or user_id is None or conversation_id is None:
        return None
    if session_factory is None:
        from backend.infrastructure.database.session import SessionLocal
        session_factory = SessionLocal

    def handler(args: dict, context=None):
        if not isinstance(args, dict):
            raise ValueError("Agent arguments must be an object")
        if "provider_connection_id" in args or "model" in args:
            # Credentials are the user's choice: models are set in the Agents page, never by an agent.
            raise ValueError("The user chooses an agent's model in the Agents page")
        try:
            payload = AgentCreate.model_validate(args)
        except ValidationError as exc:
            raise ValueError(_validation_message(exc)) from exc
        if not payload.role:
            # The primary agent relies on roles to choose who to delegate to.
            raise ValueError("role: describe what the agent does in one line")
        try:
            with session_factory.begin() as session:
                conversation = session.scalar(select(Conversation).where(
                    Conversation.id == conversation_id, Conversation.user_id == user_id
                ))
                if conversation is None:
                    raise ValueError("Conversation is not available for agent creation")
                if session.scalar(select(DelegatedTask.id).where(DelegatedTask.conversation_id == conversation_id)) is not None:
                    raise ValueError("Agents working on a task cannot create agents")
                list_agents(session, user_id)  # The primary agent always exists before others.
                if agent_count(session, user_id) >= MAX_AGENTS:
                    raise ValueError(f"Agent limit reached ({MAX_AGENTS}); the user can delete agents in the Agents page")
                if find_agent_by_name(session, user_id, payload.name) is not None:
                    raise ValueError(f"An agent named {payload.name!r} already exists; assign tasks to it with create_task")
                agent = Agent(user_id=user_id, **payload.model_dump())
                session.add(agent)
                session.flush()
                return {"id": agent.id, "name": agent.name, "role": agent.role}
        except ValueError:
            raise
        except IntegrityError as exc:
            raise ValueError(f"An agent named {payload.name!r} already exists") from exc
        except SQLAlchemyError as exc:
            raise RuntimeError("Agent could not be created") from exc

    from phoson_agent import AgentTool
    return AgentTool(
        name="create_agent",
        description=TOOL_DESCRIPTION,
        parameters=TOOL_PARAMETERS,
        handler=handler,
        metadata={},
    )
