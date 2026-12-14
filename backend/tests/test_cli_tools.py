"""CLI-compatible tools routed to the sandbox execute API (mock transport)."""
import json

import httpx
import pytest

from backend.integrations.engine.cli_tools import build_cli_tools


def _responder(requests):
    def respond(request):
        body = json.loads(request.read())
        requests.append(body)
        argv = body["argv"]
        if argv[0] == "python3":
            op = argv[3]
            payloads = {
                "read": {"content": "     1\thello", "total_lines": 1},
                "write": {"status": "created", "bytes": 3},
                "patch": {"replacements": 1},
                "list": {"tree": "a.txt"},
            }
            stdout = json.dumps(payloads[op])
        elif argv[0] == "/bin/bash":
            stdout = "ok\n"
        elif argv[0] == "rg" and "--files" in argv:
            stdout = "a.py\n"
        elif argv[0] == "rg":
            stdout = "a.py:1:hello\n"
        else:  # pragma: no cover - unexpected argv in tests
            stdout = ""
        return httpx.Response(200, json={"returncode": 0, "stdout": stdout, "stderr": "", "timed_out": False, "truncated": False})

    return respond


def _build(requests, **kwargs):
    client = httpx.Client(transport=httpx.MockTransport(_responder(requests)))
    tools, active = build_cli_tools(
        sandbox_url="http://sandbox:8765", sandbox_secret="secret", client=client, **kwargs
    )
    return {tool.name: tool.handler for tool in tools}, active


def test_cli_tool_names_and_sandbox_routing():
    requests = []
    handlers, active = _build(requests)
    assert active is True
    assert {"bash", "read_file", "write_file", "patch_file", "list_dir", "grep", "glob", "web_search", "web_fetch"} <= set(handlers)

    assert handlers["bash"]({"command": "ls"}) == "ok\n"
    assert requests[-1]["argv"] == ["/bin/bash", "-c", "ls"]

    assert handlers["read_file"]({"path": "a.txt"}) == "     1\thello"
    assert requests[-1]["argv"][:2] == ["python3", "-c"]
    assert requests[-1]["argv"][3] == "read"
    assert json.loads(requests[-1]["argv"][4]) == {"path": "a.txt"}

    assert handlers["write_file"]({"path": "a.txt", "content": "abc"}) == "Created a.txt (3 bytes)"
    assert handlers["patch_file"]({"path": "a.txt", "old_content": "a", "new_content": "b"}) == "Patched a.txt: 1 replacement(s)"
    assert handlers["list_dir"]({}) == "a.txt"
    assert handlers["grep"]({"pattern": "hello"}) == "a.py:1:hello"
    assert handlers["grep"]({"pattern": "hello"}) == "a.py:1:hello"
    assert handlers["glob"]({"pattern": "*.py"}) == "a.py"


def test_bash_background_is_reported_unsupported_without_calling_sandbox():
    requests = []
    handlers, _ = _build(requests)
    result = handlers["bash"]({"command": "sleep 5", "background": True})
    assert "not supported" in result
    assert requests == []


def test_deny_policies_remove_tools():
    handlers, active = _build([], policies={"shell": "deny", "files": "deny", "search": "deny", "browser": "deny"})
    assert active is True
    assert handlers == {}


def test_without_sandbox_only_web_tools_remain():
    tools, active = build_cli_tools()
    assert active is False
    assert [tool.name for tool in tools] == ["web_search", "web_fetch"]


def test_as_root_requires_admin_opt_in():
    handlers, _ = _build([], sandbox_allow_root=False)
    with pytest.raises(ValueError, match="not enabled"):
        handlers["bash"]({"command": "id", "as_root": True})


class _FakeBroker:
    def __init__(self, approved=True, answer=None):
        self.approved = approved
        self.answer = answer
        self.sudo_summaries = []

    def request_sudo_approval(self, summary, detail=""):
        self.sudo_summaries.append(summary)
        return self.approved

    def ask_questions(self, questions, title=""):
        return self.answer


def test_bash_as_root_needs_broker_approval():
    requests = []
    broker = _FakeBroker(approved=True)
    handlers, _ = _build(requests, sandbox_allow_root=True, broker=broker)
    assert handlers["bash"]({"command": "id", "as_root": True}) == "ok\n"
    assert broker.sudo_summaries == ["id"]
    assert requests[-1]["as_root"] is True

    requests.clear()
    rejecting = _FakeBroker(approved=False)
    handlers, _ = _build(requests, sandbox_allow_root=True, broker=rejecting)
    with pytest.raises(RuntimeError, match="rejected"):
        handlers["bash"]({"command": "id", "as_root": True})
    assert requests == []


def test_view_image_returns_multimodal_result():
    png = b"\x89PNG\r\n\x1a\nfake-png-bytes"

    def respond(request):
        assert request.url.path.endswith("/v1/files/download")
        return httpx.Response(200, content=png, headers={"content-type": "image/png"})

    client = httpx.Client(transport=httpx.MockTransport(respond))
    tools, active = build_cli_tools(sandbox_url="http://sandbox:8765", sandbox_secret="s", client=client)
    handlers = {tool.name: tool.handler for tool in tools}
    result = handlers["view_image"]({"path": "shot.png"})
    assert active is True
    assert result.text.startswith("Image shot.png")
    assert result.image.source.startswith("data:image/png;base64,")
    assert result.image.media_type == "image/png"


def test_questions_tool_formats_answers():
    broker = _FakeBroker(answer={"selections": {"q1": ["a"]}, "other": {"q1": "maybe both"}})
    tools, _ = build_cli_tools(broker=broker)
    handlers = {tool.name: tool.handler for tool in tools}
    text = handlers["questions"]({"questions": [{
        "id": "q1", "header": "Auth", "question": "Which method?",
        "options": [{"id": "a", "label": "Token"}, {"id": "b", "label": "OAuth"}],
    }]})
    assert text == "User answers:\n- Auth: Token; Other: maybe both"
