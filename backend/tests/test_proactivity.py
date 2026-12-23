import sys
import unittest
from pathlib import Path

from phoson_agent import AgentTool

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from backend.integrations.engine import _read_only
from backend.proactivity import is_quiet


def tool(name: str, **metadata) -> AgentTool:
    return AgentTool(name=name, description=name, parameters={"type": "object", "properties": {}},
                     handler=lambda args, context=None: "", metadata=metadata)


class BackgroundCheckTests(unittest.TestCase):
    def test_only_tools_that_read_and_need_no_approval_are_offered(self):
        tools = [tool("current_time"), tool("github_pull_requests"), tool("github_comment"), tool("bash"),
                 tool("web_fetch"), tool("mcp_mail_search", read_only=True), tool("mcp_mail_list", read_only=True),
                 tool("mcp_mail_send", read_only=False)]
        offered = [item.name for item in _read_only(tools, {"mcp_mail_search": "allow", "mcp_mail_send": "allow"})]
        # mcp_mail_list still asks first (the default for connected servers), so it is left out.
        self.assertEqual(offered, ["current_time", "github_pull_requests", "mcp_mail_search"])

    def test_the_quiet_reply(self):
        for reply in ("NOTHING", " nothing. ", "**NOTHING**", ""):
            self.assertTrue(is_quiet(reply))
        self.assertFalse(is_quiet("Nothing is deployed since Monday."))


if __name__ == "__main__":
    unittest.main()
