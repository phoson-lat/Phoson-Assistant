"""PostgreSQL integration tests for ChatGPT device authorization."""
import os
import secrets
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from backend.models.user import AuthSession, Base, User
from backend.models.provider_connection import ProviderConnection
from backend.models.chatgpt_device_authorization import ChatGPTDeviceAuthorization

TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")


@unittest.skipUnless(TEST_DATABASE_URL, "TEST_DATABASE_URL is not configured")
class ChatGPTDeviceAuthorizationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        url = make_url(TEST_DATABASE_URL)
        if url.drivername == "postgresql":
            url = url.set(drivername="postgresql+psycopg")
        cls.admin_engine = __import__("sqlalchemy").create_engine(url)
        cls.schema = "device_test_" + secrets.token_hex(8)
        with cls.admin_engine.begin() as conn:
            conn.exec_driver_sql(f'CREATE SCHEMA "{cls.schema}"')
        cls.engine = __import__("sqlalchemy").create_engine(
            url, connect_args={"options": f"-csearch_path={cls.schema}"})
        from backend.models.agent_model import UserAgentModel
        from backend.models.conversation import Conversation, Message
        from backend.models.worker_task import WorkerTask
        from backend.models.worker_task_event import WorkerTaskEvent
        cls.models = (UserAgentModel, Conversation, Message, WorkerTask, WorkerTaskEvent)
        Base.metadata.create_all(cls.engine)
        cls.sessions = sessionmaker(bind=cls.engine, expire_on_commit=False)
        from backend.api import auth, chatgpt_device_authorization as device
        from backend.main import app
        cls.auth, cls.device, cls.app = auth, device, app
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        cls.engine.dispose()
        with cls.admin_engine.begin() as conn:
            conn.exec_driver_sql(f'DROP SCHEMA "{cls.schema}" CASCADE')
        cls.admin_engine.dispose()

    def setUp(self):
        with self.sessions.begin() as session:
            session.query(ChatGPTDeviceAuthorization).delete()
            session.query(ProviderConnection).delete()
            session.query(AuthSession).delete()
            session.query(User).delete()
            user = User(display_name="Device user", email="device@example.org", password_hash="unused")
            session.add(user)
            session.flush()
            self.user_id = user.id
        self.app.dependency_overrides[self.auth.current_user] = lambda: self.auth.CurrentUser(
            id=self.user_id, display_name="Device user", email="device@example.org", is_admin=False)
        self.session_patch = patch.object(self.device, "SessionLocal", self.sessions)
        self.session_patch.start()
        from cryptography.fernet import Fernet
        self.key_patch = patch.dict(os.environ, {"PHOSON_CREDENTIAL_KEY": Fernet.generate_key().decode()})
        self.key_patch.start()

    def tearDown(self):
        self.key_patch.stop()
        self.session_patch.stop()
        self.app.dependency_overrides.pop(self.auth.current_user, None)

    def test_start_poll_completion_idempotency_and_secret_containment(self):
        request = AsyncMock(return_value={"user_code": "ABCD-EFGH", "verification_url": "https://example.org",
                                          "device_auth_id": "private-device-id", "interval": 1})
        exchange = AsyncMock(return_value=SimpleNamespace(access_token="token-secret", refresh_token="refresh-secret"))
        fake_response = SimpleNamespace(status_code=200, json=lambda: {
            "authorization_code": "authorization-secret", "code_verifier": "verifier-secret"})
        fake_client = SimpleNamespace(__aenter__=AsyncMock(return_value=None), __aexit__=AsyncMock(return_value=None),
                                      post=AsyncMock(return_value=fake_response))
        # Async context manager methods must be implemented on the class.
        class Client:
            def __init__(self, **kwargs): pass
            async def __aenter__(self): return self
            async def __aexit__(self, *args): return False
            async def post(self, *args, **kwargs): return fake_response
        with patch.object(self.device, "_device_api", return_value=(request, exchange)), \
             patch.object(self.device.httpx, "AsyncClient", Client):
            started = self.client.post("/users/me/provider-connections/chatgpt/device/start", json={})
            self.assertEqual(started.status_code, 201, started.text)
            auth_id = started.json()["authorization_id"]
            completed = self.client.post(f"/users/me/provider-connections/chatgpt/device/poll/{auth_id}")
            self.assertEqual(completed.status_code, 200, completed.text)
            result = completed.json()
            self.assertEqual(result["status"], "complete")
            again = self.client.post(f"/users/me/provider-connections/chatgpt/device/poll/{auth_id}")
            self.assertEqual(again.json(), result)
        with self.sessions() as session:
            authorization = session.get(ChatGPTDeviceAuthorization, auth_id)
            connection = session.get(ProviderConnection, result["provider_connection_id"])
            self.assertEqual(authorization.status, "complete")
            self.assertNotIn("token-secret", authorization.encrypted_state)
            self.assertNotIn("token-secret", connection.encrypted_api_key)
            self.assertNotIn("refresh-secret", connection.encrypted_api_key)
        self.assertNotIn("token-secret", completed.text)

    def test_poll_rate_limit_error_commits_updated_poll_window(self):
        from backend.api.chatgpt_device_authorization import _encrypt_state
        from datetime import datetime, timedelta, timezone
        with self.sessions.begin() as session:
            row = ChatGPTDeviceAuthorization(user_id=self.user_id,
                encrypted_state=_encrypt_state({"next_poll_at": (datetime.now(timezone.utc).timestamp()+120),
                    "interval": 5, "device_auth_id": "secret", "user_code": "code", "name": "ChatGPT",
                    "model": "gpt-4o-mini"}), expires_at=datetime.now(timezone.utc)+timedelta(minutes=10))
            session.add(row)
            session.flush()
            auth_id = row.id
        response = self.client.post(f"/users/me/provider-connections/chatgpt/device/poll/{auth_id}")
        self.assertEqual(response.status_code, 429)
        with self.sessions() as session:
            self.assertEqual(session.get(ChatGPTDeviceAuthorization, auth_id).status, "pending")


if __name__ == "__main__":
    unittest.main()
