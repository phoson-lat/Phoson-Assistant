import httpx
import pytest

from backend.integrations.engine.sandbox_tool import SANDBOX_PROMPT, create_sandbox_tool


def test_disabled_by_default():
    assert create_sandbox_tool({}) is None


def test_enabled_tool_sends_argv_and_secret():
    requests = []

    def respond(request):
        requests.append(request)
        return httpx.Response(200, json={"returncode": 0, "stdout": "ok", "stderr": "", "timed_out": False})

    client = httpx.Client(transport=httpx.MockTransport(respond))
    tool = create_sandbox_tool({"SANDBOX_ENABLED": "true", "SANDBOX_URL": "http://sandbox:8765", "SANDBOX_SECRET": "secret"}, client=client)
    assert tool.name == "sandbox_exec"
    result = tool.handler({"command": ["printf", "ok"]})
    assert result["stdout"] == "ok"
    assert requests[0].url.path == "/v1/execute"
    assert requests[0].headers["Authorization"] == "Bearer secret"
    assert requests[0].read() == b'{"argv":["printf","ok"]}'
    client.close()


def test_requires_complete_config_and_rejects_invalid_command():
    with pytest.raises(ValueError):
        create_sandbox_tool({"SANDBOX_ENABLED": "1"})
    tool = create_sandbox_tool({"SANDBOX_ENABLED": "1", "SANDBOX_URL": "http://sandbox", "SANDBOX_SECRET": "x"})
    with pytest.raises(ValueError):
        tool.handler({"command": "echo unsafe"})
    tool.handler.close()


def test_prompt_is_informative():
    assert "argv array" in SANDBOX_PROMPT
    assert "isolated" in SANDBOX_PROMPT


def test_as_root_forwarded_only_when_requested():
    requests = []

    def respond(request):
        requests.append(request)
        return httpx.Response(200, json={"returncode": 0, "stdout": "", "stderr": "", "timed_out": False})

    class Broker:
        def request_sudo_approval(self, summary, detail=""):
            return True

    client = httpx.Client(transport=httpx.MockTransport(respond))
    tool = create_sandbox_tool({"SANDBOX_ENABLED": "true", "SANDBOX_URL": "http://sandbox:8765", "SANDBOX_SECRET": "secret", "SANDBOX_ALLOW_ROOT": "true"}, client=client, broker=Broker())
    tool.handler({"command": ["id"]})
    assert requests[-1].read() == b'{"argv":["id"]}'
    tool.handler({"command": ["id"], "as_root": True})
    assert requests[-1].read() == b'{"argv":["id"],"as_root":true}'
    with pytest.raises(ValueError):
        tool.handler({"command": ["id"], "as_root": "yes"})
    # Without the administrator root opt-in, as_root is rejected worker-side.
    locked_tool = create_sandbox_tool({"SANDBOX_ENABLED": "true", "SANDBOX_URL": "http://sandbox:8765", "SANDBOX_SECRET": "secret"}, client=client)
    with pytest.raises(ValueError):
        locked_tool.handler({"command": ["id"], "as_root": True})
    client.close()
