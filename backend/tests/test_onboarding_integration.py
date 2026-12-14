"""PostgreSQL-backed onboarding integration tests.

Set TEST_DATABASE_URL to a disposable or development PostgreSQL database. Each
run creates a random schema and directs all SQLAlchemy connections there, so
existing tables and application data are never touched.
"""

import hashlib
import os
import re
import secrets
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from backend.models.user import Base, SetupCode, User

TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")


@unittest.skipUnless(TEST_DATABASE_URL, "TEST_DATABASE_URL is not configured")
class PostgreSQLOnboardingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        url = make_url(TEST_DATABASE_URL)
        if url.drivername == "postgresql":
            url = url.set(drivername="postgresql+psycopg")
        cls.admin_engine = create_engine(url, pool_pre_ping=True)
        cls.schema = "onboarding_test_" + secrets.token_hex(8)
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'CREATE SCHEMA "{cls.schema}"')
        cls.engine = create_engine(
            url,
            pool_pre_ping=True,
            connect_args={"options": f"-csearch_path={cls.schema}"},
        )
        Base.metadata.create_all(cls.engine)
        cls.sessions = sessionmaker(bind=cls.engine, expire_on_commit=False)

        from backend.api import onboarding
        from backend.main import app

        cls.onboarding = onboarding
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        cls.engine.dispose()
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'DROP SCHEMA "{cls.schema}" CASCADE')
        cls.admin_engine.dispose()

    def setUp(self):
        with self.sessions.begin() as session:
            session.query(SetupCode).delete()
            session.query(User).delete()

    @staticmethod
    def payload(code, suffix=""):
        return {
            "code": code,
            "display_name": "Test Admin",
            "email": f"admin{suffix}@example.org",
            "password": "a-secure-test-password",
        }

    def test_issue_code_persists_only_digest_and_complete_never_returns_secrets(self):
        with patch.object(self.onboarding, "SessionLocal", self.sessions):
            code = self.onboarding.issue_setup_code()
            with self.sessions() as session:
                stored = session.scalar(select(SetupCode))
                self.assertEqual(stored.digest, hashlib.sha256(code.encode()).hexdigest())
                self.assertNotEqual(stored.digest, code)
                self.assertIsNone(stored.consumed_at)

            response = self.client.post("/setup/complete", json=self.payload(code))
            self.assertEqual(response.status_code, 201, response.text)
            body = response.json()
            self.assertEqual(body["email"], "admin@example.org")
            self.assertNotIn("password", body)
            self.assertNotIn("password_hash", body)
            self.assertNotIn("code", body)
            self.assertNotIn(code, response.text)
            with self.sessions() as session:
                user = session.scalar(select(User))
                self.assertNotEqual(user.password_hash, "a-secure-test-password")
                self.assertTrue(user.password_hash.startswith("$argon2"))

    def test_code_cannot_be_reused(self):
        with patch.object(self.onboarding, "SessionLocal", self.sessions):
            code = self.onboarding.issue_setup_code()
            first = self.client.post("/setup/complete", json=self.payload(code))
            second = self.client.post("/setup/complete", json=self.payload(code, "2"))
        self.assertEqual(first.status_code, 201, first.text)
        self.assertEqual(second.status_code, 400, second.text)

    def test_concurrent_completion_creates_exactly_one_user(self):
        with patch.object(self.onboarding, "SessionLocal", self.sessions):
            code = self.onboarding.issue_setup_code()
            barrier = threading.Barrier(2)

            def submit(suffix):
                barrier.wait(timeout=10)
                return self.client.post("/setup/complete", json=self.payload(code, suffix))

            with ThreadPoolExecutor(max_workers=2) as executor:
                responses = list(executor.map(submit, ("a", "b")))
            self.assertEqual(sorted(response.status_code for response in responses), [201, 400])
            with self.sessions() as session:
                self.assertEqual(session.query(User).count(), 1)
                issued = session.scalar(select(SetupCode))
                self.assertIsNotNone(issued.consumed_at)


if __name__ == "__main__":
    unittest.main()
