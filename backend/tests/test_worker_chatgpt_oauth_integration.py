"""Focused PostgreSQL integration coverage for ChatGPT OAuth refresh locking."""
import concurrent.futures
import json
import os
import secrets
import unittest
from unittest.mock import patch

from cryptography.fernet import Fernet
from sqlalchemy import create_engine, select
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from backend.models.user import Base, User
from backend.models.conversation import Conversation, Message
from backend.models.worker_task import WorkerTask
from backend.models.provider_connection import ProviderConnection
from backend.models.agent_model import UserAgentModel

TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")


@unittest.skipUnless(TEST_DATABASE_URL, "TEST_DATABASE_URL is not configured")
class PostgreSQLChatGPTOAuthWorkerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        url = make_url(TEST_DATABASE_URL)
        if url.drivername == "postgresql":
            url = url.set(drivername="postgresql+psycopg")
        cls.admin = create_engine(url, pool_pre_ping=True)
        cls.schema = "oauth_worker_" + secrets.token_hex(8)
        with cls.admin.begin() as conn:
            conn.exec_driver_sql(f'CREATE SCHEMA "{cls.schema}"')
        cls.engine = create_engine(url, pool_pre_ping=True, connect_args={"options": f"-csearch_path={cls.schema}"})
        Base.metadata.create_all(cls.engine)
        cls.sessions = sessionmaker(bind=cls.engine, expire_on_commit=False)

    @classmethod
    def tearDownClass(cls):
        cls.engine.dispose()
        with cls.admin.begin() as conn:
            conn.exec_driver_sql(f'DROP SCHEMA "{cls.schema}" CASCADE')
        cls.admin.dispose()

    def setUp(self):
        with self.sessions.begin() as session:
            session.query(WorkerTask).delete()
            session.query(Message).delete()
            session.query(Conversation).delete()
            session.query(UserAgentModel).delete()
            session.query(ProviderConnection).delete()
            session.query(User).delete()
            user = User(display_name="OAuth test", email=f"{secrets.token_hex(8)}@example.org", password_hash="unused")
            session.add(user)
            session.flush()
            connection = ProviderConnection(user_id=user.id, name="ChatGPT", provider="chatgpt",
                base_url="https://chatgpt.com/backend-api/codex", encrypted_api_key="pending")
            session.add(connection)
            session.flush()
            session.add(UserAgentModel(user_id=user.id, provider_connection_id=connection.id, model="gpt-test"))
            conversation = Conversation(user_id=user.id, title="OAuth")
            session.add(conversation)
            session.flush()
            message = Message(conversation_id=conversation.id, role="user", content="hello")
            session.add(message)
            session.flush()
            task = WorkerTask(conversation_id=conversation.id, message_id=message.id, status="running", attempts=1,
                        claim_token="oauth-test")
            session.add(task)
            session.flush()
            self.task_id, self.connection_id = task.id, connection.id
        self.key = Fernet.generate_key()
        expired = {"auth_mode": "chatgpt", "tokens": {"access_token": "expired", "refresh_token": "old-refresh", "account_id": "acct-42"}, "last_refresh": "2000-01-01T00:00:00Z"}
        with self.sessions.begin() as session:
            session.get(ProviderConnection, self.connection_id).encrypted_api_key = Fernet(self.key).encrypt(json.dumps(expired).encode()).decode()

    def test_expired_oauth_refresh_persists_rotation_and_preserves_account_id(self):
        from backend import worker
        from phoson_llm.auth.chatgpt import ChatGPTTokens
        calls = []
        async def refresh(token):
            calls.append(token)
            return ChatGPTTokens(access_token="fresh", refresh_token="rotated", last_refresh=9999999999)
        with patch.object(worker, "SessionLocal", self.sessions), patch("backend.integrations.chatgpt_credentials.SessionLocal", self.sessions), patch.dict(os.environ, {"PHOSON_CREDENTIAL_KEY": self.key.decode()}), patch(
            "phoson_llm.auth.chatgpt.refresh_tokens", side_effect=refresh):
            config = worker._task_engine_config(self.task_id, "oauth-test")
        self.assertEqual((config.api_key, config.account_id, calls), ("fresh", "acct-42", ["old-refresh"]))
        with self.sessions() as session:
            stored = json.loads(Fernet(self.key).decrypt(session.get(ProviderConnection, self.connection_id).encrypted_api_key.encode()))
        tokens = ChatGPTTokens.from_auth_json(stored)
        self.assertEqual((tokens.access_token, tokens.refresh_token, tokens.account_id), ("fresh", "rotated", "acct-42"))

    def test_concurrent_expired_loaders_refresh_only_once(self):
        from backend import worker
        from phoson_llm.auth.chatgpt import ChatGPTTokens
        calls = []
        async def refresh(token):
            calls.append(token)
            import time
            time.sleep(0.15)
            return ChatGPTTokens(access_token="fresh-concurrent", refresh_token="rotated-concurrent", last_refresh=9999999999)
        with patch.object(worker, "SessionLocal", self.sessions), patch("backend.integrations.chatgpt_credentials.SessionLocal", self.sessions), patch.dict(os.environ, {"PHOSON_CREDENTIAL_KEY": self.key.decode()}), patch(
            "phoson_llm.auth.chatgpt.refresh_tokens", side_effect=refresh):
            with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                configs = list(pool.map(lambda _: worker._task_engine_config(self.task_id, "oauth-test"), range(2)))
        self.assertEqual(calls, ["old-refresh"])
        self.assertEqual([config.api_key for config in configs], ["fresh-concurrent"] * 2)
