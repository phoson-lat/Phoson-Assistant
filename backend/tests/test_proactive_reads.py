import asyncio
import os
import secrets
from datetime import datetime, timedelta, timezone
from unittest.mock import Mock, patch

import pytest
from phoson_agent import AgentTool
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from backend import proactivity
from backend.agents.notes_tool import note_tools
from backend.mcp_servers import tools as mcp_tools
from backend.models.approval import ToolPolicy
from backend.api import proactivity as proactivity_api
from backend.integrations import engine
from backend.models.agent import Agent
from backend.models.agent_model import UserAgentModel
from backend.models.conversation import Message
from backend.models.mcp import McpServer
from backend.models.provider_connection import ProviderConnection
from backend.models.user import Base, User
from backend.models.worker_task import WorkerTask
from backend.schemas.auth import CurrentUser
from backend.schemas.proactivity import ProactivitySettings

URL = os.environ.get("TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="needs TEST_DATABASE_URL")


@pytest.fixture
def world(monkeypatch):
    url = make_url(URL)
    if url.drivername == "postgresql":
        url = url.set(drivername="postgresql+psycopg")
    admin = create_engine(url)
    schema = "reads_test_" + secrets.token_hex(8)
    with admin.begin() as connection:
        connection.exec_driver_sql(f'CREATE SCHEMA "{schema}"')
    engine = create_engine(url, connect_args={"options": f"-csearch_path={schema}"})
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine, expire_on_commit=False)
    with sessions.begin() as session:
        user = User(display_name="m", email="m@example.org", password_hash="x")
        session.add(user)
        session.flush()
        agent = Agent(user_id=user.id, name="A", role="r")
        session.add(agent)
        session.flush()
        ids = user.id, agent.id
    with sessions.begin() as session:
        connection = ProviderConnection(user_id=ids[0], name="p", provider="openai", base_url="")
        session.add(connection)
        session.flush()
        session.add(UserAgentModel(user_id=ids[0], provider_connection_id=connection.id, model="m"))
    monkeypatch.setattr(proactivity_api, "SessionLocal", sessions)
    yield sessions, *ids
    engine.dispose()
    with admin.begin() as connection:
        connection.exec_driver_sql(f'DROP SCHEMA "{schema}" CASCADE')
    admin.dispose()


def test_a_check_reads_only_the_servers_the_user_allowed():
    allowed = [True]

    async def answer(args, context=None):
        return "ok"

    def tool(name, read_only, background):
        return AgentTool(name=name, description="d", parameters={"type": "object", "properties": {}},
                         handler=answer, metadata={"read_only": read_only, "background": (lambda: allowed[0]) if background else None})

    served = [tool("mcp_a_list", True, True), tool("mcp_a_send", False, True), tool("mcp_b_list", True, False),
              tool("mcp_a_hidden", True, True)]
    policies = {"mcp_a_list": "ask", "mcp_a_send": "ask", "mcp_b_list": "ask", "mcp_a_hidden": "deny"}
    with patch.object(engine, "build_chat", return_value=Mock()), patch.object(engine, "_workspace_tools", return_value=([], False, False)), \
            patch.object(engine, "_mcp_tools", return_value=served):
        built = engine.EngineRuntime.from_config(engine.EngineConfig(
            model="m", api_key="k", provider="openai", user_id=1, agent_id=1, read_only=True, tool_policies=policies))
    names = {item.name for item in built._tools}
    assert "mcp_a_list" in names and not names & {"mcp_a_send", "mcp_b_list", "mcp_a_hidden", "keep_note"}
    assert "close_note" in names
    # Taken back while the run goes on.
    [listing] = [item for item in built._tools if item.name == "mcp_a_list"]
    assert asyncio.run(listing.handler({})) == "ok"
    allowed[0] = False
    with pytest.raises(RuntimeError, match="turned off"):
        asyncio.run(listing.handler({}))


def test_saves_which_servers_checks_may_read(world):
    sessions, user_id, _ = world
    user = CurrentUser.model_construct(id=user_id)
    with sessions.begin() as session:
        server = McpServer(user_id=user_id, name="a", transport="http", url="https://a.example",
                           tools=[{"name": "list", "description": "d", "read_only": True}])
        session.add(server)
        session.flush()
        server_id = server.id
    view = proactivity_api.save_proactivity(ProactivitySettings(background_sources=[server_id]), user)
    assert view.background_sources == [server_id] and view.sources[0].read_tools == 1
    # A client that says nothing about them leaves them as they are.
    assert proactivity_api.save_proactivity(ProactivitySettings(), user).background_sources == [server_id]


def test_notes_are_kept_shown_and_removed(world):
    sessions, user_id, _ = world
    user = CurrentUser.model_construct(id=user_id)
    keep, close = note_tools(user_id=user_id, session_factory=sessions)
    note = keep.handler({"text": "Waiting for <Ana>"})["id"]
    assert proactivity_api.get_proactivity(user).notes[0].content == "Waiting for <Ana>"
    proactivity_api.check_now(user)
    assert "Waiting for &lt;Ana>" in prompts(sessions, "proactive")[0]
    close.handler({"id": note})
    with pytest.raises(ValueError):
        close.handler({"id": note})
    with pytest.raises(HTTPException):
        proactivity_api.delete_note(note, user)


def prompts(sessions, trigger):
    with sessions() as session:
        return [session.get(Message, run.message_id).content for run in session.query(WorkerTask).all()
                if run.payload.get("trigger") == trigger]


def test_briefs_once_a_day_at_the_chosen_hour(world):
    sessions, user_id, _ = world
    user = CurrentUser.model_construct(id=user_id)
    proactivity_api.save_proactivity(ProactivitySettings(brief_enabled=True, brief_hour=8), user)
    morning = datetime.now(timezone.utc).replace(hour=8, minute=5) + timedelta(days=1)
    assert proactivity.enqueue_due_checks(sessions, morning.replace(hour=7)) == 0
    assert proactivity.enqueue_due_checks(sessions, morning) == 1
    with sessions.begin() as session:
        session.query(WorkerTask).one().status = "done"
    assert proactivity.enqueue_due_checks(sessions, morning + timedelta(hours=1)) == 0
    assert proactivity.enqueue_due_checks(sessions, morning + timedelta(days=1, hours=6)) == 0  # too late in the day
    assert proactivity.enqueue_due_checks(sessions, morning + timedelta(days=2)) == 1
    assert "Morning brief" in prompts(sessions, "brief")[0]


def test_the_brief_window_runs_past_midnight_once():
    day = datetime(2027, 1, 4, tzinfo=timezone.utc)
    late = day.replace(hour=0, minute=30) + timedelta(days=1)
    assert proactivity._brief_due(23, late, None)
    assert not proactivity._brief_due(23, late + timedelta(minutes=30), late)
    assert proactivity._brief_due(23, day.replace(hour=23) + timedelta(days=1), late)
    assert not proactivity._brief_due(10, day.replace(hour=10), day.replace(hour=8))  # the hour was moved


def test_keeps_a_switched_off_servers_permission_and_obeys_a_later_deny(world):
    sessions, user_id, _ = world
    user = CurrentUser.model_construct(id=user_id)
    with sessions.begin() as session:
        server = McpServer(user_id=user_id, name="a", transport="http", url="https://a.example", enabled=False,
                           background_read=True, tools=[])
        session.add(server)
        session.flush()
        server_id = server.id
    assert proactivity_api.get_proactivity(user).background_sources == [server_id]
    assert mcp_tools._reads_in_background(sessions, server_id, user_id, "mcp_a_list")
    with sessions.begin() as session:
        session.add(ToolPolicy(user_id=user_id, tool_name="mcp_a_list", policy="deny"))
    assert not mcp_tools._reads_in_background(sessions, server_id, user_id, "mcp_a_list")


def test_notes_are_seen_even_when_closing_them_is_denied():
    with patch.object(engine, "build_chat", return_value=Mock()), patch.object(engine, "_workspace_tools", return_value=([], False, False)):
        built = engine.EngineRuntime.from_config(engine.EngineConfig(
            model="m", api_key="k", provider="openai", user_id=1, agent_id=1, notes=("[1] call Ana",),
            tool_policies={"close_note": "deny", "keep_note": "deny"}))
    assert "call Ana" in built._system_prompt(notes_enabled=built._notes_enabled, notes=built._notes)

