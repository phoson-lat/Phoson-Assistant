"""Connected servers' tools, loaded as the agent asks for them.

A server can bring a hundred tools, and every model call would carry all their schemas. When
the tools together pass the budget, the engine's catalog (the one phoson-cli uses) sends only
ours plus `discover`, which reveals the others by searching for them.
"""
from __future__ import annotations

import logging
import os
from collections import Counter
from typing import Any, Mapping

from phoson_agent import AgentTool
from phoson_agent.plugin import Plugin
from phoson_agent.tool_discovery import DISCOVER_TOOL_NAME
from phoson_llm.schemas.inputs import ToolUseBlock

from backend.mcp_servers import tools as mcp

logger = logging.getLogger(__name__)

# phoson-cli's default: below it everything is sent as before.
DEFAULT_BUDGET = 8000


def budget(environ: Mapping[str, str] | None = None) -> int | None:
    """PHOSON_TOOL_BUDGET in tokens; 0 sends every tool."""
    value = (os.environ if environ is None else environ).get("PHOSON_TOOL_BUDGET", "").strip()
    if not value:
        return DEFAULT_BUDGET
    try:
        return max(0, int(value)) or None
    except ValueError:
        logger.warning("PHOSON_TOOL_BUDGET must be a number; using %s", DEFAULT_BUDGET)
        return DEFAULT_BUDGET


class Deferred(Plugin):
    """The engine hides only tools that come from a plugin."""

    def __init__(self, tools: list[AgentTool]):
        self._tools = tools

    @property
    def name(self) -> str:
        return "connected-servers"

    def get_tools(self) -> list[AgentTool]:
        return list(self._tools)


def prompt(tools: list[AgentTool]) -> str:
    """Which servers have hidden tools; the same all through a conversation, so it stays cached."""
    servers = Counter(tool.name.split("_")[1] for tool in tools if tool.name.startswith(mcp.PREFIX))
    listed = ", ".join(f"{mcp.PREFIX}{name} ({count} tools)" for name, count in sorted(servers.items()))
    return (f"The tools of the connected servers are loaded on demand: {listed}. Before you use one, or say you "
            f"cannot do something they may cover, call {DISCOVER_TOOL_NAME} with words from the task.")


def restore(catalog: Any, messages: list) -> None:
    """Reveal again what the conversation had revealed: each run starts with a new engine."""
    for message in messages:
        if isinstance(message.content, str):
            continue
        for block in message.content:
            if not isinstance(block, ToolUseBlock):
                continue
            if block.tool_name == DISCOVER_TOOL_NAME:
                # The same searches in the same order reveal the same tools in the same order.
                args = block.args
                catalog.discover(str(args.get("query") or ""), args.get("category"), args.get("limit") or 10)
            else:
                catalog.reveal([block.tool_name])
