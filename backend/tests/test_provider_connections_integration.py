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
        from backend.api import agent_model, agents, auth, delegated_tasks, provider_connections
        from backend.main import app
        cls.agent_model, cls.auth, cls.providers = agent_model, auth, provider_connections
        cls.agents_api, cls.tasks_api = agents, delegated_tasks
        cls.app, cls.client = app, TestClient(app)

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        cls.engine.dispose()
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'DROP SCHEMA "{cls.schema}" CASCADE')
        cls.admin_engine.dispose()

    def setUp(self):
        from backend.models.agent_memory import AgentMemory
        from backend.models.delegated_task import DelegatedTask
        with self.sessions.begin() as session:
            session.query(DelegatedTask).delete()
            session.query(AgentMemory).delete()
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
                        for module in (self.auth, self.providers, self.agent_model, self.agents_api, self.tasks_api)]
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

    def worker_config(self, conversation_id: int, token: str):
        from backend import worker
        from backend.models.conversation import Message
        from backend.models.worker_task import WorkerTask
        with self.sessions.begin() as session:
            message = Message(conversation_id=conversation_id, role="user", content="run")
            session.add(message)
            session.flush()
            task = WorkerTask(conversation_id=conversation_id, message_id=message.id, status="running", attempts=1,
                              claim_token=token)
            session.add(task)
            session.flush()
            task_id = task.id
        with patch.object(worker, "SessionLocal", self.sessions):
            return worker._task_engine_config(task_id, token)

    def test_agents_can_use_their_own_model_and_fall_back_to_the_default(self):
        default = self.create("Default")
        other = self.create("Second")
        self.assertEqual(self.client.put("/users/me/agent/model", json={
            "provider_connection_id": default["id"], "model": "default-model"}).status_code, 200)

        created = self.client.post("/agents", json={"name": "Reviewer", "role": "Reviews PRs",
                                                    "provider_connection_id": other["id"], "model": " own-model "})
        self.assertEqual(created.status_code, 201, created.text)
        agent = created.json()
        self.assertEqual((agent["provider_connection_name"], agent["provider"], agent["model"]), ("Second", "openai", "own-model"))
        task = self.client.post("/tasks", json={"title": "T", "instructions": "I", "agent_id": agent["id"]})
        self.assertEqual(task.status_code, 201, task.text)
        conversation_id = task.json()["conversation_id"]
        from backend.models.worker_task import WorkerTask
        with self.sessions.begin() as session:
            session.query(WorkerTask).delete()
        self.client.put(f"/agents/{agent['id']}/memory", json={"content": "Remember this.", "version": 0})
        config = self.worker_config(conversation_id, "agent-model-1")
        self.assertEqual((config.model, config.agent_id, config.agent.memory), ("own-model", agent["id"], "Remember this."))

        # Deleting the agent's provider moves it back to the default model.
        self.assertEqual(self.client.delete(f"/users/me/provider-connections/{other['id']}").status_code, 204)
        listed = {item["name"]: item for item in self.client.get("/agents").json()}
        self.assertIsNone(listed["Reviewer"]["model"])
        self.assertEqual(self.worker_config(conversation_id, "agent-model-2").model, "default-model")

    def test_reasoning_effort_goes_with_the_default_model(self):
        default = self.create("Default")
        other = self.create("Second")
        chosen = self.client.put("/users/me/agent/model", json={
            "provider_connection_id": default["id"], "model": "m", "reasoning_effort": "high"})
        self.assertEqual(chosen.status_code, 200, chosen.text)
        self.assertEqual(chosen.json()["reasoning_effort"], "high")
        self.assertEqual(self.client.put("/users/me/agent/model", json={
            "provider_connection_id": default["id"], "model": "m", "reasoning_effort": "huge"}).status_code, 422)
        # Changing the model keeps the level; null hands it back to the model.
        kept = self.client.put("/users/me/agent/model", json={"provider_connection_id": default["id"], "model": "m2"})
        self.assertEqual(kept.json()["reasoning_effort"], "high")
        self.assertEqual(self.client.get("/users/me/agent/model").json()["reasoning_effort"], "high")

        from backend.models.conversation import Conversation
        with self.sessions.begin() as session:
            chat = Conversation(user_id=self.owner_id, title="Chat")
            session.add(chat)
            session.flush()
            chat_id = chat.id
        self.assertEqual(self.worker_config(chat_id, "effort-1").reasoning_effort, "high")
        # An agent on its own model does not get the default's level.
        agent = self.client.post("/agents", json={"name": "Own", "provider_connection_id": other["id"], "model": "x"}).json()
        task = self.client.post("/tasks", json={"title": "T", "instructions": "I", "agent_id": agent["id"]}).json()
        from backend.models.worker_task import WorkerTask
        with self.sessions.begin() as session:
            session.query(WorkerTask).delete()
        self.assertIsNone(self.worker_config(task["conversation_id"], "effort-2").reasoning_effort)

        auto = self.client.put("/users/me/agent/model", json={
            "provider_connection_id": default["id"], "model": "m2", "reasoning_effort": None})
        self.assertIsNone(auto.json()["reasoning_effort"])

    def test_agent_model_choice_is_validated(self):
        mine = self.create()
        agents = self.client.get("/agents").json()
        primary_id = agents[0]["id"]
        self.assertEqual(self.client.patch(f"/agents/{primary_id}", json={
            "provider_connection_id": mine["id"], "model": "x"}).status_code, 409)
        self.assertEqual(self.client.post("/agents", json={"name": "A", "model": "only-model"}).status_code, 422)
        self.assertEqual(self.client.post("/agents", json={"name": "A", "provider_connection_id": mine["id"]}).status_code, 422)
        self.assertEqual(self.client.post("/agents", json={"name": "A", "provider_connection_id": 999999, "model": "x"}).status_code, 404)

        agent = self.client.post("/agents", json={"name": "A", "provider_connection_id": mine["id"], "model": "x"}).json()
        self.assertEqual(self.client.patch(f"/agents/{agent['id']}", json={"model": "y"}).status_code, 422)
        renamed = self.client.patch(f"/agents/{agent['id']}", json={"name": "B"})
        self.assertEqual(renamed.json()["model"], "x")
        cleared = self.client.patch(f"/agents/{agent['id']}", json={"provider_connection_id": None, "model": None})
        self.assertEqual(cleared.status_code, 200, cleared.text)
        self.assertIsNone(cleared.json()["provider_connection_id"])

        self.app.dependency_overrides[self.auth.current_user] = lambda: self.auth.CurrentUser(
            id=self.other_id, display_name="Other owner", email="provider-other@example.org", is_admin=True
        )
        self.assertEqual(self.client.post("/agents", json={
            "name": "Thief", "provider_connection_id": mine["id"], "model": "x"}).status_code, 404)


if __name__ == "__main__":
    unittest.main()
