"""Apply the user's tool policies inside the engine, pausing a run that needs approval."""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from phoson_agent.middleware import AgentMiddleware
from phoson_agent.permissions import ToolBlockedError

# What the engine records for a tool call that was interrupted before it answered.
# A paused run's turn holds it for the calls still to run when it resumes.
try:
    from phoson_agent._tool_runner import CANCELLED_TOOL_RESULT
except ImportError:  # pragma: no cover - the engine renamed its internals
    CANCELLED_TOOL_RESULT = "Tool execution cancelled by user."

# What the user sees for a refused call; the model gets the longer instructions.
REJECTED_LABEL = "Rejected by you"
DENIED_LABEL = "Blocked by your tool policy"

REJECTED_RESULT = ("The user rejected this action, so it did not run. Do not try it again unless the user asks; "
                   "continue without it, or tell the user what you needed it for.")


def denied_result(tool_name: str) -> str:
    return (f"The user's policy does not allow {tool_name}, so it did not run. Do not try it again; "
            "tell the user what you wanted to do and that they can allow it in the Tools page.")


class ApprovalNeeded(BaseException):
    """Raised before a tool call the user must approve.

    A BaseException, like a cancellation, so the engine does not turn it into a tool
    error: it answers the unrun calls with a cancelled result, keeping the turn well
    formed, and lets it end the stream. The run then pauses until the user decides.
    """

    def __init__(self, tool_name: str, call_id: str, args: dict[str, Any]):
        super().__init__(tool_name)
        # Not `args`: BaseException reserves it (and turns it into a tuple).
        self.tool_name, self.call_id, self.tool_args = tool_name, call_id, args


class PolicyMiddleware(AgentMiddleware):
    def __init__(self, policies: Mapping[str, str]):
        self._policies = dict(policies)

    def policy(self, tool_name: str) -> str:
        return self._policies.get(tool_name, "allow")

    async def on_before_tool(self, call):
        level = self.policy(call.tool_name)
        if level == "deny":
            raise ToolBlockedError(denied_result(call.tool_name))
        if level == "ask":
            raise ApprovalNeeded(call.tool_name, call.tool_call_id, call.args if isinstance(call.args, dict) else {})
        return call
