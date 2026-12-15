"""Unit tests for agent memory edits."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from backend.agents.memory import MAX_MEMORY_CHARS, edit


class MemoryEditTests(unittest.TestCase):
    def test_append_adds_a_paragraph(self):
        self.assertEqual(edit("", "append", "  User prefers Spanish.  "), "User prefers Spanish.")
        self.assertEqual(edit("# Notes\n", "append", "Second"), "# Notes\n\nSecond")
        with self.assertRaises(ValueError):
            edit("x", "append", "   ")

    def test_replace_needs_one_exact_match(self):
        self.assertEqual(edit("a b c", "replace", "B", "b"), "a B c")
        with self.assertRaisesRegex(ValueError, "not found"):
            edit("a b c", "replace", "z", "q")
        with self.assertRaisesRegex(ValueError, "more than once"):
            edit("a a", "replace", "b", "a")
        with self.assertRaisesRegex(ValueError, "required"):
            edit("a", "replace", "b")

    def test_rewrite_and_limits(self):
        self.assertEqual(edit("old", "rewrite", " new "), "new")
        self.assertEqual(edit("old", "rewrite", ""), "")
        with self.assertRaisesRegex(ValueError, "limit"):
            edit("", "rewrite", "x" * (MAX_MEMORY_CHARS + 1))
        with self.assertRaisesRegex(ValueError, "action"):
            edit("", "delete", "x")


if __name__ == "__main__":
    unittest.main()
