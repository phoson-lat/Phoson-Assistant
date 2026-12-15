"""The tools agents can use, as the user sees them, and their default policy."""
from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.models.approval import POLICIES, ToolPolicy


@dataclass(frozen=True)
class ToolInfo:
    name: str
    label: str
    description: str
    group: str
    default: str = "allow"
    # Locked tools always ask: their effects are too consequential to run unattended.
    locked: bool = False


CATALOG: dict[str, ToolInfo] = {tool.name: tool for tool in (
    ToolInfo("sandbox_exec", "Run commands", "Run commands and change files in the isolated sandbox.", "Sandbox"),
    ToolInfo("create_task", "Create tasks", "Create tasks that agents run now, on a schedule, or from a webhook.", "Agents"),
    ToolInfo("create_agent", "Create agents", "Add a new agent to your team.", "Agents"),
    ToolInfo("update_memory", "Update memory", "Change an agent's persistent notes.", "Memory"),
)}


def effective_policy(tool_name: str, saved: str | None) -> str:
    tool = CATALOG.get(tool_name)
    if tool is not None and tool.locked:
        return "ask"
    if saved in POLICIES:
        return saved
    return tool.default if tool is not None else "allow"


def user_policies(session: Session, user_id: int) -> dict[str, str]:
    """The policy of every catalog tool for this user."""
    saved = dict(session.execute(select(ToolPolicy.tool_name, ToolPolicy.policy).where(ToolPolicy.user_id == user_id)).all())
    return {name: effective_policy(name, saved.get(name)) for name in CATALOG}
