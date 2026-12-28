"""PostgreSQL integration tests for the tools that change the user's setup."""
import os
import secrets
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from sqlalchemy import create_engine, delete, select
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker
from phoson_agent.permissions import ToolBlockedError

from backend.agents.config_tools import CONFIG_TOOL_NAMES, configuration_tools
from backend.approvals.catalog import CATALOG, effective_policy
from backend.integrations.engine.approval import ApprovalNeeded, PolicyMiddleware
from backend.models.agent import Agent
from backend.models.conversation import Conversation, Message
from backend.models.delegated_task import DelegatedTask
from backend.models.mcp import McpServer
from backend.models.proactivity import Proactivity
from backend.models.user import Base, User
from backend.models.worker_task import WorkerTask
from backend.schemas.delegated_task import DelegatedTaskCreate
from backend.tasks.service import create_delegated_task

TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")


class ReviewSizeTests(unittest.IsolatedAsyncioTestCase):
    async def test_a_change_too_long_to_read_is_refused_instead_of_asked(self):
        policies = PolicyMiddleware({name: "ask" for name in CONFIG_TOOL_NAMES})
        call = SimpleNamespace(tool_name="update_agent", tool_call_id="c", args={"instructions": "x" * 20_000})
        with self.assertRaises(ToolBlockedError):
            await policies.on_before_tool(call)
        call.args = {"instructions": "short"}
        with self.assertRaises(ApprovalNeeded):
            await policies.on_before_tool(call)


class CatalogTests(unittest.TestCase):
    def test_every_change_asks_and_cannot_be_allowed(self):
        for name in CONFIG_TOOL_NAMES:
            self.assertIn(name, CATALOG)
        for name in ("update_task", "update_agent", "update_background_checks", "set_connection_enabled"):
            self.assertEqual(effective_policy(name, "allow"), "ask", name)


@unittest.skipUnless(TEST_DATABASE_URL, "TEST_DATABASE_URL is not configured")
class ConfigurationToolTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        url = make_url(TEST_DATABASE_URL)
        if url.drivername == "postgresql":
            url = url.set(drivername="postgresql+psycopg")
        cls.admin_engine = create_engine(url, pool_pre_ping=True)
        cls.schema = "config_test_" + secrets.token_hex(8)
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'CREATE SCHEMA "{cls.schema}"')
        cls.engine = create_engine(url, pool_pre_ping=True, connect_args={"options": f"-csearch_path={cls.schema}"})
        Base.metadata.create_all(cls.engine)
        cls.sessions = sessionmaker(bind=cls.engine, expire_on_commit=False)

    @classmethod
    def tearDownClass(cls):
        cls.engine.dispose()
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'DROP SCHEMA "{cls.schema}" CASCADE')
        cls.admin_engine.dispose()

    def setUp(self):
        with self.sessions.begin() as session:
            for model in (WorkerTask, DelegatedTask, Message, Conversation, McpServer, Proactivity, Agent, User):
                session.execute(delete(model))
            user = User(display_name="Config test", email=f"{secrets.token_hex(8)}@example.org", password_hash="not-used")
            session.add(user)
            session.flush()
            chat = Conversation(user_id=user.id, title="Chat")
            session.add(chat)
            session.flush()
            task, _, _, _ = create_delegated_task(session, user.id, DelegatedTaskCreate(
                title="Review PRs", instructions="Look at the open ones.", trigger_kind="schedule",
                schedule_cron="0 9 * * *", schedule_timezone="UTC"))
            session.add(McpServer(user_id=user.id, name="linear", transport="http", url="https://mcp.example/s3cret",
                                  tools=[{"name": "list"}]))
            self.user_id, self.chat_id, self.task_id, self.task_chat = user.id, chat.id, task.id, task.conversation_id
        self.tools = self.tools_of(self.chat_id)

    def tools_of(self, conversation_id):
        return {tool.name: tool.handler for tool in configuration_tools(
            user_id=self.user_id, conversation_id=conversation_id, session_factory=self.sessions)}

    def task(self):
        with self.sessions() as session:
            return session.get(DelegatedTask, self.task_id)

    def test_shows_the_setup_without_addresses_or_budget(self):
        view = self.tools["view_setup"]({})
        self.assertEqual(view["tasks"][0]["title"], "Review PRs")
        [linear] = view["connections"]
        self.assertEqual((linear["name"], linear["enabled"], linear["tools"]), ("linear", True, 1))
        self.assertNotIn("s3cret", str(view))
        self.assertNotIn("daily_budget_usd", view["background_checks"])

    def test_edits_a_task_named_by_its_title(self):
        with self.assertRaisesRegex(ValueError, "id and title"):
            self.tools["update_task"]({"task_id": self.task_id, "current_title": "Other", "enabled": False})
        self.tools["update_task"]({"task_id": self.task_id, "current_title": "Review PRs", "title": "Morning review",
                                   "instructions": "Only drafts.", "schedule_cron": "30 8 * * 1-5"})
        task = self.task()
        self.assertEqual((task.title, task.instructions, task.schedule_cron),
                         ("Morning review", "Only drafts.", "30 8 * * 1-5"))
        self.assertEqual((task.next_run_at.hour, task.next_run_at.minute), (8, 30))
        self.tools["update_task"]({"task_id": self.task_id, "current_title": "Morning review", "enabled": False})
        self.assertIsNone(self.task().next_run_at)

    def test_a_task_with_a_waiting_run_is_not_handed_over(self):
        with self.sessions.begin() as session:
            agent = Agent(user_id=self.user_id, name="Support", role="Answers")
            message = Message(conversation_id=self.task_chat, role="user", content="go")
            session.add_all([agent, message])
            session.flush()
            session.add(WorkerTask(conversation_id=self.task_chat, message_id=message.id, status="waiting", attempts=1, payload={}))
            agent_id = agent.id
        with self.assertRaisesRegex(ValueError, "in progress or waiting"):
            self.tools["update_task"]({"task_id": self.task_id, "current_title": "Review PRs",
                                       "agent_id": agent_id, "agent": "Support"})

    def test_a_rejected_change_leaves_nothing_behind(self):
        with self.assertRaisesRegex(ValueError, "Invalid schedule"):
            self.tools["update_task"]({"task_id": self.task_id, "current_title": "Review PRs", "title": "New",
                                       "schedule_cron": "not a cron"})
        self.assertEqual(self.task().title, "Review PRs")

    def test_edits_an_agent_but_not_its_model(self):
        with self.sessions.begin() as session:
            session.add(Agent(user_id=self.user_id, name="Support", role="Answers"))
        support = self.tools["view_setup"]({"agent": "Support"})["agent_id"]
        with self.assertRaisesRegex(ValueError, "id and name"):
            self.tools["update_agent"]({"agent_id": support + 1, "agent": "Support", "instructions": "x"})
        self.tools["update_agent"]({"agent_id": support, "agent": "support", "instructions": "Be brief."})
        self.assertEqual(self.tools["view_setup"]({"agent": "Support"})["instructions"], "Be brief.")
        with self.assertRaisesRegex(ValueError, "model"):
            self.tools["update_agent"]({"agent_id": support, "agent": "Support", "model": "x"})

    def test_changes_background_checks_but_not_the_budget(self):
        self.tools["update_background_checks"]({"enabled": True, "watch": "Failed builds", "start_hour": 9})
        with self.sessions() as session:
            record = session.get(Proactivity, self.user_id)
            self.assertEqual((record.enabled, record.watch, record.start_hour), (True, "Failed builds", 9))
        with self.assertRaisesRegex(ValueError, "at least one"):
            self.tools["update_background_checks"]({"daily_budget_usd": 50})
        with self.assertRaises(ValueError):
            self.tools["update_background_checks"]({"end_hour": 3})

    def test_turns_a_connection_off_and_links_to_connect_one(self):
        [linear] = self.tools["view_setup"]({})["connections"]
        self.tools["set_connection_enabled"]({"connection_id": linear["connection_id"], "name": "linear", "enabled": False})
        with self.sessions() as session:
            self.assertFalse(session.scalar(select(McpServer.enabled)))
        link = self.tools["connect_service"]({"name": "sentry", "url": "https://mcp.sentry.dev/mcp"})["link"]
        self.assertEqual(link, "/integrations?mcp_name=sentry&mcp_url=https%3A%2F%2Fmcp.sentry.dev%2Fmcp")
        for url in ("https://me:pw@host/mcp", "https://host/mcp?token=abc", "https://host/mcp#token=abc",
                    "file:///etc/passwd"):
            with self.assertRaisesRegex(ValueError, "url must"):
                self.tools["connect_service"]({"url": url})

    def test_a_task_conversation_cannot_reach_the_setup(self):
        with self.assertRaisesRegex(ValueError, "cannot see or change"):
            self.tools_of(self.task_chat)["view_setup"]({})


if __name__ == "__main__":
    unittest.main()
