"""PostgreSQL integration tests for persistent agents (API and create_agent tool)."""
import os
import secrets
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete, select
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from backend.models.agent import Agent
from backend.models.agent_memory import AgentMemory
from backend.models.conversation import Conversation, Message
from backend.models.delegated_task import DelegatedTask
from backend.models.user import Base, User
from backend.models.worker_task import WorkerTask
from backend.models.worker_task_event import WorkerTaskEvent

TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")


@unittest.skipUnless(TEST_DATABASE_URL, "TEST_DATABASE_URL is not configured")
class PostgreSQLAgentTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        url = make_url(TEST_DATABASE_URL)
        if url.drivername == "postgresql":
            url = url.set(drivername="postgresql+psycopg")
        cls.admin_engine = create_engine(url, pool_pre_ping=True)
        cls.schema = "agents_test_" + secrets.token_hex(8)
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'CREATE SCHEMA "{cls.schema}"')
        cls.engine = create_engine(url, pool_pre_ping=True, connect_args={"options": f"-csearch_path={cls.schema}"})
        Base.metadata.create_all(cls.engine)
        cls.sessions = sessionmaker(bind=cls.engine, expire_on_commit=False)
        from backend.api import agents, conversations, delegated_tasks
        from backend.api.auth import current_user
        from backend.main import app
        from backend.schemas.auth import CurrentUser
        cls.modules = (agents, conversations, delegated_tasks)
        cls.app, cls.current_user, cls.user_schema = app, staticmethod(current_user), CurrentUser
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
            for model in (WorkerTaskEvent, WorkerTask, DelegatedTask, Message, Conversation, AgentMemory, Agent, User):
                session.execute(delete(model))
            user = User(display_name="Agent test", email=f"{secrets.token_hex(8)}@example.org", password_hash="not-used")
            session.add(user)
            session.flush()
            self.user_id = user.id
        self.app.dependency_overrides[self.current_user] = lambda: self.user_schema(
            id=self.user_id, display_name="Agent test", email="agent@example.org", is_admin=True
        )
        self.patches = [patch.object(module, "SessionLocal", self.sessions) for module in self.modules]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in reversed(self.patches):
            item.stop()
        self.app.dependency_overrides.pop(self.current_user, None)

    def create_agent(self, **body):
        return self.client.post("/agents", json={"name": "Reviewer", "role": "Reviews pull requests", **body})

    def test_primary_agent_is_created_once_and_listed_first(self):
        first = self.client.get("/agents")
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual([(agent["name"], agent["is_primary"]) for agent in first.json()], [("Phoson", True)])
        self.assertEqual(self.create_agent(name="Alpha").status_code, 201)
        names = [agent["name"] for agent in self.client.get("/agents").json()]
        self.assertEqual(names, ["Phoson", "Alpha"])
        with self.sessions() as session:
            self.assertEqual(len(session.scalars(select(Agent).where(Agent.is_primary.is_(True))).all()), 1)

    def test_create_update_and_unique_names(self):
        created = self.create_agent(instructions="  Be concise.  ", goals="Catch bugs before merge.")
        self.assertEqual(created.status_code, 201, created.text)
        agent = created.json()
        self.assertEqual((agent["name"], agent["instructions"], agent["is_primary"]), ("Reviewer", "Be concise.", False))
        self.assertEqual(self.create_agent(name="reviewer").status_code, 409)
        self.assertEqual(self.client.post("/agents", json={"name": "   "}).status_code, 422)

        updated = self.client.patch(f"/agents/{agent['id']}", json={"role": "Reviews PRs", "goals": ""})
        self.assertEqual(updated.status_code, 200, updated.text)
        self.assertEqual((updated.json()["role"], updated.json()["goals"]), ("Reviews PRs", ""))
        primary = self.client.get("/agents").json()[0]
        self.assertEqual(self.client.patch(f"/agents/{primary['id']}", json={"name": "REVIEWER"}).status_code, 409)
        renamed = self.client.patch(f"/agents/{primary['id']}", json={"name": "Atlas", "instructions": "Answer in Spanish."})
        self.assertEqual(renamed.status_code, 200, renamed.text)
        self.assertEqual(renamed.json()["name"], "Atlas")

    def test_tasks_belong_to_agents_and_block_their_deletion(self):
        agent = self.create_agent().json()
        task = self.client.post("/tasks", json={"title": "Review", "instructions": "Review PR 1.", "agent_id": agent["id"]})
        self.assertEqual(task.status_code, 201, task.text)
        self.assertEqual((task.json()["agent_id"], task.json()["agent_name"]), (agent["id"], "Reviewer"))

        listed = {item["name"]: item for item in self.client.get("/agents").json()}
        self.assertEqual((listed["Reviewer"]["task_count"], listed["Reviewer"]["queued_count"]), (1, 1))
        self.assertEqual(listed["Phoson"]["task_count"], 0)

        self.assertEqual(self.client.delete(f"/agents/{agent['id']}").status_code, 409)
        primary_id = listed["Phoson"]["id"]
        self.assertEqual(self.client.delete(f"/agents/{primary_id}").status_code, 409)
        with self.sessions.begin() as session:
            session.execute(delete(WorkerTask))
        self.assertEqual(self.client.delete(f"/tasks/{task.json()['id']}").status_code, 204)
        self.assertEqual(self.client.delete(f"/agents/{agent['id']}").status_code, 204)
        self.assertEqual(self.client.get(f"/agents/{agent['id']}").status_code, 404)

    def test_tasks_reject_another_users_or_unknown_agent(self):
        response = self.client.post("/tasks", json={"title": "T", "instructions": "I", "agent_id": 999999})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["detail"], "Agent not found")

    def test_agent_limit(self):
        from backend.agents import service
        with patch.object(service, "MAX_AGENTS", 2), patch("backend.api.agents.MAX_AGENTS", 2):
            self.assertEqual(self.create_agent(name="One").status_code, 201)
            limited = self.create_agent(name="Two")
        self.assertEqual(limited.status_code, 409)
        self.assertIn("limit", limited.json()["detail"])

    def conversation_id(self):
        response = self.client.post("/conversations", json={"title": "Primary chat"})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["id"]

    def agent_tool(self, conversation_id):
        from backend.agents.tool import create_agent_tool
        return create_agent_tool(user_id=self.user_id, conversation_id=conversation_id,
                                 environ={"AGENT_CREATION_ENABLED": "true"}, session_factory=self.sessions)

    def test_create_agent_tool_creates_agents_only_from_the_primary_chat(self):
        tool = self.agent_tool(self.conversation_id())
        self.assertEqual(tool.name, "create_agent")
        created = tool.handler({"name": "PR reviewer", "role": "Reviews pull requests", "instructions": "Be thorough."})
        self.assertEqual((created["name"], created["role"]), ("PR reviewer", "Reviews pull requests"))
        with self.assertRaisesRegex(ValueError, "already exists"):
            tool.handler({"name": "pr REVIEWER", "role": "Duplicate"})
        with self.assertRaises(ValueError):
            tool.handler({"name": "No role"})
        with self.assertRaises(ValueError):
            tool.handler({"name": "X", "role": "Y", "is_primary": True})
        with self.assertRaisesRegex(ValueError, "Agents page"):
            tool.handler({"name": "X", "role": "Y", "provider_connection_id": 1, "model": "m"})

        agent = self.client.get("/agents").json()[1]
        task = self.client.post("/tasks", json={"title": "T", "instructions": "I", "agent_id": agent["id"]}).json()
        with self.assertRaisesRegex(ValueError, "cannot create agents"):
            self.agent_tool(task["conversation_id"]).handler({"name": "Nested", "role": "Nope"})

    def test_create_agent_tool_can_be_disabled(self):
        from backend.agents.tool import create_agent_tool
        conversation_id = self.conversation_id()
        self.assertIsNone(create_agent_tool(user_id=self.user_id, conversation_id=conversation_id,
                                            environ={"AGENT_CREATION_ENABLED": "false"}))
        self.assertIsNone(create_agent_tool(user_id=None, conversation_id=conversation_id, environ={}))

    def memory_tool(self, agent_id):
        from backend.agents.memory_tool import update_memory_tool
        return update_memory_tool(user_id=self.user_id, agent_id=agent_id, environ={}, session_factory=self.sessions)

    def test_memory_is_edited_by_the_agent_and_the_user_without_lost_updates(self):
        agent = self.create_agent().json()
        empty = self.client.get(f"/agents/{agent['id']}/memory").json()
        self.assertEqual((empty["content"], empty["version"], empty["updated_at"]), ("", 0, None))

        tool = self.memory_tool(agent["id"])
        self.assertEqual(tool.name, "update_memory")
        self.assertEqual(tool.handler({"action": "append", "text": "Repo uses pnpm."})["characters"], 15)
        tool.handler({"action": "append", "text": "Prefers short reviews."})
        tool.handler({"action": "replace", "old_text": "pnpm", "text": "pnpm 10"})
        with self.assertRaisesRegex(ValueError, "not found"):
            tool.handler({"action": "replace", "old_text": "yarn", "text": "x"})
        memory = self.client.get(f"/agents/{agent['id']}/memory").json()
        self.assertEqual((memory["content"], memory["version"]), ("Repo uses pnpm 10.\n\nPrefers short reviews.", 3))

        stale = self.client.put(f"/agents/{agent['id']}/memory", json={"content": "Mine", "version": 1})
        self.assertEqual(stale.status_code, 409)
        saved = self.client.put(f"/agents/{agent['id']}/memory", json={"content": "  Mine  ", "version": 3})
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual((saved.json()["content"], saved.json()["version"]), ("Mine", 4))
        too_long = self.client.put(f"/agents/{agent['id']}/memory", json={"content": "x" * 12_001, "version": 4})
        self.assertEqual(too_long.status_code, 422)

        self.assertEqual(self.client.delete(f"/agents/{agent['id']}").status_code, 204)
        with self.sessions() as session:
            self.assertIsNone(session.get(AgentMemory, agent["id"]))
        with self.assertRaisesRegex(ValueError, "no longer exists"):
            tool.handler({"action": "append", "text": "Late"})

    def test_memory_is_private_to_its_owner_and_can_be_disabled(self):
        from backend.agents.memory_tool import update_memory_tool
        agent = self.create_agent().json()
        self.assertIsNone(update_memory_tool(user_id=self.user_id, agent_id=agent["id"], environ={"AGENT_MEMORY_ENABLED": "false"}))
        self.assertIsNone(update_memory_tool(user_id=self.user_id, agent_id=None, environ={}))
        intruder = update_memory_tool(user_id=self.user_id + 1000, agent_id=agent["id"], environ={}, session_factory=self.sessions)
        with self.assertRaisesRegex(ValueError, "no longer exists"):
            intruder.handler({"action": "append", "text": "x"})
        self.assertEqual(self.client.get("/agents/999999/memory").status_code, 404)
        self.assertEqual(self.client.put("/agents/999999/memory", json={"content": "", "version": 0}).status_code, 404)


if __name__ == "__main__":
    unittest.main()
