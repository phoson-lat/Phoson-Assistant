"""The current time, asked for when needed.

It is not in the system prompt: a clock there changes the prompt every minute and loses
the provider's cache of it.
"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from phoson_agent import AgentTool

CURRENT_TIME = "current_time"
CLOCK_PROMPT = ("You do not know the time of day. Call current_time before anything that depends on it, "
                "such as \"in two hours\" or \"this afternoon\"; never guess it.")


def local_time(now: datetime, timezone_name: str, fmt: str = "%Y-%m-%d %H:%M (%A)") -> str:
    """A moment in the user's timezone."""
    try:
        tz = ZoneInfo(timezone_name)
    except (ZoneInfoNotFoundError, ValueError):
        tz = ZoneInfo("UTC")
    return now.astimezone(tz).strftime(fmt)


def current_time_tool(context: Mapping[str, str] | None) -> AgentTool:
    name = (context or {}).get("timezone") or "UTC"

    def handler(args, run_context=None) -> str:
        return f"{local_time(datetime.now(timezone.utc), name, '%Y-%m-%dT%H:%M%z (%A)')}, timezone {name}"

    return AgentTool(name=CURRENT_TIME, description="The current date and time in the user's timezone.",
                     parameters={"type": "object", "properties": {}}, handler=handler, metadata={})
