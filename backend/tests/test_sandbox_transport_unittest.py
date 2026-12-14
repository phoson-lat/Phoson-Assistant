"""Regression coverage for the sandbox tool's engine-facing contract."""
import json
import unittest

import httpx
from phoson_llm.schemas import ToolDefinition
from phoson_llm.chats._openai_compatible import _convert_tools

from backend.integrations.engine.sandbox_tool import create_sandbox_tool


class SandboxToolTransportTests(unittest.TestCase):
    def setUp(self):
        self.requests = []
        def handle(request):
            self.requests.append(request)
            return httpx.Response(200, json={"returncode": 0, "stdout": "/home/sandbox\n", "stderr": "", "timed_out": False})
        self.client = httpx.Client(transport=httpx.MockTransport(handle))
        self.tool = create_sandbox_tool({"SANDBOX_ENABLED": "true", "SANDBOX_URL": "http://sandbox:8765", "SANDBOX_SECRET": "test"}, client=self.client)

    def tearDown(self):
        self.client.close()

    def test_openai_tool_definition_and_handler(self):
        definition = ToolDefinition(name=self.tool.name, description=self.tool.description, parameters=self.tool.parameters)
        wrapped = _convert_tools([definition])[0]
        self.assertEqual(wrapped["type"], "function")
        self.assertEqual(wrapped["function"]["name"], "sandbox_exec")
        result = self.tool.handler({"command": ["pwd"]}, None)
        self.assertEqual(result["returncode"], 0)
        self.assertEqual(json.loads(self.requests[0].content), {"argv": ["pwd"]})

    def test_invalid_timeout_rejected(self):
        for value in (True, 0, 121, "10"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.tool.handler({"command": ["pwd"], "timeout": value}, None)
