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


if __name__ == "__main__":
    unittest.main()
