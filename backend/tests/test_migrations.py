"""Unit tests for Alembic migration graph invariants (no database required)."""
from __future__ import annotations

import unittest
from pathlib import Path

from alembic.config import Config
from alembic.script import ScriptDirectory

BACKEND_ROOT = Path(__file__).resolve().parents[1]


class MigrationGraphTests(unittest.TestCase):
    def _scripts(self) -> ScriptDirectory:
        cfg = Config(str(BACKEND_ROOT / "alembic.ini"))
        cfg.set_main_option("script_location", str(BACKEND_ROOT / "migrations"))
        return ScriptDirectory.from_config(cfg)

    def test_single_head_and_linear_history(self):
        scripts = self._scripts()
        heads = scripts.get_heads()
        self.assertEqual(len(heads), 1, f"Expected a single Alembic head, got {heads}")
        revisions = list(scripts.walk_revisions())
        self.assertGreaterEqual(len(revisions), 1)
        bases = [rev.revision for rev in revisions if rev.down_revision is None]
        self.assertEqual(len(bases), 1, f"Expected a single base revision, got {bases}")
        for rev in revisions:
            self.assertIsNotNone(rev.module.upgrade, f"{rev.revision} is missing upgrade()")
            self.assertIsNotNone(rev.module.downgrade, f"{rev.revision} is missing downgrade()")


if __name__ == "__main__":
    unittest.main()
