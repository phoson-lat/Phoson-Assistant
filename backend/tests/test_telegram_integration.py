"""PostgreSQL integration tests for connecting a Telegram bot and linking a chat."""
import os
import secrets
import unittest
from datetime import UTC, datetime, timedelta
from unittest.mock import patch
from urllib.parse import urlsplit

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from backend.models.telegram import TelegramBot
from backend.models.user import Base, User
from backend.telegram.client import TelegramError
from backend.telegram import linking

TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")
KEY = {"PHOSON_CREDENTIAL_KEY": "wbB612oAQkMjWv79UsUVdg_ez9k5FHxlylnVTt1zcHs="}
TOKEN = "123456789:AAH" + "x" * 32
OTHER_TOKEN = "987654321:BBH" + "y" * 32


class FakeApi:
    """Stands in for BotApi: answers getMe per token and records what is sent."""
    bots = {TOKEN: {"id": 111, "is_bot": True, "username": "phoson_test_bot", "first_name": "Phoson"},
            OTHER_TOKEN: {"id": 222, "is_bot": True, "username": "other_bot", "first_name": "Other"}}
    sent: list = []
    updates: list = []

    def __init__(self, token):
        self.token = token

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        pass

    def close(self):
        pass

    def get_me(self):
        if self.token not in self.bots:
            raise TelegramError(401, "Unauthorized")
        return self.bots[self.token]

    def delete_webhook(self):
        pass

    def get_updates(self, offset, timeout=25):
        return [update for update in self.updates if update["update_id"] >= offset]

    def send_message(self, chat_id, text, reply_markup=None):
        self.sent.append((chat_id, text))


@unittest.skipUnless(TEST_DATABASE_URL, "TEST_DATABASE_URL is not configured")
@patch.dict("os.environ", KEY)
class PostgreSQLTelegramTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        url = make_url(TEST_DATABASE_URL)
        if url.drivername == "postgresql":
            url = url.set(drivername="postgresql+psycopg")
        cls.admin_engine = create_engine(url, pool_pre_ping=True)
        cls.schema = "telegram_test_" + secrets.token_hex(8)
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'CREATE SCHEMA "{cls.schema}"')
        from backend.main import app
        from backend.api import telegram as telegram_api
        from backend.api.auth import current_user
        from backend.schemas.auth import CurrentUser
        cls.engine = create_engine(url, pool_pre_ping=True, connect_args={"options": f"-csearch_path={cls.schema}"})
        Base.metadata.create_all(cls.engine)
        cls.sessions = sessionmaker(bind=cls.engine, expire_on_commit=False)
        cls.module, cls.app, cls.current_user, cls.user_schema = telegram_api, app, staticmethod(current_user), CurrentUser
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
            session.execute(delete(TelegramBot))
            session.execute(delete(User))
            users = [User(display_name=name, email=f"{secrets.token_hex(6)}@example.org", password_hash="x") for name in ("Owner", "Other")]
            session.add_all(users)
            session.flush()
            self.user_id, self.other_id = users[0].id, users[1].id
        self.act_as(self.user_id)
        self.addCleanup(self.app.dependency_overrides.pop, self.current_user, None)
        FakeApi.sent, FakeApi.updates = [], []
        patches = [patch.object(self.module, "SessionLocal", self.sessions), patch.object(self.module, "bot_api", FakeApi)]
        for item in patches:
            item.start()
            self.addCleanup(item.stop)

    def act_as(self, user_id):
        self.app.dependency_overrides[self.current_user] = lambda: self.user_schema(
            id=user_id, display_name="User", email="telegram@example.org", is_admin=True)

    def test_connecting_checks_the_token_and_keeps_it_encrypted(self):
        self.assertEqual(self.client.get("/telegram").json(), {"bot": None, "chat": None, "listening": False})
        self.assertEqual(self.client.put("/telegram/bot", json={"token": "nope"}).status_code, 422)
        self.assertEqual(self.client.put("/telegram/bot", json={"token": "555555555:CCH" + "z" * 32}).status_code, 400)
        connected = self.client.put("/telegram/bot", json={"token": TOKEN})
        self.assertEqual(connected.status_code, 200, connected.text)
        self.assertEqual(connected.json()["bot"], {"username": "phoson_test_bot", "name": "Phoson", "url": "https://t.me/phoson_test_bot"})
        self.assertNotIn(TOKEN, connected.text)
        with self.sessions() as session:
            stored = session.query(TelegramBot).one()
            self.assertNotIn(TOKEN, stored.token_encrypted)
        # Another account cannot take the same bot.
        self.act_as(self.other_id)
        self.assertEqual(self.client.put("/telegram/bot", json={"token": TOKEN}).status_code, 409)

    def test_linking_a_chat_through_the_listener(self):
        from backend.telegram.listener import BotListener
        self.assertEqual(self.client.post("/telegram/link").status_code, 404)
        self.client.put("/telegram/bot", json={"token": TOKEN})
        link = self.client.post("/telegram/link").json()
        parts = urlsplit(link["url"])
        self.assertEqual((parts.netloc, parts.path), ("t.me", "/phoson_test_bot"))
        code = parts.query.removeprefix("start=")

        FakeApi.updates = [
            {"update_id": 10, "message": {"chat": {"id": 7, "type": "private"}, "from": {"id": 7, "first_name": "Eve"}, "text": "hi"}},
            {"update_id": 11, "message": {"chat": {"id": 42, "type": "private"}, "from": {"id": 42, "first_name": "Ada"}, "text": f"/start {code}"}},
        ]
        with self.sessions() as session:
            row_id = session.query(TelegramBot.id).scalar()
        listener = BotListener(row_id, api_factory=FakeApi, sessions=self.sessions)
        self.assertTrue(listener.poll_once(timeout=0))
        self.assertEqual(FakeApi.sent, [(7, linking.PRIVATE_BOT), (42, linking.LINKED)])
        status = self.client.get("/telegram").json()
        self.assertEqual(status["chat"]["name"], "Ada")
        self.assertTrue(status["listening"])
        # The offset moved past both updates: polling again handles nothing twice.
        FakeApi.sent = []
        self.assertTrue(listener.poll_once(timeout=0))
        self.assertEqual(FakeApi.sent, [])

        self.assertIsNone(self.client.delete("/telegram/link").json()["chat"])
        self.assertEqual(self.client.delete("/telegram").status_code, 204)
        self.assertFalse(listener.poll_once(timeout=0))

    def test_switching_bots_drops_the_old_link(self):
        self.client.put("/telegram/bot", json={"token": TOKEN})
        with self.sessions.begin() as session:
            bot = session.query(TelegramBot).one()
            bot.chat_id, bot.chat_name, bot.linked_at = 42, "Ada", datetime.now(UTC)
            bot.polled_at = datetime.now(UTC) - timedelta(minutes=5)
        self.assertFalse(self.client.get("/telegram").json()["listening"])
        self.assertIsNotNone(self.client.put("/telegram/bot", json={"token": TOKEN}).json()["chat"])
        switched = self.client.put("/telegram/bot", json={"token": OTHER_TOKEN}).json()
        self.assertEqual(switched["bot"]["username"], "other_bot")
        self.assertIsNone(switched["chat"])


if __name__ == "__main__":
    unittest.main()
