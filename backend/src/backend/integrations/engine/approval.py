"""Apply the user's tool policies inside the engine, pausing a run that needs approval."""
from __future__ import annotations

import json

from collections.abc import Mapping
from typing import Any

from phoson_agent.middleware import AgentMiddleware
from phoson_agent.permissions import ToolBlockedError

from backend.approvals.catalog import default_policy
from backend.integrations.engine.questions import ASK_USER, normalize_questions

# What the engine records for a tool call that was interrupted before it answered.
# A paused run's turn holds it for the calls still to run when it resumes.
try:
    from phoson_agent._tool_runner import CANCELLED_TOOL_RESULT
except ImportError:  # pragma: no cover - the engine renamed its internals
    CANCELLED_TOOL_RESULT = "Tool execution cancelled by user."

# A call with longer arguments is shown to the user cut short.
MAX_APPROVAL_ARGS_CHARS = 20_000
# Changes to the setup stay: the user must be able to read all of one before approving it.
WHOLE_REVIEW_TOOLS = frozenset({"update_task", "update_agent", "update_background_checks", "set_connection_enabled"})
TOO_LONG_TO_REVIEW = ("That change is too long to show the user whole, so it was not asked for. Shorten it, "
                      "or tell the user to edit it in the app.")

# What the user sees for a refused call; the model gets the longer instructions.
REJECTED_LABEL = "Rejected by you"
DENIED_LABEL = "Blocked by your tool policy"

REJECTED_RESULT = ("The user rejected this action, so it did not run. Do not try it again unless the user asks; "
                   "continue without it, or tell the user what you needed it for.")


def denied_result(tool_name: str) -> str:
    return (f"The user's policy does not allow {tool_name}, so it did not run. Do not try it again; "
            "tell the user what you wanted to do and that they can allow it in the Tools page.")


def needs_root(args: Mapping[str, Any]) -> bool:
    """A call asking to run as root in the sandbox: the user approves each one."""
    return args.get("as_root") is True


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
        return self._policies.get(tool_name, default_policy(tool_name))

    def decide(self, tool_name: str, args: Mapping[str, Any]) -> str:
        """What happens to this call: the tool's policy, except that a root command always asks."""
        level = self.policy(tool_name)
        # Questions are always answered by the user; root commands always need approval.
        if level != "deny" and (tool_name == ASK_USER or needs_root(args)):
            return "ask"
        return level

    async def on_before_tool(self, call):
        args = call.args if isinstance(call.args, dict) else {}
        level = self.decide(call.tool_name, args)
        if level == "deny":
            raise ToolBlockedError(denied_result(call.tool_name))
        if level == "ask":
            if call.tool_name in WHOLE_REVIEW_TOOLS and len(json.dumps(args, default=str)) > MAX_APPROVAL_ARGS_CHARS:
                raise ToolBlockedError(TOO_LONG_TO_REVIEW)
            if call.tool_name == ASK_USER:
                try:
                    # The user sees the questions in a fixed, bounded shape; a malformed call
                    # goes back to the model to fix instead of pausing the run.
                    args = normalize_questions(args)
                except ValueError as exc:
                    raise ToolBlockedError(f"ask_user was not sent: {exc}") from None
            raise ApprovalNeeded(call.tool_name, call.tool_call_id, args)
        return call
