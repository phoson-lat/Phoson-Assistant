import os
import secrets

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from backend.agents import memory
from backend.agents.memory_tool import read_memory_tool, update_memory_tool
from backend.api import agents
from backend.models.agent import Agent
from backend.models.user import Base, User
from backend.schemas.agent import MemoryTopicUpdate
from backend.schemas.auth import CurrentUser

URL = os.environ.get("TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="needs TEST_DATABASE_URL")


@pytest.fixture
def world(monkeypatch):
    url = make_url(URL)
    if url.drivername == "postgresql":
        url = url.set(drivername="postgresql+psycopg")
    admin = create_engine(url)
    schema = "memory_test_" + secrets.token_hex(8)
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
    monkeypatch.setattr(agents, "SessionLocal", sessions)
    yield sessions, *ids
    engine.dispose()
    with admin.begin() as connection:
        connection.exec_driver_sql(f'DROP SCHEMA "{schema}" CASCADE')
    admin.dispose()


def test_the_agent_keeps_topics_and_opens_them(world):
    sessions, user_id, agent_id = world
    update = update_memory_tool(user_id=user_id, agent_id=agent_id, session_factory=sessions).handler
    update({"action": "append", "text": "Likes short answers."})
    update({"action": "append", "text": "Uses pnpm.", "topic": "Project  Atlas"})
    update({"action": "append", "text": "Ships Fridays.", "topic": "project atlas"})
    read = read_memory_tool(user_id=user_id, agent_id=agent_id, session_factory=sessions).handler
    assert read({"topic": "PROJECT ATLAS"}).endswith("Uses pnpm.\n\nShips Fridays.")
    with pytest.raises(ValueError, match="Project Atlas"):
        read({"topic": "nothing"})
    with sessions() as session:
        assert memory.read_memory(session, agent_id).content == "Likes short answers."
        assert [item.name for item in memory.topics(session, agent_id)] == ["Project Atlas"]
    with pytest.raises(ValueError):
        read_memory_tool(user_id=user_id + 1, agent_id=agent_id, session_factory=sessions).handler({"topic": "Project Atlas"})


def test_changes_are_recorded_and_undone_in_order(world):
    sessions, user_id, agent_id = world
    user = CurrentUser.model_construct(id=user_id)
    update = update_memory_tool(user_id=user_id, agent_id=agent_id, session_factory=sessions).handler
    update({"action": "append", "text": "one", "topic": "T"})
    update({"action": "rewrite", "text": "", "topic": "T"})
    deletion, creation = agents.get_memory_history(agent_id, user)
    assert (deletion.before, deletion.after, deletion.author) == ("one", "", "agent")
    with pytest.raises(HTTPException) as refused:
        agents.undo_memory_change(agent_id, creation.id, user)
    assert refused.value.status_code == 409
    agents.undo_memory_change(agent_id, deletion.id, user)
    assert [item.content for item in agents.get_memory_topics(agent_id, user)] == ["one"]
    with pytest.raises(HTTPException) as hidden:
        agents.get_memory_history(agent_id, CurrentUser.model_construct(id=user_id + 1))
    assert hidden.value.status_code == 404


def test_the_user_edits_topics_without_overwriting_newer_ones(world):
    sessions, user_id, agent_id = world
    user = CurrentUser.model_construct(id=user_id)
    [topic] = agents.put_memory_topic(agent_id, MemoryTopicUpdate(name="People", content="Ana", version=0), user)
    with pytest.raises(HTTPException) as stale:
        agents.put_memory_topic(agent_id, MemoryTopicUpdate(name="people", content="x", version=0), user)
    assert stale.value.status_code == 409
    assert agents.put_memory_topic(agent_id, MemoryTopicUpdate(name="People", content="", version=topic.version), user) == []
    # A topic made again does not take the deleted one's version, so the old edit is still refused.
    [again] = agents.put_memory_topic(agent_id, MemoryTopicUpdate(name="People", content="Bea", version=0), user)
    assert again.version != topic.version
    with pytest.raises(HTTPException) as old:
        agents.put_memory_topic(agent_id, MemoryTopicUpdate(name="People", content="x", version=topic.version), user)
    assert old.value.status_code == 409


def test_only_the_latest_changes_are_kept(world, monkeypatch):
    sessions, user_id, agent_id = world
    monkeypatch.setattr(memory, "KEEP_REVISIONS", 3)
    update = update_memory_tool(user_id=user_id, agent_id=agent_id, session_factory=sessions).handler
    for n in range(5):
        update({"action": "append", "text": str(n)})
    assert len(agents.get_memory_history(agent_id, CurrentUser.model_construct(id=user_id))) == 3
