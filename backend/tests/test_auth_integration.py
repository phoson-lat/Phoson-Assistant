"""PostgreSQL-backed authentication integration tests using an isolated schema.

Set TEST_DATABASE_URL to a disposable PostgreSQL database. Tests create and
remove a random schema, leaving existing tables and application data untouched.
"""

import hashlib
import os
import secrets
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from argon2 import PasswordHasher
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from backend.models.user import AuthSession, Base, User

TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")
PASSWORD = "correct-horse-battery-staple"


@unittest.skipUnless(TEST_DATABASE_URL, "TEST_DATABASE_URL is not configured")
class PostgreSQLAuthenticationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        url = make_url(TEST_DATABASE_URL)
        if url.drivername == "postgresql":
            url = url.set(drivername="postgresql+psycopg")
        cls.admin_engine = create_engine(url, pool_pre_ping=True)
        cls.schema = "auth_test_" + secrets.token_hex(8)
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'CREATE SCHEMA "{cls.schema}"')
        cls.engine = create_engine(
            url, pool_pre_ping=True,
            connect_args={"options": f"-csearch_path={cls.schema}"},
        )
        Base.metadata.create_all(cls.engine)
        cls.sessions = sessionmaker(bind=cls.engine, expire_on_commit=False)

        from backend.api import auth
        from backend.main import app

        cls.auth = auth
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
            session.query(AuthSession).delete()
            session.query(User).delete()
            session.add(User(
                display_name="Integration Admin", email="admin@example.org",
                password_hash=PasswordHasher().hash(PASSWORD), is_admin=True,
            ))

    def request(self, method, *args, **kwargs):
        with patch.object(self.auth, "SessionLocal", self.sessions):
            return getattr(self.client, method)(*args, **kwargs)

    def login(self, email=" ADMIN@Example.org ", password=PASSWORD):
        return self.request("post", "/auth/login", json={"email": email, "password": password})

    def test_login_issues_bearer_and_persists_only_token_digest(self):
        response = self.login()
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(body["token_type"], "bearer")
        self.assertEqual(body["user"]["email"], "admin@example.org")
        self.assertEqual(body["user"]["display_name"], "Integration Admin")
        self.assertTrue(body["user"]["is_admin"])
        self.assertNotIn("password", body["user"])
        token = body["access_token"]
        expiry = datetime.fromisoformat(body["expires_at"])
        self.assertGreater(expiry, datetime.now(timezone.utc))
        self.assertLessEqual(expiry, datetime.now(timezone.utc) + self.auth.SESSION_TTL + timedelta(seconds=2))
        with self.sessions() as session:
            record = session.scalar(select(AuthSession))
            self.assertIsNotNone(record)
            self.assertEqual(record.token_digest, hashlib.sha256(token.encode()).hexdigest())
            self.assertNotEqual(record.token_digest, token)
            self.assertEqual(record.user_id, body["user"]["id"])
            self.assertEqual(record.expires_at, expiry)
            self.assertIsNone(record.revoked_at)

    def test_bearer_authentication_rejects_missing_malformed_and_unknown_tokens(self):
        login = self.login()
        self.assertEqual(login.status_code, 200, login.text)
        token = login.json()["access_token"]
        good = self.request("get", "/auth/me", headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(good.status_code, 200, good.text)
        self.assertEqual(good.json()["email"], "admin@example.org")
        for header in (None, "Basic abc", "Bearer", "Bearer unknown-token"):
            headers = {} if header is None else {"Authorization": header}
            with self.subTest(header=header):
                response = self.request("get", "/auth/me", headers=headers)
                self.assertEqual(response.status_code, 401)
                self.assertEqual(response.json(), {"detail": self.auth.UNAUTHORIZED})
                self.assertEqual(response.headers.get("www-authenticate"), "Bearer")

    def test_expired_session_is_rejected(self):
        login = self.login()
        token = login.json()["access_token"]
        with self.sessions.begin() as session:
            record = session.scalar(select(AuthSession))
            record.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        response = self.request("get", "/auth/me", headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(response.status_code, 401)

    def test_logout_revokes_session_and_token_cannot_be_reused(self):
        login = self.login()
        token = login.json()["access_token"]
        headers = {"Authorization": f"Bearer {token}"}
        logout = self.request("post", "/auth/logout", headers=headers)
        self.assertEqual(logout.status_code, 204, logout.text)
        with self.sessions() as session:
            record = session.scalar(select(AuthSession))
            self.assertIsNotNone(record.revoked_at)
        rejected = self.request("get", "/auth/me", headers=headers)
        self.assertEqual(rejected.status_code, 401)
        self.assertEqual(self.request("post", "/auth/logout", headers=headers).status_code, 401)

    def test_wrong_password_and_unknown_user_return_same_generic_error_without_sessions(self):
        for email, password in (("admin@example.org", "wrong-password"),
                                ("nobody@example.org", PASSWORD)):
            with self.subTest(email=email):
                response = self.login(email=email, password=password)
                self.assertEqual(response.status_code, 401)
                self.assertEqual(response.json(), {"detail": self.auth.INVALID_CREDENTIALS})
                with self.sessions() as session:
                    self.assertEqual(session.query(AuthSession).count(), 0)

    def test_existing_user_can_log_in_without_recreating_account(self):
        with self.sessions() as session:
            user_id = session.scalar(select(User.id))
        response = self.login(email="admin@example.org")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["user"]["id"], user_id)
        with self.sessions() as session:
            self.assertEqual(session.query(User).count(), 1)
            self.assertEqual(session.query(AuthSession).count(), 1)


if __name__ == "__main__":
    unittest.main()
