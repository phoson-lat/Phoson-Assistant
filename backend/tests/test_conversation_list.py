import os
import secrets
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from backend.api import conversations, preferences
from backend.models.agent import Agent
from backend.models.conversation import Conversation, Message
from backend.models.proactivity import Proactivity
from backend.models.user import Base, User
from backend.schemas.auth import CurrentUser
from backend.schemas.conversation import MessageCreate
from backend.schemas.user import UserPreferencesPatch
from backend.tasks.service import enqueue_message

URL = os.environ.get("TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="needs TEST_DATABASE_URL")


@pytest.fixture
def world(monkeypatch):
    url = make_url(URL)
    if url.drivername == "postgresql":
        url = url.set(drivername="postgresql+psycopg")
    admin = create_engine(url)
    schema = "list_test_" + secrets.token_hex(8)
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
    monkeypatch.setattr(conversations, "SessionLocal", sessions)
    monkeypatch.setattr(preferences, "SessionLocal", sessions)
    yield sessions, *ids
    engine.dispose()
    with admin.begin() as connection:
        connection.exec_driver_sql(f'DROP SCHEMA "{schema}" CASCADE')
    admin.dispose()


def test_lists_the_users_conversations_with_their_channel(world):
    sessions, user_id, _ = world
    now = datetime.now(timezone.utc)
    with sessions.begin() as session:
        chats = {name: Conversation(user_id=user_id, title=name, channel="telegram" if name == "telegram" else None)
                 for name in ("web", "telegram", "checks", "empty")}
        session.add_all(chats.values())
        session.flush()
        for minutes, name, payload in ((30, "web", None), (20, "telegram", {"channel": "telegram"}), (10, "checks", None)):
            message, _ = enqueue_message(session, chats[name].id, "hi", payload)
            message.created_at = now - timedelta(minutes=minutes)
        session.add(Proactivity(user_id=user_id, conversation_id=chats["checks"].id))
    listed = conversations.list_conversations(CurrentUser.model_construct(id=user_id))
    assert [(item.title, item.channel) for item in listed] == [("checks", "auto"), ("telegram", "telegram"), ("web", "web")]
    assert conversations.list_conversations(CurrentUser.model_construct(id=user_id + 100)) == []


def test_remembers_that_the_time_zone_was_chosen(world):
    _, user_id, _ = world
    user = CurrentUser.model_construct(id=user_id)
    assert preferences.get_preferences(user).timezone_confirmed is False
    preferences.patch_preferences(UserPreferencesPatch(language="es"), user)
    assert preferences.get_preferences(user).timezone_confirmed is False
    device = UserPreferencesPatch(device_timezone="America/Mexico_City")
    assert preferences.patch_preferences(device, user)["timezone"] == "America/Mexico_City"
    assert preferences.patch_preferences(UserPreferencesPatch(timezone="UTC"), user)["timezone_confirmed"] is True
    # A choice stands, even one saved while the device's zone was on its way.
    assert preferences.patch_preferences(device, user)["timezone"] == "UTC"


def test_a_telegram_conversation_takes_no_messages_from_the_web(world):
    sessions, user_id, _ = world
    user = CurrentUser.model_construct(id=user_id)
    with sessions.begin() as session:
        # Only the agent wrote here and the bot has moved on with /new: the conversation remembers.
        chat = Conversation(user_id=user_id, title="Telegram", channel="telegram")
        session.add(chat)
        session.flush()
        session.add(Message(conversation_id=chat.id, role="assistant", content="hi"))
    with pytest.raises(HTTPException) as refused:
        conversations.post_message(chat.id, MessageCreate(content="from the web"), user)
    assert refused.value.status_code == 409
    assert [item.content for item in conversations.list_messages(chat.id, user)] == ["hi"]
    assert conversations.get_conversation(chat.id, user).channel == "telegram"
    with pytest.raises(HTTPException) as unknown:
        conversations.get_conversation(chat.id, CurrentUser.model_construct(id=user_id + 100))
    assert unknown.value.status_code == 404
