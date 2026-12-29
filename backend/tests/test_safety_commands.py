import pytest

from backend.api.safety import _commands_run_on


@pytest.mark.parametrize("enabled,url,where", [
    ("true", "http://sandbox:8765", "sandbox"),
    ("true", "http://host.docker.internal:8765", "host"),
    ("true", "http://192.168.1.5:8765", "other"),
    ("false", "http://host.docker.internal:8765", "off"),
])
def test_says_where_commands_run(monkeypatch, enabled, url, where):
    monkeypatch.setenv("SANDBOX_ENABLED", enabled)
    monkeypatch.setenv("SANDBOX_URL", url)
    assert _commands_run_on() == where
