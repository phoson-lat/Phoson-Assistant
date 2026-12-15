"""PostgreSQL integration coverage for provider connections and worker configuration.

Set TEST_DATABASE_URL to a disposable PostgreSQL database. All tables live in a
random schema which is dropped after the test class completes.
"""

import os
import secrets
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from backend.models.agent_model import UserAgentModel
from backend.models.provider_connection import ProviderConnection
from backend.models.user import AuthSession, Base, User

TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")
API_KEY = "provider-secret-never-return-this"


@unittest.skipUnless(TEST_DATABASE_URL, "TEST_DATABASE_URL is not configured")
class PostgreSQLProviderConnectionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        url = make_url(TEST_DATABASE_URL)
        if url.drivername == "postgresql":
            url = url.set(drivername="postgresql+psycopg")
        cls.admin_engine = create_engine(url, pool_pre_ping=True)
        cls.schema = "provider_test_" + secrets.token_hex(8)
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'CREATE SCHEMA "{cls.schema}"')
        cls.engine = create_engine(url, pool_pre_ping=True,
                                   connect_args={"options": f"-csearch_path={cls.schema}"})
        # Import every model before create_all so all foreign-key tables register.
        from backend.models.conversation import Conversation, Message
        from backend.models.worker_task import WorkerTask
        from backend.models.worker_task_event import WorkerTaskEvent
        cls.models = (Conversation, Message, WorkerTask, WorkerTaskEvent)
        Base.metadata.create_all(cls.engine)
        cls.sessions = sessionmaker(bind=cls.engine, expire_on_commit=False)
        from backend.api import agent_model, auth, provider_connections
        from backend.main import app
        cls.agent_model, cls.auth, cls.providers = agent_model, auth, provider_connections
        cls.app, cls.client = app, TestClient(app)

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        cls.engine.dispose()
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'DROP SCHEMA "{cls.schema}" CASCADE')
        cls.admin_engine.dispose()

    def setUp(self):
        with self.sessions.begin() as session:
            session.query(UserAgentModel).delete()
            session.query(ProviderConnection).delete()
            session.query(AuthSession).delete()
            session.query(User).delete()
            session.add_all([
                User(display_name="Provider owner", email="provider-owner@example.org", password_hash="unused"),
                User(display_name="Other owner", email="provider-other@example.org", password_hash="unused"),
            ])
            session.flush()
            self.owner_id, self.other_id = session.scalars(select(User.id).order_by(User.id)).all()
        self.app.dependency_overrides[self.auth.current_user] = lambda: self.auth.CurrentUser(
            id=self.owner_id, display_name="Provider owner", email="provider-owner@example.org", is_admin=True
        )
        self.patches = [patch.object(module, "SessionLocal", self.sessions)
                        for module in (self.auth, self.providers, self.agent_model)]
        for item in self.patches:
            item.start()
        self.key_patch = patch.dict(os.environ, {"PHOSON_CREDENTIAL_KEY": __import__(
            "cryptography.fernet", fromlist=["Fernet"]).Fernet.generate_key().decode()})
        self.key_patch.start()

    def tearDown(self):
        self.key_patch.stop()
        for item in reversed(self.patches):
            item.stop()
        self.app.dependency_overrides.pop(self.auth.current_user, None)

    def create(self, name="Primary"):
        response = self.client.post("/users/me/provider-connections", json={
            "name": name, "provider": "openai", "api_key": API_KEY,
        })
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def test_crud_encrypts_credentials_and_never_exposes_them(self):
        created = self.create()
        self.assertNotIn(API_KEY, str(created))
        self.assertNotIn("api_key", created)
        self.assertTrue(created["has_api_key"])
        with self.sessions() as session:
            row = session.get(ProviderConnection, created["id"])
            self.assertNotEqual(row.encrypted_api_key, API_KEY)
            from cryptography.fernet import Fernet
            self.assertEqual(Fernet(os.environ["PHOSON_CREDENTIAL_KEY"].encode()).decrypt(
                row.encrypted_api_key.encode()).decode(), API_KEY)
        listed = self.client.get("/users/me/provider-connections")
        self.assertEqual(listed.status_code, 200, listed.text)
        self.assertNotIn(API_KEY, listed.text)
        changed = self.client.patch(f"/users/me/provider-connections/{created['id']}",
                                   json={"name": "Renamed", "api_key": "replacement-secret"})
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual(changed.json()["name"], "Renamed")
        self.assertNotIn("replacement-secret", changed.text)
        removed = self.client.delete(f"/users/me/provider-connections/{created['id']}")
        self.assertEqual(removed.status_code, 204, removed.text)
        self.assertEqual(self.client.get("/users/me/provider-connections").json(), [])

    def test_connection_and_model_selection_are_owner_scoped(self):
        created = self.create()
        connection_id = created["id"]
        self.app.dependency_overrides[self.auth.current_user] = lambda: self.auth.CurrentUser(
            id=self.other_id, display_name="Other owner", email="provider-other@example.org", is_admin=True
        )
        self.assertEqual(self.client.get("/users/me/provider-connections").json(), [])
        self.assertEqual(self.client.patch(f"/users/me/provider-connections/{connection_id}",
                                           json={"name": "steal"}).status_code, 404)
        self.assertEqual(self.client.delete(f"/users/me/provider-connections/{connection_id}").status_code, 404)
        self.assertEqual(self.client.put("/users/me/agent/model", json={
            "provider_connection_id": connection_id, "model": "gpt-test",
        }).status_code, 404)

    def test_model_selection_and_worker_config_use_selected_connection(self):
        created = self.create()
        response = self.client.put("/users/me/agent/model", json={
            "provider_connection_id": created["id"], "model": "gpt-integration-test",
        })
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["model"], "gpt-integration-test")
        selected = self.client.get("/users/me/agent/model")
        self.assertEqual(selected.status_code, 200, selected.text)
        self.assertEqual(selected.json()["provider_connection_id"], created["id"])
        from backend.models.conversation import Conversation, Message
        from backend.models.worker_task import WorkerTask
        from backend import worker
        with self.sessions.begin() as session:
            conversation = Conversation(user_id=self.owner_id, title="worker config")
            session.add(conversation)
            session.flush()
            message = Message(conversation_id=conversation.id, role="user", content="hello")
            session.add(message)
            session.flush()
            task = WorkerTask(conversation_id=conversation.id, message_id=message.id, status="running", attempts=1,
                        claim_token="provider-worker-test")
            session.add(task)
            session.flush()
            task_id = task.id
        with patch.object(worker, "SessionLocal", self.sessions):
            config = worker._task_engine_config(task_id, "provider-worker-test")
        self.assertEqual((config.provider, config.model, config.api_key),
                         ("openai", "gpt-integration-test", API_KEY))
        self.assertEqual(config.base_url, "https://api.openai.com/v1")


if __name__ == "__main__":
    unittest.main()
