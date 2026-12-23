"""Signing in to a service: the flow, token renewal and the servers it adds."""
import os
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete, select
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from backend.approvals.catalog import effective_policy
from backend.models.approval import ToolPolicy
from backend.models.mcp import McpServer
from backend.models.oauth import OAuthConnection
from backend.models.user import Base, User
from backend.oauth import flow

TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")
KEY = {"PHOSON_CREDENTIAL_KEY": "wbB612oAQkMjWv79UsUVdg_ez9k5FHxlylnVTt1zcHs="}
BACK = "http://localhost/integrations/oauth/callback"


class RedirectTests(unittest.TestCase):
    def test_only_https_or_this_computer(self):
        for good in (BACK, "https://phoson.example.com/integrations/oauth/callback"):
            self.assertEqual(flow.check_redirect(good), good)
        for bad in ("http://192.168.1.2/integrations/oauth/callback", "https://example.com/other",
                    BACK + "?next=x", "https://u@example.com/integrations/oauth/callback"):
            with self.subTest(bad=bad), self.assertRaises(flow.OAuthError):
                flow.check_redirect(bad)


@unittest.skipUnless(TEST_DATABASE_URL, "TEST_DATABASE_URL is not configured")
@patch.dict("os.environ", KEY)
class PostgreSQLOAuthTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        url = make_url(TEST_DATABASE_URL)
        if url.drivername == "postgresql":
            url = url.set(drivername="postgresql+psycopg")
        cls.schema = f"phoson_oauth_{os.getpid()}"
        cls.admin_engine = create_engine(url)
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'DROP SCHEMA IF EXISTS "{cls.schema}" CASCADE')
            connection.exec_driver_sql(f'CREATE SCHEMA "{cls.schema}"')
        cls.engine = create_engine(url, connect_args={"options": f"-csearch_path={cls.schema}"})
        from backend.main import app
        from backend.api import oauth as api
        from backend.api.auth import current_user
        from backend.schemas.auth import CurrentUser
        Base.metadata.create_all(cls.engine)
        cls.sessions = sessionmaker(bind=cls.engine, autoflush=False, expire_on_commit=False)
        cls.api, cls.app, cls.current_user, cls.user_schema = api, app, staticmethod(current_user), CurrentUser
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
            for model in (ToolPolicy, McpServer, OAuthConnection, User):
                session.execute(delete(model))
            user = User(display_name="OAuth", email="oauth@example.org", password_hash="x")
            session.add(user)
            session.flush()
            self.user_id = user.id
        self.app.dependency_overrides[self.current_user] = lambda: self.user_schema(
            id=self.user_id, display_name="OAuth", email="oauth@example.org", is_admin=True)
        self.requests = []
        self.patches = [
            patch.object(self.api, "SessionLocal", self.sessions),
            patch.object(self.api, "_discover", lambda target: [{"name": "search", "description": "Search", "input_schema": {}}]),
            patch.object(flow, "_json", self.service),
        ]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in self.patches:
            item.stop()
        self.app.dependency_overrides.pop(self.current_user, None)

    def service(self, method, url, **kwargs):
        """Stands in for the service's authorization server."""
        self.requests.append((url, kwargs.get("data") or kwargs.get("json")))
        if url.endswith("oauth-authorization-server"):
            return {"authorization_endpoint": "https://s.example/authorize", "token_endpoint": "https://s.example/token",
                    "registration_endpoint": "https://s.example/register"}
        if url.endswith("/register"):
            return {"client_id": "registered"}
        grant = kwargs["data"]["grant_type"]
        return {"access_token": f"access-{grant}", "refresh_token": "refresh-2" if grant == "refresh_token" else "refresh-1",
                "expires_in": 3600}

    def start(self, provider="notion", **body):
        return self.client.post(f"/integrations/oauth/{provider}/start", json={"redirect_uri": BACK, **body})

    def connect(self, provider="notion", **body):
        query = parse_qs(urlsplit(self.start(provider, **body).json()["authorize_url"]).query)
        return query, self.client.post("/integrations/oauth/complete", json={"state": query["state"][0], "code": "c"})

    def test_signing_in_adds_the_tools_and_renews_the_token(self):
        query, done = self.connect()
        self.assertEqual((query["client_id"], query["code_challenge_method"]), (["registered"], ["S256"]))
        self.assertEqual(done.status_code, 200, done.text)
        self.assertEqual(done.json()["servers"], [{"name": "notion", "tools": ["search"], "enabled": True}])
        # A state works once.
        self.assertEqual(self.client.post("/integrations/oauth/complete", json={"state": query["state"][0], "code": "c"}).status_code, 400)
        with self.sessions() as session:
            record = session.scalars(select(OAuthConnection)).one()
            self.assertNotIn("access-", record.tokens_encrypted)
            connection_id = record.id
            self.assertEqual(effective_policy("mcp_notion_search", {}), "ask")
        self.assertEqual(flow.access_token(connection_id, session_factory=self.sessions), "access-authorization_code")
        with self.sessions.begin() as session:
            session.get(OAuthConnection, connection_id).expires_at = datetime.now(timezone.utc) + timedelta(seconds=5)
        self.assertEqual(flow.access_token(connection_id, session_factory=self.sessions), "access-refresh_token")
        self.assertEqual(self.requests[-1][1]["refresh_token"], "refresh-1")
        with self.sessions() as session:
            self.assertEqual(flow.unseal(session.get(OAuthConnection, connection_id).tokens_encrypted)["refresh_token"], "refresh-2")
        self.assertEqual(self.client.delete("/integrations/oauth/notion").status_code, 204)
        with self.sessions() as session:
            self.assertEqual(session.scalars(select(McpServer)).all(), [])

    def test_google_needs_your_app_and_takes_the_chosen_products(self):
        self.assertEqual(self.start("google").json()["detail"], "Enter the client ID of your app")
        query, done = self.connect("google", client_id="mine", client_secret="s3cret", servers=["calendar"])
        self.assertEqual((query["access_type"], query["client_id"]), (["offline"], ["mine"]))
        self.assertNotIn("gmail", query["scope"][0])
        self.assertEqual([item["name"] for item in done.json()["servers"]], ["calendar"])
        self.assertEqual(self.requests[-1][1]["client_secret"], "s3cret")
        # The saved app is reused.
        self.assertEqual(self.start("google").status_code, 200)

    def test_a_server_that_does_not_answer_does_not_lose_the_sign_in(self):
        def discover(target):
            if "drive" in target.url:
                raise HTTPException(status_code=422, detail="Unreachable")
            return []

        with patch.object(self.api, "_discover", discover):
            _, done = self.connect("google", client_id="mine", client_secret="s", servers=["calendar", "drive"])
            self.assertEqual(done.status_code, 200, done.text)
            self.assertEqual(([item["name"] for item in done.json()["servers"]], done.json()["failed"]),
                             (["calendar"], ["drive"]))
            _, none = self.connect("google", servers=["drive"])
            self.assertEqual(none.status_code, 422)

    def test_the_resource_goes_with_every_token_request(self):
        _, done = self.connect("clickup")
        self.assertEqual(done.status_code, 200, done.text)
        resource = "https://mcp.clickup.com/mcp"
        self.assertEqual(self.requests[-1][1]["resource"], resource)
        with self.sessions.begin() as session:
            record = session.scalars(select(OAuthConnection)).one()
            record.expires_at = datetime.now(timezone.utc)
            connection_id = record.id
        flow.access_token(connection_id, session_factory=self.sessions)
        self.assertEqual(self.requests[-1][1]["resource"], resource)

    def test_a_sign_in_that_cannot_be_read_back_has_expired(self):
        query = parse_qs(urlsplit(self.start().json()["authorize_url"]).query)
        with self.sessions.begin() as session:
            session.scalars(select(OAuthConnection)).one().pending_encrypted = "damaged"
        done = self.client.post("/integrations/oauth/complete", json={"state": query["state"][0], "code": "c"})
        self.assertEqual(done.status_code, 400, done.text)

    def test_a_server_connected_by_hand_is_not_overwritten(self):
        with self.sessions.begin() as session:
            session.add(McpServer(user_id=self.user_id, name="notion", transport="http", url="https://example.org/mcp", tools=[]))
        self.assertEqual(self.start().status_code, 409)


if __name__ == "__main__":
    unittest.main()
