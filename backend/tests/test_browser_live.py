import os
import time
from contextlib import contextmanager
from unittest.mock import patch

import pytest
from fastapi import HTTPException

from backend import browser_live
from backend.api import conversations
from backend.schemas.auth import CurrentUser


@pytest.fixture(autouse=True)
def folder(tmp_path, monkeypatch):
    monkeypatch.setenv("ATTACHMENT_STORAGE_PATH", str(tmp_path))
    return tmp_path


def test_keeps_the_latest_step_of_a_conversation_for_a_while(folder):
    browser_live.save(1, frames=["a"], url="https://a.example/", title="A")
    browser_live.save(1, frames=["b"], url="https://b.example/", title="B")
    assert browser_live.load(1) == {"url": "https://b.example/", "title": "B", "frames": ["b"]}
    assert browser_live.load(2) is None
    old = time.time() - browser_live.SECONDS - 1
    os.utime(folder / "1" / browser_live.NAME, (old, old))
    assert browser_live.load(1) is None
    browser_live.save(2, frames=["c"], url="u", title="t")
    assert not (folder / "1" / browser_live.NAME).exists()


@pytest.mark.parametrize("owned", [True, False])
def test_only_the_owner_sees_it(owned):
    browser_live.save(5, frames=["a"], url="u", title="t")

    class Session:
        def scalar(self, query):
            return 5 if owned else None

    @contextmanager
    def session():
        yield Session()

    user = CurrentUser.model_construct(id=1)
    with patch.object(conversations, "SessionLocal", session):
        if owned:
            assert conversations.browser_view(5, user).status_code == 200
            assert conversations.browser_view(6, user).status_code == 204
        else:
            with pytest.raises(HTTPException) as refused:
                conversations.browser_view(5, user)
            assert refused.value.status_code == 404
