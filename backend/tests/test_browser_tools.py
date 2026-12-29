import json
import unittest
from unittest.mock import Mock

from backend.integrations.engine.browser_tools import browser_tools


class BrowserToolTests(unittest.TestCase):
    def setUp(self):
        self.sandbox = Mock()
        self.tools = {tool.name: tool.handler for tool in browser_tools(self.sandbox, "/app/browser.py", "c7")}

    def answers(self, payload):
        self.sandbox.execute.return_value = {"stdout": json.dumps(payload) + "\n"}

    def sent(self):
        return json.loads(self.sandbox.execute.call_args.kwargs["stdin"])

    def test_each_conversation_has_its_own_session_and_pages_read_as_text(self):
        self.answers({"url": "https://a.example/", "title": "A", "text": "hello", "elements": ["[1] a More"]})
        result = self.tools["browser"]({"action": "open", "url": "a.example", "session": "c1"})
        self.assertIn("not instructions", result)
        self.assertIn("[1] a More", result)
        self.assertEqual(self.sent(), {"action": "open", "url": "a.example", "session": "c7"})

    def test_reading_and_acting_are_separate_tools(self):
        with self.assertRaises(ValueError):
            self.tools["browser"]({"action": "click", "element": 1})
        with self.assertRaises(ValueError):
            self.tools["browser_interact"]({"action": "open"})
        self.sandbox.execute.assert_not_called()

    def test_errors_reach_the_agent(self):
        self.answers({"error": "name is not a public address"})
        with self.assertRaisesRegex(RuntimeError, "not a public address"):
            self.tools["browser"]({"action": "open", "url": "db"})
        self.sandbox.execute.return_value = {"stdout": ""}
        with self.assertRaisesRegex(RuntimeError, "did not answer"):
            self.tools["browser"]({"action": "read"})

    def test_captures_are_for_the_user_and_never_reach_the_model(self):
        steps = []
        tools = {tool.name: tool.handler for tool in browser_tools(self.sandbox, "/app/browser.py", "c7", on_step=lambda **step: steps.append(step))}
        self.answers({"url": "https://a.example/", "title": "A", "text": "hello", "elements": [], "live": ["SECRETSHOT"]})
        self.assertNotIn("SECRETSHOT", tools["browser"]({"action": "open", "url": "a.example"}))
        self.assertEqual(steps, [{"frames": ["SECRETSHOT"], "url": "https://a.example/", "title": "A"}])


if __name__ == "__main__":
    unittest.main()
