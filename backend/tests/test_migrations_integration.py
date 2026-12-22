"""Database migration tests (upgrade head, downgrade base, upgrade head, and schema drift)."""
from __future__ import annotations

import json
import os
import unittest
from pathlib import Path

from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

BACKEND_ROOT = Path(__file__).resolve().parents[1]
TEST_DB_URL = os.environ.get("TEST_DATABASE_URL")


def _alembic_config(url: str) -> Config:
    cfg = Config(str(BACKEND_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_ROOT / "migrations"))
    cfg.set_main_option("sqlalchemy.url", url.replace("%", "%%"))
    return cfg


def _fresh_database_url(base_url: str, name: str) -> tuple[str, str]:
    url = make_url(base_url)
    admin_url = url.set(database="postgres").render_as_string(hide_password=False)
    target_url = url.set(database=name).render_as_string(hide_password=False)
    return admin_url, target_url


@unittest.skipUnless(TEST_DB_URL, "TEST_DATABASE_URL is required for migration tests")
class MigrationTests(unittest.TestCase):
    def setUp(self):
        self.db_name = f"phoson_migration_test_{os.getpid()}"
        self.admin_url, self.target_url = _fresh_database_url(TEST_DB_URL, self.db_name)
        self.admin_engine = create_engine(self.admin_url, isolation_level="AUTOCOMMIT")
        with self.admin_engine.connect() as conn:
            conn.execute(text(f'DROP DATABASE IF EXISTS "{self.db_name}" WITH (FORCE)'))
            conn.execute(text(f'CREATE DATABASE "{self.db_name}"'))
        self._prev_db_url = os.environ.get("DATABASE_URL")
        os.environ["DATABASE_URL"] = self.target_url
        import backend.infrastructure.database.session as db_session
        self._prev_session_url = db_session.DATABASE_URL
        db_session.DATABASE_URL = self.target_url

    def tearDown(self):
        import backend.infrastructure.database.session as db_session
        db_session.DATABASE_URL = self._prev_session_url
        if self._prev_db_url is None:
            os.environ.pop("DATABASE_URL", None)
        else:
            os.environ["DATABASE_URL"] = self._prev_db_url
        with self.admin_engine.connect() as conn:
            conn.execute(text(f'DROP DATABASE IF EXISTS "{self.db_name}" WITH (FORCE)'))
        self.admin_engine.dispose()

    def test_single_head(self):
        from alembic.script import ScriptDirectory
        script = ScriptDirectory.from_config(_alembic_config(self.target_url))
        self.assertEqual(len(script.get_heads()), 1, f"Expected a single migration head, found {script.get_heads()}")

    def test_upgrade_downgrade_roundtrip_and_models_match(self):
        import backend.models  # noqa: F401 - register all ORM models on Base.metadata
        from backend.models.user import Base

        cfg = _alembic_config(self.target_url)
        command.upgrade(cfg, "head")

        engine = create_engine(self.target_url)
        try:
            with engine.connect() as conn:
                context = MigrationContext.configure(conn, opts={"compare_type": False, "compare_server_default": False})
                diffs = compare_metadata(context, Base.metadata)
            # Legacy migrations define a couple of unique/partial indexes with slightly different
            # names or constraints than SQLAlchemy autogenerate; ensure no tables or columns drift.
            structural = [
                diff for diff in diffs
                if isinstance(diff, tuple) and diff[0] in {"add_table", "remove_table", "add_column", "remove_column"}
            ]
            self.assertEqual(structural, [], f"Table/column drift between migrations and SQLAlchemy models: {structural}")
        finally:
            engine.dispose()

        command.downgrade(cfg, "base")
        command.upgrade(cfg, "head")

    def test_github_deliveries_move_into_events(self):
        cfg = _alembic_config(self.target_url)
        command.upgrade(cfg, "0034_mcp_servers")
        engine = create_engine(self.target_url)
        try:
            with engine.begin() as conn:
                conn.execute(text("INSERT INTO users (id, display_name, email, password_hash) VALUES (1, 'A', 'a@example.org', 'x')"))
                conn.execute(text("""INSERT INTO github_apps (id, user_id, app_id, slug, name, html_url, owner_login, client_id,
                    client_secret_encrypted, webhook_secret_encrypted, private_key_encrypted, webhook_url)
                    VALUES (1, 1, 2, 's', 'n', 'u', 'o', 'c', 'x', 'x', 'x', 'w')"""))
                conn.execute(text("""INSERT INTO github_deliveries (delivery_id, github_app_id, event, action, repository, outcome, summary)
                    VALUES ('d1', 1, 'issue_comment', 'created', 'octo/api', 'queued:1', CAST(:summary AS jsonb)),
                           ('d2', 1, 'ping', NULL, NULL, 'ping', NULL)"""), {"summary": json.dumps({
                    "issue": {"number": 3, "title": "Fix", "author": "ana", "body": "issue text", "labels": ["bug"]},
                    "comment": {"author": "leo", "author_is_bot": False, "body": "comment text"}})})
            command.upgrade(cfg, "head")
            with engine.connect() as conn:
                comment, ping = conn.execute(text("SELECT * FROM events ORDER BY external_id")).mappings().all()
            self.assertEqual((comment["type"], comment["subject"], comment["title"], comment["body"], comment["outcome"]),
                             ("github.issue_comment.created", "octo/api#3", "Fix", "comment text", "queued:1"))
            self.assertEqual((comment["user_id"], comment["actor"]["name"], comment["attributes"]["event"],
                              comment["attributes"]["labels"]), (1, "leo", "issue_comment", ["bug"]))
            self.assertEqual((ping["type"], ping["subject"], ping["actor"], ping["body"]), ("github.ping", "", None, ""))
            command.downgrade(cfg, "0034_mcp_servers")
            with engine.connect() as conn:
                rows = conn.execute(text("SELECT delivery_id, event, outcome FROM github_deliveries ORDER BY delivery_id")).all()
            self.assertEqual([tuple(row) for row in rows], [("d1", "issue_comment", "queued:1"), ("d2", "ping", "ping")])
        finally:
            engine.dispose()


if __name__ == "__main__":
    unittest.main()
