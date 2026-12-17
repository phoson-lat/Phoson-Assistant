"""The sandbox tools against the real sandbox server, run in-process on a temporary home."""
import base64
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from urllib.parse import parse_qs

import httpx
from phoson_agent.models import ImageToolResult
from phoson_llm.chats._openai_compatible import _convert_tools
from phoson_llm.schemas import ToolDefinition

from backend.integrations.engine.approval import PolicyMiddleware
from backend.integrations.engine.sandbox_tools import (
    SANDBOX_TOOL_NAMES, SandboxClient, SandboxSettings, build_sandbox_tools, sandbox_settings, shared_path,
)

_spec = importlib.util.spec_from_file_location("sandbox_server", Path(__file__).resolve().parents[2] / "sandbox" / "server.py")
server = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(server)

SETTINGS = SandboxSettings("http://sandbox:8765", "secret")
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")


def _in_process(request: httpx.Request) -> httpx.Response:
    """Answer like the sandbox's HTTP handler, calling its functions directly."""
    assert request.headers["Authorization"] == "Bearer secret"
    path, query = request.url.path, parse_qs(request.url.query.decode())
    try:
        if path == "/v1/execute":
            return httpx.Response(200, json=server.execute(json.loads(request.content)))
        if path == "/v1/files/write":
            return httpx.Response(200, json=server.write_file(json.loads(request.content)))
        if path == "/v1/files/download":
            return httpx.Response(200, content=server.download_file(query.get("path", ["."])[0]))
        if path == "/v1/files/list":
            return httpx.Response(200, json=server.list_files(query.get("path", ["."])[0]))
        if path == "/v1/status":
            return httpx.Response(200, json=server.status_payload())
    except ValueError as exc:
        return httpx.Response(400, json={"error": str(exc)})
    return httpx.Response(404, json={"error": "not found"})


class SandboxToolTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        server.HOME = Path(self.temp.name).resolve()
        self.client = httpx.Client(transport=httpx.MockTransport(_in_process))
        self.tools = {tool.name: tool for tool in build_sandbox_tools(SETTINGS, self.client, root=False)}

    def tearDown(self):
        self.client.close()
        self.temp.cleanup()

    def call(self, name, **args):
        return self.tools[name].handler(args, None)

    def test_every_tool_has_a_valid_definition(self):
        self.assertEqual(tuple(self.tools), SANDBOX_TOOL_NAMES)
        definitions = [ToolDefinition(name=t.name, description=t.description, parameters=t.parameters) for t in self.tools.values()]
        self.assertEqual([item["function"]["name"] for item in _convert_tools(definitions)], list(SANDBOX_TOOL_NAMES))
        self.assertNotIn("as_root", self.tools["bash"].parameters["properties"])

    def test_bash_reports_output_and_exit_code(self):
        self.assertEqual(self.call("bash", command="echo hi; echo err >&2"), "hi\nerr\n")
        self.assertEqual(self.call("bash", command="true"), "(no output)")
        self.assertEqual(self.call("bash", command="exit 3"), "[exit code 3]")
        self.assertEqual(self.call("bash", command="echo bad; exit 1"), "bad\n[exit code 1]")
        self.assertIn("[timed out after 0.1s]", self.call("bash", command="sleep 2", timeout=0.1))
        with self.assertRaises(ValueError):
            self.call("bash", command="  ")
        with self.assertRaisesRegex(ValueError, "Root is not available"):
            self.call("bash", command="id", as_root=True)

    def test_files_round_trip_through_write_patch_read_and_list(self):
        big = "line\n" * 40_000  # 200 KB: more than one command-line argument may carry.
        self.assertEqual(self.call("write_file", path="notes/big.txt", content=big), "Created notes/big.txt (200000 bytes)")
        self.call("write_file", path="notes/a.txt", content="alpha\nbeta\n")
        self.assertEqual(self.call("patch_file", path="notes/a.txt", old_content="beta", new_content="gamma"), "Patched notes/a.txt at line 2: 1 replacement(s)")
        self.assertEqual(self.call("read_file", path="notes/a.txt"), "     1\talpha\n     2\tgamma")
        self.assertEqual(self.call("read_file", path="notes/a.txt", start_line=2), "     2\tgamma")
        self.assertIn("[...truncated at line", self.call("read_file", path="notes/big.txt"))
        self.assertEqual(self.call("list_dir"), "notes/\n  a.txt\n  big.txt")
        if self._has_rg():
            self.assertEqual(sorted(self.call("glob", pattern="*.txt").splitlines()), ["notes/a.txt", "notes/big.txt"])
            self.assertEqual(self.call("grep", pattern="gamma"), "notes/a.txt:2:gamma")
            self.assertEqual(self.call("grep", pattern="nothing-here"), "No matches found.")

    def test_patch_refuses_missing_or_ambiguous_anchors(self):
        self.call("write_file", path="a.txt", content="x\nx\n")
        with self.assertRaisesRegex(RuntimeError, "0 matches"):
            self.call("patch_file", path="a.txt", old_content="y", new_content="z")
        with self.assertRaisesRegex(RuntimeError, r"occurs 2 times at lines \[1, 2\]"):
            self.call("patch_file", path="a.txt", old_content="x", new_content="z")
        self.assertEqual(self.call("patch_file", path="a.txt", old_content="x", new_content="z", replace_all=True), "Patched a.txt at line 1: 2 replacement(s)")

    def test_file_tools_stay_inside_the_home(self):
        for name, args in (("read_file", {"path": "../outside"}), ("write_file", {"path": "/etc/x", "content": ""}),
                           ("list_dir", {"path": ".."})):
            with self.subTest(name=name), self.assertRaisesRegex(RuntimeError, "inside the sandbox home"):
                self.call(name, **args)

    def test_view_image_shows_the_model_the_picture(self):
        SandboxClient(SETTINGS, self.client).write("shot.png", PNG)
        result = self.call("view_image", path="shot.png")
        self.assertIsInstance(result, ImageToolResult)
        self.assertEqual(result.image.media_type, "image/png")
        self.assertTrue(result.image.source.startswith("data:image/png;base64,"))
        with self.assertRaises(ValueError):
            self.call("view_image", path="notes.txt")

    def test_send_file_checks_the_file_and_shared_paths_are_relative_to_the_home(self):
        SandboxClient(SETTINGS, self.client).write("out/report.csv", b"a,b")
        self.assertEqual(self.call("send_file", path="out/report.csv"), "Sent out/report.csv (3 bytes) to the user. It appears in the chat as a download.")
        with self.assertRaisesRegex(RuntimeError, "not found"):
            self.call("send_file", path="missing.csv")
        for args, path in (({"path": "/home/phos/a.png"}, "a.png"), ({"path": "~/b/c.png"}, "b/c.png"), ('{"path": "./d.png"}', "d.png"),
                           ({"path": " "}, None), ({}, None), ("not json", None)):
            self.assertEqual(shared_path(args), path)

    def test_client_transfers_files_and_reports_sandbox_errors(self):
        sandbox = SandboxClient(SETTINGS, self.client)
        self.assertEqual(sandbox.write("attachments/1/a.bin", b"\x00\x01"), {"path": "attachments/1/a.bin", "bytes": 2})
        self.assertEqual(sandbox.download("attachments/1/a.bin"), b"\x00\x01")
        self.assertEqual([entry["path"] for entry in sandbox.list()["entries"]], ["attachments", "attachments/1", "attachments/1/a.bin"])
        with self.assertRaisesRegex(RuntimeError, "not found"):
            sandbox.download("missing")
        self.assertFalse(sandbox.root_available())

    @staticmethod
    def _has_rg():
        import shutil
        return shutil.which("rg") is not None


class RootTests(unittest.TestCase):
    def test_root_adds_as_root_to_bash_and_every_root_call_asks(self):
        client = httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, json={"allow_root": True, "internet": True})))
        self.assertTrue(SandboxClient(SETTINGS, client).root_available())
        self.assertEqual(SandboxClient(SETTINGS, client).status(), {"allow_root": True, "internet": True})
        listing = httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, json=["not", "a", "dict"])))
        self.assertEqual(SandboxClient(SETTINGS, listing).status(), {})
        bash = build_sandbox_tools(SETTINGS, client, root=True)[0]
        self.assertIn("as_root", bash.parameters["properties"])
        policies = PolicyMiddleware({"bash": "allow", "read_file": "deny"})
        self.assertEqual(policies.decide("bash", {"command": "id"}), "allow")
        self.assertEqual(policies.decide("bash", {"command": "id", "as_root": True}), "ask")
        self.assertEqual(policies.decide("bash", {"command": "id", "as_root": "true"}), "allow")
        self.assertEqual(PolicyMiddleware({"bash": "deny"}).decide("bash", {"as_root": True}), "deny")

    def test_an_unreachable_sandbox_offers_no_root(self):
        def refuse(request):
            raise httpx.ConnectError("down")
        self.assertFalse(SandboxClient(SETTINGS, httpx.Client(transport=httpx.MockTransport(refuse))).root_available())


class SettingsTests(unittest.TestCase):
    def test_settings_are_off_unless_enabled_and_fail_closed_when_incomplete(self):
        self.assertIsNone(sandbox_settings({}))
        self.assertIsNone(sandbox_settings({"SANDBOX_ENABLED": "false", "SANDBOX_URL": "http://x", "SANDBOX_SECRET": "s"}))
        self.assertEqual(sandbox_settings({"SANDBOX_ENABLED": "true", "SANDBOX_URL": "http://x/", "SANDBOX_SECRET": "s"}), SandboxSettings("http://x", "s"))
        for broken in ({"SANDBOX_ENABLED": "1"}, {"SANDBOX_ENABLED": "1", "SANDBOX_URL": "ftp://x", "SANDBOX_SECRET": "s"}):
            with self.assertRaises(ValueError):
                sandbox_settings(broken)


if __name__ == "__main__":
    unittest.main()
