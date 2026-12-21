"""Unit tests for the colored Phoson setup CLI banner and formatting."""
from __future__ import annotations

import io
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

from backend import cli


class CliTests(unittest.TestCase):
    def test_banner_uses_phoson_web_braille_art_and_colors(self):
        plain = cli.render_banner(color=False)
        self.assertIn("Phoson Assistant", plain)
        self.assertNotIn("\033[", plain)
        self.assertEqual(len(cli.PHOSON_ASCII), 30)

        colored = cli.render_banner(color=True)
        # Outline (#8a76c9), chords (#a892e6), and core (#d4c6f7) truecolor sequences.
        self.assertIn("38;2;138;118;201m", colored)
        self.assertIn("38;2;168;146;230m", colored)
        self.assertIn("38;2;212;198;247m", colored)

    def test_format_setup_output_handles_singular_and_plural_ttl(self):
        one = cli.format_setup_output("abc-code", 1, color=False)
        self.assertIn("abc-code", one)
        self.assertIn("1 hour", one)
        two = cli.format_setup_output("abc-code", 2, color=False)
        self.assertIn("2 hours", two)

    def test_raw_mode_prints_only_code(self):
        buf = io.StringIO()
        with patch.object(cli, "issue_setup_code", return_value="secret-code"), \
                patch("sys.argv", ["backend", "--raw"]), \
                redirect_stdout(buf):
            cli.main()
        self.assertEqual(buf.getvalue().strip(), "secret-code")

    def test_pretty_mode_prints_banner_and_code(self):
        buf = io.StringIO()
        with patch.object(cli, "issue_setup_code", return_value="secret-code"), \
                patch("sys.argv", ["backend", "--no-color"]), \
                redirect_stdout(buf):
            cli.main()
        out = buf.getvalue()
        self.assertIn("Phoson Assistant", out)
        self.assertIn("secret-code", out)
        self.assertNotIn("\033[", out)


if __name__ == "__main__":
    unittest.main()
