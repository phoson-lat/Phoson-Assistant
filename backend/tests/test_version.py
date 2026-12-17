import pytest

from backend.api import version


@pytest.mark.parametrize("value", [None, "", "  "])
def test_unset_or_empty_repository_uses_the_default(monkeypatch, value):
    if value is None:
        monkeypatch.delenv("PHOSON_VERSION_REPO", raising=False)
    else:
        monkeypatch.setenv("PHOSON_VERSION_REPO", value)
    assert version._github_repo() == version.DEFAULT_VERSION_REPO


def test_configured_repository_is_used(monkeypatch):
    monkeypatch.setenv("PHOSON_VERSION_REPO", "someone/fork")
    assert version._github_repo() == "someone/fork"
