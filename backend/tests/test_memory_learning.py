import os
import secrets
from datetime import datetime, timedelta, timezone
from unittest.mock import Mock, patch

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from backend import memory_learning as learning
from backend.integrations import engine
from backend.agents.memory_tool import update_memory_tool
from backend.agents.service import ensure_primary_agent
from backend.api import safety as safety_api
from backend.models.agent import Agent
from backend.models.agent_model import UserAgentModel
from backend.models.conversation import Conversation, Message
from backend.models.provider_connection import ProviderConnection
from backend.models.user import Base, User
from backend.models.worker_task import WorkerTask
from backend.schemas.auth import CurrentUser
from backend.schemas.safety import SafetyUpdate
from backend.tasks.service import enqueue_message

URL = os.environ.get("TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="needs TEST_DATABASE_URL")


@pytest.fixture
def world(monkeypatch):
    url = make_url(URL)
    if url.drivername == "postgresql":
        url = url.set(drivername="postgresql+psycopg")
    admin = create_engine(url)
    schema = "learning_test_" + secrets.token_hex(8)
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
    monkeypatch.setattr(safety_api, "SessionLocal", sessions)
    yield sessions, *ids
    engine.dispose()
    with admin.begin() as connection:
        connection.exec_driver_sql(f'DROP SCHEMA "{schema}" CASCADE')
    admin.dispose()


def say(sessions, user_id, text, reply="ok", payload=None, ago=timedelta(minutes=20)):
    with sessions.begin() as session:
        chat = Conversation(user_id=user_id, title="c")
        session.add(chat)
        session.flush()
        message, run = enqueue_message(session, chat.id, text, payload)
        message.created_at, run.status = datetime.now(timezone.utc) - ago, "done"
        session.add(Message(conversation_id=chat.id, role="assistant", content=reply))


def runs(sessions, trigger):
    with sessions() as session:
        return [(run, session.get(Message, run.message_id).content) for run in session.query(WorkerTask).all()
                if run.payload.get("trigger") == trigger]


def finish(sessions, status="done"):
    with sessions.begin() as session:
        for run in session.query(WorkerTask).filter_by(status="queued"):
            run.status = status


def test_reviews_what_the_user_typed_once_they_are_quiet(world):
    sessions, user_id, _ = world
    say(sessions, user_id, "I moved to <Atlas>", reply="Noted")
    say(sessions, user_id, "from a webhook", payload={"trigger": "webhook"})
    assert learning.enqueue_due(sessions) == 1
    [(run, prompt)] = runs(sessions, learning.REVIEW)
    assert "User: I moved to &lt;Atlas>\nYou: Noted" in prompt and "webhook" not in prompt
    finish(sessions)
    assert learning.enqueue_due(sessions, datetime.now(timezone.utc) + timedelta(hours=1)) == 0  # nothing new


def test_waits_while_the_user_is_writing_and_reads_a_failed_review_again(world):
    sessions, user_id, _ = world
    say(sessions, user_id, "hello", ago=timedelta(minutes=1))
    now = datetime.now(timezone.utc)
    assert learning.enqueue_due(sessions, now) == 0
    soon = now + timedelta(minutes=15)
    assert learning.enqueue_due(sessions, soon) == 1
    finish(sessions, "failed")
    assert learning.enqueue_due(sessions, soon + timedelta(minutes=5)) == 0  # not at once
    assert learning.enqueue_due(sessions, soon + timedelta(minutes=31)) == 1
    assert "hello" in runs(sessions, learning.REVIEW)[-1][1]


def test_tidies_once_a_night_when_memory_changed(world):
    sessions, user_id, _ = world
    night = datetime.now(timezone.utc).replace(hour=4) + timedelta(days=1)
    assert learning.enqueue_due(sessions, night) == 0
    with sessions.begin() as session:
        agent_id = ensure_primary_agent(session, user_id).id
    update_memory_tool(user_id=user_id, agent_id=agent_id, session_factory=sessions).handler({"action": "append", "text": "x"})
    assert learning.enqueue_due(sessions, night) == 1
    finish(sessions)
    assert learning.enqueue_due(sessions, night + timedelta(hours=1)) == 0
    assert len(runs(sessions, learning.TIDY)) == 1


def test_can_be_switched_off(world):
    sessions, user_id, _ = world
    user = CurrentUser.model_construct(id=user_id)
    assert safety_api.get_safety(user).learn is True
    assert safety_api.set_safety(SafetyUpdate(learn=False), user).learn is False
    say(sessions, user_id, "hello")
    assert learning.enqueue_due(sessions) == 0


def test_a_review_run_has_only_the_memory_tools():
    with patch.object(engine, "build_chat", return_value=Mock()), patch.object(engine, "_workspace_tools", return_value=([], False, False)):
        built = engine.EngineRuntime.from_config(engine.EngineConfig(
            model="m", api_key="k", provider="openai", user_id=1, agent_id=1, memory_only=True))
    assert [tool.name for tool in built._tools] == ["update_memory"]


def test_turning_it_off_stops_what_is_queued_or_running(world):
    sessions, user_id, _ = world
    user = CurrentUser.model_construct(id=user_id)
    say(sessions, user_id, "hello")
    assert learning.enqueue_due(sessions) == 1
    safety_api.set_safety(SafetyUpdate(learn=False), user)
    with sessions() as session:
        assert learning.blocked_reason(session, user_id)
    safety_api.set_safety(SafetyUpdate(learn=True), user)
    with sessions.begin() as session:
        session.query(WorkerTask).filter_by(status="queued").one().status = "running"
    safety_api.set_safety(SafetyUpdate(learn=False), user)
    assert runs(sessions, learning.REVIEW)[0][0].status == "cancelling"


def test_keeps_the_window_after_a_failure_and_waits_for_a_reply(world):
    sessions, user_id, _ = world
    now = datetime.now(timezone.utc)
    say(sessions, user_id, "<" * 2000, ago=timedelta(hours=20))
    assert learning.enqueue_due(sessions, now) == 1
    finish(sessions, "failed")
    say(sessions, user_id, "still thinking")
    with sessions.begin() as session:
        session.query(WorkerTask).order_by(WorkerTask.id.desc()).first().status = "running"
    assert learning.enqueue_due(sessions, now + timedelta(days=2)) == 1
    prompt = runs(sessions, learning.REVIEW)[-1][1]
    assert "&lt;&lt;" in prompt and "still thinking" not in prompt


def test_a_tidy_is_retried_when_it_fails_and_its_own_changes_do_not_count(world):
    sessions, user_id, _ = world
    night = datetime.now(timezone.utc).replace(hour=4) + timedelta(days=1)
    with sessions.begin() as session:
        agent_id = ensure_primary_agent(session, user_id).id
    add = {"action": "append", "text": "x"}
    update_memory_tool(user_id=user_id, agent_id=agent_id, session_factory=sessions).handler(add)
    assert learning.enqueue_due(sessions, night) == 1
    finish(sessions, "failed")
    assert learning.enqueue_due(sessions, night + timedelta(days=1)) == 1
    update_memory_tool(user_id=user_id, agent_id=agent_id, session_factory=sessions, author="tidy").handler(add)
    finish(sessions)
    assert learning.enqueue_due(sessions, night + timedelta(days=2)) == 0


def test_a_memory_run_leaves_out_a_tool_that_needs_approval():
    with patch.object(engine, "build_chat", return_value=Mock()), patch.object(engine, "_workspace_tools", return_value=([], False, False)):
        built = engine.EngineRuntime.from_config(engine.EngineConfig(
            model="m", api_key="k", provider="openai", user_id=1, agent_id=1, memory_only=True,
            tool_policies={"update_memory": "ask"}))
    assert [tool.name for tool in built._tools] == []
