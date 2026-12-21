"""PostgreSQL integration coverage for user profile, password, preferences, and avatar APIs.

Set TEST_DATABASE_URL to a disposable PostgreSQL database. Tests isolate all
application tables in a randomly named schema and store avatars in a temporary
folder.
"""

import io
import os
import secrets
import tempfile
import unittest
from unittest.mock import patch

from argon2 import PasswordHasher
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import create_engine, select
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from backend.models.avatar import Avatar
from backend.models.user import AuthSession, Base, User, UserPreferencesRecord

TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")
PASSWORD = "correct-horse-battery-staple"


@unittest.skipUnless(TEST_DATABASE_URL, "TEST_DATABASE_URL is not configured")
class PostgreSQLUserFeaturesTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        url = make_url(TEST_DATABASE_URL)
        if url.drivername == "postgresql":
            url = url.set(drivername="postgresql+psycopg")
        cls.admin_engine = create_engine(url, pool_pre_ping=True)
        cls.schema = "user_features_test_" + secrets.token_hex(8)
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'CREATE SCHEMA "{cls.schema}"')
        cls.engine = create_engine(
            url, pool_pre_ping=True,
            connect_args={"options": f"-csearch_path={cls.schema}"},
        )
        Base.metadata.create_all(cls.engine)
        cls.sessions = sessionmaker(bind=cls.engine, expire_on_commit=False)
        cls.avatar_tempdir = tempfile.TemporaryDirectory()

        from backend.api import auth, avatar, preferences, users
        from backend.main import app

        cls.auth, cls.avatar, cls.preferences, cls.users = auth, avatar, preferences, users
        cls.app = app
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        cls.avatar_tempdir.cleanup()
        cls.engine.dispose()
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'DROP SCHEMA "{cls.schema}" CASCADE')
        cls.admin_engine.dispose()

    def setUp(self):
        self.auth.login_limiter.reset()
        self.avatar.avatar_dir_original = self.avatar.AVATAR_DIR
        self.avatar.AVATAR_DIR = __import__("pathlib").Path(self.avatar_tempdir.name)
        with self.sessions.begin() as session:
            session.query(Avatar).delete()
            session.query(UserPreferencesRecord).delete()
            session.query(AuthSession).delete()
            session.query(User).delete()
            session.add(User(
                display_name="Integration User", email="user@example.org",
                password_hash=PasswordHasher().hash(PASSWORD), is_admin=True,
            ))
        with self.sessions() as session:
            self.user_id = session.scalar(select(User.id))

    def tearDown(self):
        self.avatar.AVATAR_DIR = self.avatar.avatar_dir_original

    def request(self, method, *args, **kwargs):
        patches = [patch.object(module, "SessionLocal", self.sessions) for module in
                   (self.auth, self.users, self.preferences, self.avatar)]
        with patches[0], patches[1], patches[2], patches[3]:
            return getattr(self.client, method)(*args, **kwargs)

    def authenticated(self):
        response = self.request("post", "/auth/login", json={"email": "user@example.org", "password": PASSWORD})
        self.assertEqual(response.status_code, 200, response.text)
        return {"Authorization": f"Bearer {response.json()['access_token']}"}

    def test_profile_update_normalizes_email_and_rejects_duplicate_or_invalid_data(self):
        headers = self.authenticated()
        response = self.request("patch", "/users/me", headers=headers,
                                json={"display_name": " Updated ", "email": " USER@Example.org ", "phone": "555"})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), {"display_name": "Updated", "email": "user@example.org", "phone": "555"})
        invalid = self.request("patch", "/users/me", headers=headers, json={"display_name": ""})
        self.assertEqual(invalid.status_code, 422)

    def test_password_validation_change_revokes_all_sessions(self):
        headers = self.authenticated()
        second = self.authenticated()
        invalid = self.request("post", "/users/me/password", headers=headers,
                               json={"current_password": PASSWORD, "new_password": "short"})
        self.assertEqual(invalid.status_code, 422)
        wrong = self.request("post", "/users/me/password", headers=headers,
                             json={"current_password": "wrong", "new_password": "a-new-secure-password"})
        self.assertEqual(wrong.status_code, 400)
        changed = self.request("post", "/users/me/password", headers=headers,
                               json={"current_password": PASSWORD, "new_password": "a-new-secure-password"})
        self.assertEqual(changed.status_code, 204, changed.text)
        self.assertEqual(self.request("get", "/auth/me", headers=headers).status_code, 401)
        self.assertEqual(self.request("get", "/auth/me", headers=second).status_code, 401)
        with self.sessions() as session:
            user = session.get(User, self.user_id)
            self.assertTrue(PasswordHasher().verify(user.password_hash, "a-new-secure-password"))
            self.assertTrue(all(record.revoked_at is not None for record in session.scalars(select(AuthSession))))

    def test_preferences_nested_patch_preserves_unmentioned_values(self):
        headers = self.authenticated()
        initial = self.request("get", "/users/me/preferences", headers=headers)
        self.assertEqual(initial.status_code, 200, initial.text)
        updated = self.request("patch", "/users/me/preferences", headers=headers,
                               json={"language": "es", "notifications": {"enabled": False,
                                     "quiet_hours": {"start": "22:00", "end": "07:00"}}})
        self.assertEqual(updated.status_code, 200, updated.text)
        self.assertEqual(updated.json()["language"], "es")
        self.assertEqual(updated.json()["timezone"], "UTC")
        self.assertEqual(updated.json()["notifications"], {"enabled": False,
                         "quiet_hours": {"start": "22:00:00", "end": "07:00:00"}})
        invalid = self.request("patch", "/users/me/preferences", headers=headers, json={"timezone": "No/Such_Zone"})
        self.assertEqual(invalid.status_code, 422)
        with self.sessions() as session:
            record = session.get(UserPreferencesRecord, self.user_id)
            self.assertEqual(record.preferences["language"], "es")

    @staticmethod
    def png_bytes():
        output = io.BytesIO()
        Image.new("RGB", (3, 2), "red").save(output, format="PNG")
        return output.getvalue()

    def test_avatar_upload_download_and_unauthenticated_access(self):
        self.assertEqual(self.request("post", "/users/me/avatar", files={"file": ("avatar.png", self.png_bytes())}).status_code, 401)
        self.assertEqual(self.request("get", "/users/me/avatar").status_code, 401)
        headers = self.authenticated()
        uploaded = self.request("post", "/users/me/avatar", headers=headers,
                                files={"file": ("avatar.png", self.png_bytes(), "image/png")})
        self.assertEqual(uploaded.status_code, 204, uploaded.text)
        downloaded = self.request("get", "/users/me/avatar", headers=headers)
        self.assertEqual(downloaded.status_code, 200, downloaded.text)
        self.assertEqual(downloaded.headers["content-type"], "image/png")
        self.assertEqual(downloaded.content, self.png_bytes())
        with self.sessions() as session:
            record = session.get(Avatar, self.user_id)
            self.assertIsNotNone(record)
            self.assertTrue((self.avatar.AVATAR_DIR / record.filename).is_file())


if __name__ == "__main__":
    unittest.main()
