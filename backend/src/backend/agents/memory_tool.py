"""Agent tool that lets an agent keep its own Markdown memory notes."""
from __future__ import annotations

import os
from typing import Mapping

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from backend.agents.memory import ACTIONS, MAX_MEMORY_CHARS, edit, lock_memory
from backend.models.agent import Agent

MEMORY_PROMPT = f"""Your memory is a Markdown document that persists across all your conversations and runs; it is
shown to you below. Keep it short and useful: durable facts about the user, their preferences, ongoing work and
lessons learned. Update it with the update_memory tool when you learn something worth keeping, not for
one-off details. Use "append" to add a note, "replace" to change an exact passage, and "rewrite" to reorganize or
condense it. Never store credentials or secrets. The limit is {MAX_MEMORY_CHARS} characters."""

TOOL_DESCRIPTION = "Update your persistent Markdown memory: append a note, replace an exact passage, or rewrite it."

TOOL_PARAMETERS = {
    "type": "object",
    "properties": {
        "action": {"type": "string", "enum": list(ACTIONS)},
        "text": {"type": "string", "maxLength": MAX_MEMORY_CHARS,
                 "description": "The note to append, the replacement text, or the whole new memory."},
        "old_text": {"type": "string", "maxLength": MAX_MEMORY_CHARS,
                     "description": "For replace: the exact passage to change; it must appear once."},
    },
    "required": ["action", "text"],
    "additionalProperties": False,
}


def _enabled(values: Mapping[str, str]) -> bool:
    return values.get("AGENT_MEMORY_ENABLED", "true").strip().lower() not in {"0", "false", "no", "off"}


def memory_enabled(environ: Mapping[str, str] | None = None) -> bool:
    return _enabled(os.environ if environ is None else environ)


def update_memory_tool(*, user_id: int | None, agent_id: int | None,
                       environ: Mapping[str, str] | None = None, session_factory=None):
    """Return the update_memory AgentTool for one agent, or None when disabled or unbound."""
    if not memory_enabled(environ) or user_id is None or agent_id is None:
        return None
    if session_factory is None:
        from backend.infrastructure.database.session import SessionLocal
        session_factory = SessionLocal

    def handler(args: dict, context=None):
        if not isinstance(args, dict):
            raise ValueError("Memory arguments must be an object")
        action, text, old_text = args.get("action"), args.get("text"), args.get("old_text")
        if not isinstance(text, str) or (old_text is not None and not isinstance(old_text, str)):
            raise ValueError("text and old_text must be strings")
        try:
            with session_factory.begin() as session:
                owned = session.scalar(select(Agent.id).where(Agent.id == agent_id, Agent.user_id == user_id))
                if owned is None:
                    raise ValueError("This agent no longer exists")
                # Locked so concurrent runs of the same agent apply their edits one after another.
                memory = lock_memory(session, agent_id)
                memory.content = edit(memory.content, action, text, old_text)
                memory.version += 1
                return {"saved": True, "characters": len(memory.content), "limit": MAX_MEMORY_CHARS}
        except ValueError:
            raise
        except SQLAlchemyError as exc:
            raise RuntimeError("Memory could not be saved") from exc

    from phoson_agent import AgentTool
    return AgentTool(name="update_memory", description=TOOL_DESCRIPTION, parameters=TOOL_PARAMETERS,
                     handler=handler, metadata={})
