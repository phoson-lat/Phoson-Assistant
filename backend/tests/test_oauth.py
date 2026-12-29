"""Signing in to a service: the flow, token renewal and the servers it adds."""
import ipaddress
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
from backend.mcp_servers import icons
from backend.models.approval import ToolPolicy
from backend.models.mcp import McpServer
from backend.models.oauth import OAuthConnection
from backend.models.user import Base, User
from backend.oauth import discovery, flow
from backend.oauth.providers import PROVIDERS

TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")
KEY = {"PHOSON_CREDENTIAL_KEY": "wbB612oAQkMjWv79UsUVdg_ez9k5FHxlylnVTt1zcHs="}
BACK = "http://localhost/integrations/oauth/callback"


SERVER = "https://dok.example.com/api/mcp"


class DiscoveryTests(unittest.TestCase):
    """What a server says about signing in to it is not trusted."""

    def setUp(self):
        self.documents = {
            "https://dok.example.com/.well-known/oauth-protected-resource/api/mcp": {
                "resource": SERVER, "authorization_servers": ["https://dok.example.com/api/auth"]},
            "https://dok.example.com/.well-known/oauth-authorization-server/api/auth": {
                "authorization_endpoint": "https://dok.example.com/authorize", "token_endpoint": "https://dok.example.com/token",
                "registration_endpoint": "https://dok.example.com/register", "code_challenge_methods_supported": ["S256"],
                "scopes_supported": ["offline_access"]},
        }
        self.challenge = {}
        self.private = set()
        for item in (
                patch.object(discovery, "_addresses", lambda host: [ipaddress.ip_address(
                    "10.0.0.5" if host in self.private else "93.184.216.34")]),
                patch.object(discovery, "_challenge", lambda url, transport: self.challenge),
                patch.object(discovery, "_document", self.document)):
            item.start()
            self.addCleanup(item.stop)

    def document(self, url, server_url):
        discovery.check_endpoint(url, server_url)
        return self.documents.get(url)

    def test_finds_the_sign_in_through_the_resource_metadata(self):
        found = discovery.discover(SERVER, "http")
        self.assertEqual((found.token_url, found.resource, found.scopes),
                         ("https://dok.example.com/token", SERVER, ("offline_access",)))

    def test_a_server_may_be_its_own_authorization_server(self):
        self.documents = {"https://dok.example.com/.well-known/oauth-authorization-server": self.documents[
            "https://dok.example.com/.well-known/oauth-authorization-server/api/auth"]}
        self.assertEqual(discovery.discover(SERVER, "http").resource, SERVER)

    def test_refuses_what_a_server_must_not_name(self):
        metadata = "https://dok.example.com/.well-known/oauth-authorization-server/api/auth"
        resource = "https://dok.example.com/.well-known/oauth-protected-resource/api/mcp"
        cases = [
            (metadata, {"token_endpoint": "http://dok.example.com/token"}, "https"),
            (metadata, {"authorization_endpoint": "javascript:alert(1)"}, "https"),
            (metadata, {"code_challenge_methods_supported": ["plain"]}, "PKCE"),
            (metadata, {"registration_endpoint": ""}, "register"),
            (resource, {"resource": "https://mcp.notion.com/mcp"}, "different address"),
            (resource, {"resource": "https://dok.example.com/api/mcp-other"}, "different address"),
            (resource, {"resource": "https://[bad"}, "not valid"),
            (metadata, {"code_challenge_methods_supported": 5}, "not valid"),
        ]
        for url, change, message in cases:
            with self.subTest(change=change):
                kept = self.documents[url]
                self.documents[url] = kept | change
                with self.assertRaisesRegex(flow.OAuthError, message):
                    discovery.discover(SERVER, "http")
                self.documents[url] = kept

    def test_a_public_server_cannot_point_inside(self):
        metadata = "https://dok.example.com/.well-known/oauth-authorization-server/api/auth"
        self.documents[metadata] = self.documents[metadata] | {"token_endpoint": "https://db.internal/token"}
        self.private = {"db.internal"}
        with self.assertRaisesRegex(flow.OAuthError, "private"):
            discovery.discover(SERVER, "http")
        # A server of one's own network may.
        self.private = {"db.internal", "dok.example.com"}
        self.assertEqual(discovery.discover(SERVER, "http").token_url, "https://db.internal/token")


class GoogleProductTests(unittest.TestCase):
    def test_no_product_uses_the_variant_that_sends_or_shares(self):
        servers = PROVIDERS["google"].servers
        self.assertEqual(len(servers), 10)
        for server in servers:
            self.assertTrue(server.scopes, server.name)
            self.assertFalse(any(scope.endswith(("gmail.send", "/auth/drive")) for scope in server.scopes))
            if server.name not in ("contacts", "classroom"):
                self.assertEqual(server.url, f"https://{server.name}mcp.googleapis.com/mcp/v1self")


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
            patch.object(icons, "find", lambda url: None),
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

    def test_reconnecting_moves_a_server_to_the_current_address(self):
        self.connect("google", client_id="mine", client_secret="s", servers=["calendar"])
        with self.sessions.begin() as session:
            session.scalars(select(McpServer)).one().url = "https://calendarmcp.googleapis.com/mcp/v1"
        self.connect("google", servers=["calendar"])
        with self.sessions() as session:
            self.assertEqual(session.scalars(select(McpServer)).one().url, "https://calendarmcp.googleapis.com/mcp/v1self")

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

    def test_a_server_of_your_own_is_signed_in_to_and_managed_like_any_other(self):
        from backend.api import mcp as servers
        found = discovery.SignIn("https://dok.example.com/authorize", "https://dok.example.com/token",
                                 "https://dok.example.com/register", SERVER, ("offline_access",))
        body = {"name": "dokploy", "url": SERVER, "redirect_uri": BACK}
        with patch.object(servers, "SessionLocal", self.sessions), \
                patch.object(discovery, "discover", lambda url, transport: found), \
                patch.object(discovery, "check_endpoint", lambda url, server: url):
            started = self.client.post("/integrations/oauth/mcp/start", json=body)
            self.assertEqual(started.status_code, 200, started.text)
            query = parse_qs(urlsplit(started.json()["authorize_url"]).query)
            self.assertEqual((query["resource"], query["scope"]), ([SERVER], ["offline_access"]))
            done = self.client.post("/integrations/oauth/complete", json={"state": query["state"][0], "code": "c"})
            self.assertEqual(done.status_code, 200, done.text)
            self.assertEqual(done.json()["provider"], "mcp:dokploy")
            self.assertEqual(self.requests[-1][1]["resource"], SERVER)
            # It is listed with the servers added by hand, not with the integrations.
            [server] = self.client.get("/mcp/servers").json()
            self.assertEqual((server["signed_in"], server["integration"], server["url"]), (True, False, SERVER))
            self.assertEqual(self.client.get("/integrations/oauth").json(), [])
            with self.sessions.begin() as session:
                record = session.scalars(select(OAuthConnection)).one()
                record.expires_at = datetime.now(timezone.utc)
                connection_id = record.id
            flow.access_token(connection_id, session_factory=self.sessions)
            self.assertEqual(self.requests[-1][1]["resource"], SERVER)
            # Signing in again is for the same address only.
            with self.sessions.begin() as session:
                session.add_all(ToolPolicy(user_id=self.user_id, tool_name=f"mcp_dokploy_{tool}", policy=policy)
                                for tool, policy in (("search", "allow"), ("delete", "deny")))
            again = self.client.post("/integrations/oauth/mcp/start", json=body)
            self.assertEqual(again.status_code, 200)
            state = parse_qs(urlsplit(again.json()["authorize_url"]).query)["state"][0]
            self.client.post("/integrations/oauth/complete", json={"state": state, "code": "c"})
            # A new row, so a run still holding the old one can no longer call it.
            [renewed] = self.client.get("/mcp/servers").json()
            self.assertNotEqual(renewed["id"], server["id"])
            server = renewed
            # A new sign-in asks again for what was allowed; a refusal stays.
            with self.sessions() as session:
                self.assertEqual([item.policy for item in session.scalars(select(ToolPolicy))], ["deny"])
            other = self.client.post("/integrations/oauth/mcp/start", json=body | {"url": "https://other.example.com/mcp"})
            self.assertEqual(other.status_code, 409)
            self.assertEqual(self.client.delete(f"/mcp/servers/{server['id']}").status_code, 204)
        with self.sessions() as session:
            self.assertEqual((session.scalars(select(McpServer)).all(), session.scalars(select(OAuthConnection)).all()), ([], []))

    def test_a_server_that_asks_to_sign_in_says_so(self):
        from backend.api import mcp as servers
        from backend.mcp_servers import client

        async def refused(target):
            raise client.McpError("The server answered HTTP 401 (check the token)", 401)

        with patch.object(servers, "SessionLocal", self.sessions), patch.object(client, "list_tools", refused):
            body = {"name": "dokploy", "url": SERVER}
            self.assertEqual(self.client.post("/mcp/servers", json=body).status_code, 428)
            # With a token given, it is the token that is wrong.
            self.assertEqual(self.client.post("/mcp/servers", json=body | {"token": "x"}).status_code, 422)

    def test_a_server_connected_by_hand_is_not_overwritten(self):
        with self.sessions.begin() as session:
            session.add(McpServer(user_id=self.user_id, name="notion", transport="http", url="https://example.org/mcp", tools=[]))
        self.assertEqual(self.start().status_code, 409)


if __name__ == "__main__":
    unittest.main()
