import base64
import importlib.util
import os
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("sandbox_server", Path(__file__).with_name("server.py"))
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


class ExecuteTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        server.HOME = Path(self.temp.name).resolve()

    def tearDown(self):
        self.temp.cleanup()

    def test_command_and_persistent_home(self):
        result = server.execute({"argv": ["/bin/sh", "-c", "printf ok; echo saved > marker"]})
        self.assertEqual(result["stdout"], "ok")
        self.assertEqual(result["returncode"], 0)

    def test_reject_escape_and_bad_argv(self):
        for payload in ({"argv": ["true"], "cwd": "../"}, {"argv": []}):
            with self.assertRaises(ValueError):
                server.execute(payload)

    def test_output_is_bounded_while_reading(self):
        result = server.execute({"argv": ["/bin/sh", "-c", "yes x"], "timeout": 0.1})
        self.assertEqual(len(result["stdout"].encode()), server.MAX_OUTPUT)
        self.assertTrue(result["truncated"])

    def test_timeout(self):
        result = server.execute({"argv": ["/bin/sleep", "2"], "timeout": 0.05})
        self.assertTrue(result["timed_out"])

    def test_timeout_kills_descendants_holding_output_pipes(self):
        result = server.execute({"argv": ["/bin/sh", "-c", "(sleep 5) & echo started"], "timeout": 0.1})
        self.assertTrue(result["timed_out"])
        self.assertLess(len(result["stdout"]), server.MAX_OUTPUT)

    def test_as_root_rejected_when_not_enabled(self):
        original = server.ALLOW_ROOT
        server.ALLOW_ROOT = False
        try:
            with self.assertRaisesRegex(ValueError, "not enabled"):
                server.execute({"argv": ["id"], "as_root": True})
        finally:
            server.ALLOW_ROOT = original

    def test_as_root_must_be_boolean(self):
        with self.assertRaisesRegex(ValueError, "boolean"):
            server.execute({"argv": ["id"], "as_root": "yes"})

    def test_status_payload_reports_allow_root(self):
        original = server.ALLOW_ROOT
        server.ALLOW_ROOT = True
        try:
            self.assertEqual(server.status_payload()["allow_root"], True)
        finally:
            server.ALLOW_ROOT = original

    def test_write_binary_download_and_list_roundtrip(self):
        written = server.write_binary({"path": "a/b.bin", "content_base64": base64.b64encode(b"\x00\x01data").decode()})
        self.assertEqual(written, {"path": "a/b.bin", "bytes": 6})
        name, mime, data = server.download_file("a/b.bin")
        self.assertEqual((name, data), ("b.bin", b"\x00\x01data"))
        entries = server.list_all(".")["entries"]
        self.assertIn({"path": "a", "is_dir": True, "size_bytes": None}, entries)
        self.assertIn({"path": "a/b.bin", "is_dir": False, "size_bytes": 6}, entries)
        with self.assertRaises(ValueError):
            server.download_file("../escape")
        with self.assertRaises(ValueError):
            server.write_binary({"path": "../escape", "content_base64": "AA=="})

    @unittest.skipIf(os.geteuid() == 0, "server already runs as root")
    def test_as_root_requires_root_server(self):
        original = server.ALLOW_ROOT
        server.ALLOW_ROOT = True
        try:
            with self.assertRaisesRegex(ValueError, "requires the sandbox server to run as root"):
                server.execute({"argv": ["id"], "as_root": True})
        finally:
            server.ALLOW_ROOT = original


if __name__ == "__main__":
    unittest.main()
