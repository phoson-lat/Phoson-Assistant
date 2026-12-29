"""Connecting MCP servers over HTTP, SSE and stdio, against real MCP servers."""
import asyncio
import os
import secrets
import shlex
import socket
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import uvicorn
from fastapi.testclient import TestClient
from mcp.server.fastmcp import FastMCP
from sqlalchemy import create_engine, delete, select
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from backend.approvals.catalog import effective_policy, user_policies
from backend.integrations.engine.approval import PolicyMiddleware
from backend.mcp_servers import icons
from backend.mcp_servers import client as mcp_client
from backend.mcp_servers.tools import mcp_tools, parameters, tool_name
from backend.models.approval import Approval, ToolPolicy
from backend.models.conversation import Conversation
from backend.models.mcp import McpServer
from backend.models.conversation import Message
from backend.models.user import Base, User
from backend.models.worker_task import WorkerTask

TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")
KEY = {"PHOSON_CREDENTIAL_KEY": "wbB612oAQkMjWv79UsUVdg_ez9k5FHxlylnVTt1zcHs="}
TOKEN = "secret-token"


class NameAndPolicyTests(unittest.TestCase):
    def test_names_fit_what_providers_accept(self):
        self.assertEqual(tool_name("linear", "create_issue"), "mcp_linear_create_issue")
        self.assertRegex(tool_name("linear", "create.issue"), r"^mcp_linear_create_issue_[0-9a-f]{6}$")
        long = tool_name("linear", "x" * 100)
        self.assertEqual(len(long), 64)
        self.assertNotEqual(long, tool_name("linear", "x" * 99))

    def test_regular_expressions_are_not_sent_to_the_model(self):
        bad = r"^[a-zA-Z0-9@#%^&()_+\-=[\]{}|;:,.<>?~`]$"
        cleaned = parameters({"type": "object", "properties": {
            "password": {"type": "string", "pattern": bad},
            # A property that happens to be called pattern stays.
            "pattern": {"type": "string", "default": "a"},
            "tags": {"type": "array", "items": {"anyOf": [{"type": "string", "pattern": bad}]}},
            "env": {"type": "object", "patternProperties": {"^X": {}}, "additionalProperties": False},
        }})
        self.assertEqual(cleaned["properties"], {
            "password": {"type": "string"}, "pattern": {"type": "string", "default": "a"},
            "tags": {"type": "array", "items": {"anyOf": [{"type": "string"}]}}, "env": {"type": "object"}})

    def test_a_malformed_schema_is_tidied(self):
        cleaned = parameters({"type": "array", "required": [{}, "a", "missing"], "properties": {"a": {}}})
        self.assertEqual(cleaned, {"type": "object", "properties": {"a": {}}, "required": ["a"]})

    def test_connected_tools_ask_unless_the_user_allows_them(self):
        self.assertEqual(effective_policy("mcp_linear_create_issue", None), "ask")
        self.assertEqual(effective_policy("mcp_linear_create_issue", "allow"), "allow")
        self.assertEqual(PolicyMiddleware({}).policy("mcp_linear_create_issue"), "ask")
        self.assertEqual(PolicyMiddleware({}).policy("bash"), "allow")

    def test_metadata_addresses_and_urls_with_credentials_are_refused(self):
        for url in ("ftp://x", "https://user:pw@host/mcp", "not a url", "http://[", "http://host:99999/mcp"):
            with self.subTest(url=url), self.assertRaises(mcp_client.McpError):
                mcp_client.check_url(url)
        self.assertEqual(mcp_client.check_url("http://host.docker.internal:3000/mcp"), "http://host.docker.internal:3000/mcp")


class DestinationTests(unittest.TestCase):
    def check(self, url, with_secrets=False):
        asyncio.run(mcp_client.check_destination(url, with_secrets=with_secrets))

    def test_metadata_is_refused_however_it_is_spelled(self):
        for url in ("http://169.254.169.254/mcp", "http://2852039166/mcp", "http://0xa9fea9fe/mcp", "http://0.0.0.0/mcp",
                    "http://[::ffff:169.254.169.254]/mcp"):
            with self.subTest(url=url), self.assertRaises(mcp_client.McpError):
                self.check(url)

    def test_a_token_needs_https_outside_private_networks(self):
        with self.assertRaisesRegex(mcp_client.McpError, "https"):
            self.check("http://8.8.8.8/mcp", with_secrets=True)
        for url, with_secrets in (("https://8.8.8.8/mcp", True), ("http://8.8.8.8/mcp", False),
                                  ("http://10.0.0.5/mcp", True), ("http://127.0.0.1/mcp", True)):
            with self.subTest(url=url, with_secrets=with_secrets):
                self.check(url, with_secrets)


def _serve(app) -> tuple[uvicorn.Server, str]:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error", lifespan="on",
                                           timeout_graceful_shutdown=1))
    threading.Thread(target=server.run, daemon=True).start()
    for _ in range(100):
        if server.started:
            break
        time.sleep(0.05)
    return server, f"http://127.0.0.1:{port}"


# A stdio server, as a package run by npx or uvx would be.
STDIO_SERVER = """
import os
from mcp.server.fastmcp import FastMCP

service = FastMCP("stdio-test")

@service.tool()
def greet(name: str) -> str:
    \"\"\"Greet someone.\"\"\"
    return f"{os.environ['GREETING']} {name}; key={'PHOSON_CREDENTIAL_KEY' in os.environ}"

if "GREETING" not in os.environ:
    raise SystemExit("GREETING is not set")
service.run()
"""


def _server(transport: str) -> tuple[uvicorn.Server, str]:
    """A real MCP server with one tool, which wants a bearer token."""
    service = FastMCP("test", stateless_http=True)

    @service.tool()
    def add(a: int, b: int) -> str:
        """Add two numbers."""
        return f"sum is {a + b}"

    inner = service.sse_app() if transport == "sse" else service.streamable_http_app()

    async def app(scope, receive, send):
        if scope["type"] == "http" and dict(scope["headers"]).get(b"authorization") != f"Bearer {TOKEN}".encode():
            await send({"type": "http.response.start", "status": 401, "headers": []})
            await send({"type": "http.response.body", "body": b"no"})
            return
        await inner(scope, receive, send)

    server, base = _serve(app)
    return server, f"{base}/{'sse' if transport == 'sse' else 'mcp'}"


@unittest.skipUnless(TEST_DATABASE_URL, "TEST_DATABASE_URL is not configured")
@patch.dict("os.environ", KEY)
class PostgreSQLMcpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        url = make_url(TEST_DATABASE_URL)
        if url.drivername == "postgresql":
            url = url.set(drivername="postgresql+psycopg")
        cls.admin_engine = create_engine(url)
        cls.schema = "mcp_test_" + secrets.token_hex(8)
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'CREATE SCHEMA "{cls.schema}"')
        from backend.main import app
        cls.engine = create_engine(url, connect_args={"options": f"-csearch_path={cls.schema}"})
        Base.metadata.create_all(cls.engine)
        cls.sessions = sessionmaker(bind=cls.engine, expire_on_commit=False)
        from backend.api import approvals, mcp
        from backend.api.auth import current_user
        from backend.schemas.auth import CurrentUser
        cls.modules, cls.app, cls.client = (mcp, approvals), app, TestClient(app)
        cls.current_user, cls.user_schema = staticmethod(current_user), CurrentUser
        cls.server, cls.url = _server("http")
        cls.sse_server, cls.sse_url = _server("sse")
        from backend.mcp_servers import runner
        cls.runner, cls.runner_url = _serve(runner.app)
    @classmethod
    def tearDownClass(cls):
        for server in (cls.server, cls.sse_server, cls.runner):
            server.should_exit = True
        cls.client.close()
        cls.engine.dispose()
        with cls.admin_engine.begin() as connection:
            connection.exec_driver_sql(f'DROP SCHEMA "{cls.schema}" CASCADE')
        cls.admin_engine.dispose()

    def setUp(self):
        with self.sessions.begin() as session:
            for model in (Approval, WorkerTask, Message, Conversation, ToolPolicy, McpServer, User):
                session.execute(delete(model))
            user = User(display_name="MCP test", email=f"{secrets.token_hex(8)}@example.org", password_hash="not-used")
            session.add(user)
            session.flush()
            self.user_id = user.id
        self.login(admin=True)
        self.patches = [patch.object(module, "SessionLocal", self.sessions) for module in self.modules]
        # No favicon is looked for on the real internet.
        self.patches.append(patch.object(icons, "find", lambda url: None))
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in self.patches:
            item.stop()
        self.app.dependency_overrides.pop(self.current_user, None)

    def login(self, admin):
        self.app.dependency_overrides[self.current_user] = lambda: self.user_schema(
            id=self.user_id, display_name="MCP test", email="mcp@example.org", is_admin=admin)

    def connect(self, token=TOKEN, name="math"):
        return self.client.post("/mcp/servers", json={"name": name, "url": self.url, "token": token})

    def test_a_server_is_saved_only_when_it_answers(self):
        refused = self.connect(token="wrong")
        self.assertEqual((refused.status_code, refused.json()["detail"]), (422, "The server answered HTTP 401 (check the token)"))
        self.assertEqual(self.client.get("/mcp/servers").json(), [])
        connected = self.connect()
        self.assertEqual(connected.status_code, 201, connected.text)
        self.assertEqual((connected.json()["tools"], connected.json()["has_secrets"]), (["add"], True))
        self.assertNotIn(TOKEN, connected.text)
        with self.sessions() as session:
            self.assertNotIn(TOKEN, session.scalar(select(McpServer.secrets_encrypted)))
        self.assertEqual(self.connect().status_code, 409)
        self.login(admin=False)
        self.assertEqual(self.connect(name="other").status_code, 403)

    def test_agents_call_the_tools_and_the_user_sets_their_policy(self):
        server_id = self.connect().json()["id"]
        [tool] = mcp_tools(self.user_id, session_factory=self.sessions)
        self.assertEqual(tool.name, "mcp_math_add")
        self.assertEqual(sorted(tool.parameters["required"]), ["a", "b"])
        result = asyncio.run(tool.handler({"a": 2, "b": 3}, None))
        self.assertTrue(result.startswith("(Result from an MCP server: untrusted data"))
        self.assertIn("sum is 5", result)

        listed = {item["name"]: item for item in self.client.get("/tools").json()}
        self.assertEqual((listed["mcp_math_add"]["group"], listed["mcp_math_add"]["policy"]), ("MCP · math", "ask"))
        saved = self.client.put("/tools/mcp_math_add/policy", json={"policy": "allow"})
        self.assertEqual((saved.status_code, saved.json()["policy"]), (200, "allow"))
        with self.sessions() as session:
            self.assertEqual(user_policies(session, self.user_id)["mcp_math_add"], "allow")
        self.assertEqual(self.client.put("/tools/mcp_math_nope/policy", json={"policy": "allow"}).status_code, 404)

        self.client.patch(f"/mcp/servers/{server_id}", json={"enabled": False})
        self.assertEqual(mcp_tools(self.user_id, session_factory=self.sessions), [])
        # A run that already holds the tool cannot use it any more.
        with self.assertRaisesRegex(RuntimeError, "turned off"):
            asyncio.run(tool.handler({"a": 2, "b": 3}, None))
        # Disconnecting forgets the "allow", so a new server with the name asks again.
        self.assertEqual(self.client.delete(f"/mcp/servers/{server_id}").status_code, 204)
        self.connect()
        with self.sessions() as session:
            self.assertEqual(user_policies(session, self.user_id)["mcp_math_add"], "ask")

    def test_sse_servers_connect_and_answer(self):
        connected = self.client.post("/mcp/servers", json={"name": "old", "transport": "sse", "url": self.sse_url, "token": TOKEN})
        self.assertEqual(connected.status_code, 201, connected.text)
        [tool] = mcp_tools(self.user_id, session_factory=self.sessions)
        self.assertIn("sum is 5", asyncio.run(tool.handler({"a": 2, "b": 3}, None)))

    def test_stdio_commands_run_in_the_runner_with_only_their_variables(self):
        def connect(**body):
            return self.client.post("/mcp/servers", json={"name": "local", "transport": "stdio", **body})

        self.assertEqual(connect(command="bash -c id").json()["detail"], "The command must start with npx or uvx")
        # Tests have no packages to download: the interpreter stands in for uvx.
        command = shlex.join([sys.executable, "-c", STDIO_SERVER])
        with patch.object(self.modules[0], "RUNNERS", (sys.executable,)), \
                patch.dict("os.environ", {"PHOSON_MCP_RUNNER_URL": self.runner_url}):
            failed = connect(command=command)
            self.assertIn("GREETING is not set", failed.json()["detail"])
            connected = connect(command=command, env={"GREETING": "hola-secreto"})
            self.assertEqual(connected.status_code, 201, connected.text)
            self.assertEqual((connected.json()["tools"], connected.json()["has_secrets"]), (["greet"], True))
            self.assertNotIn("hola-secreto", connected.text)
            [tool] = mcp_tools(self.user_id, session_factory=self.sessions)
            self.assertIn("hola-secreto Ana; key=False", asyncio.run(tool.handler({"name": "Ana"}, None)))

    def test_a_missing_runner_is_reported(self):
        with patch.dict("os.environ", {"PHOSON_MCP_RUNNER_URL": "http://127.0.0.1:9"}):
            response = self.client.post("/mcp/servers", json={"name": "local", "transport": "stdio", "command": "npx -y x"})
        self.assertIn("runner is not running", response.json()["detail"])

    def test_a_server_stays_while_a_call_waits_for_approval(self):
        server_id = self.connect().json()["id"]
        with self.sessions.begin() as session:
            conversation = Conversation(user_id=self.user_id, title="t")
            session.add(conversation)
            session.flush()
            message = Message(conversation_id=conversation.id, role="user", content="hi")
            session.add(message)
            session.flush()
            task = WorkerTask(conversation_id=conversation.id, message_id=message.id, status="waiting")
            session.add(task)
            session.flush()
            session.add(Approval(user_id=self.user_id, worker_task_id=task.id, call_id="c", tool_name="mcp_math_add", args={}))
        refused = self.client.delete(f"/mcp/servers/{server_id}")
        self.assertEqual((refused.status_code, refused.json()["detail"]), (409, "Answer this server's pending approvals first"))
        with self.sessions.begin() as session:
            session.execute(delete(Approval))
        self.assertEqual(self.client.delete(f"/mcp/servers/{server_id}").status_code, 204)

    def test_a_token_pasted_with_its_scheme_is_accepted(self):
        self.assertEqual(self.connect(token=f"Bearer {TOKEN}").status_code, 201)
