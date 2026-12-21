import base64
import importlib.util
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

    def test_stdin_reaches_the_command(self):
        result = server.execute({"argv": ["/bin/sh", "-c", "wc -c"], "stdin": "x" * 200_000})
        self.assertEqual(result["stdout"].strip(), "200000")

    def test_large_argv_and_bad_stdin_are_refused(self):
        with self.assertRaises(ValueError):
            server.execute({"argv": ["echo", "x" * (server.MAX_ARGV_BYTES + 1)]})
        with self.assertRaises(ValueError):
            server.execute({"argv": ["cat"], "stdin": 5})

    def test_root_is_refused_unless_enabled_and_running_as_root(self):
        with self.assertRaisesRegex(ValueError, "root execution is not enabled"):
            server.execute({"argv": ["id"], "as_root": True})
        with self.assertRaises(ValueError):
            server.execute({"argv": ["id"], "as_root": "yes"})
        original = server.ALLOW_ROOT
        try:
            server.ALLOW_ROOT = True
            # Enabled, but this test does not run as root: still refused.
            self.assertEqual(server.root_available(), server.is_root())
            self.assertEqual(server.status_payload()["allow_root"], server.is_root())
            self.assertEqual(server.status_payload()["internet"], not server.OFFLINE)
        finally:
            server.ALLOW_ROOT = original

    def test_host_mode_preserves_host_path_and_reports_status(self):
        original = server.HOST_MODE
        try:
            server.HOST_MODE = True
            self.assertTrue(server.status_payload()["host_mode"])
            env = server.command_env()
            self.assertTrue(env["PATH"].startswith(f"{server.HOME}/.local/bin:"))
        finally:
            server.HOST_MODE = original


class FileTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name).resolve()
        server.HOME = root / "home"
        server.HOME.mkdir()
        (root / "secret.txt").write_text("outside")

    def tearDown(self):
        self.temp.cleanup()

    def test_write_download_and_list_round_trip(self):
        data = bytes(range(256)) * 10
        written = server.write_file({"path": "attachments/1/blob.bin", "content_base64": base64.b64encode(data).decode()})
        self.assertEqual(written, {"path": "attachments/1/blob.bin", "bytes": len(data)})
        self.assertEqual(server.download_file("attachments/1/blob.bin"), data)
        listing = server.list_files(".")
        self.assertIn({"path": "attachments/1/blob.bin", "is_dir": False, "size_bytes": len(data)}, listing["entries"])
        self.assertIn({"path": "attachments", "is_dir": True, "size_bytes": None}, listing["entries"])
        self.assertFalse(listing["truncated"])

    def test_paths_outside_the_home_are_refused_even_through_symlinks(self):
        (server.HOME / "link").symlink_to(server.HOME.parent / "secret.txt")
        for path in ("../secret.txt", str(server.HOME.parent / "secret.txt"), "link"):
            with self.assertRaisesRegex(ValueError, "inside the sandbox home"):
                server.download_file(path)
        with self.assertRaisesRegex(ValueError, "inside the sandbox home"):
            server.write_file({"path": "../evil.txt", "content_base64": ""})
        self.assertFalse((server.HOME.parent / "evil.txt").exists())

    def test_bad_input_is_refused(self):
        with self.assertRaises(ValueError):
            server.write_file({"path": "x", "content_base64": "not base64!"})
        with self.assertRaisesRegex(ValueError, "not found"):
            server.download_file("missing.txt")
        with self.assertRaises(ValueError):
            server.download_file("")

    def test_listing_stops_at_the_limit(self):
        for index in range(server.MAX_LISTED + 5):
            (server.HOME / f"f{index}").write_text("")
        listing = server.list_files(".")
        self.assertEqual(len(listing["entries"]), server.MAX_LISTED)
        self.assertTrue(listing["truncated"])


if __name__ == "__main__":
    unittest.main()
