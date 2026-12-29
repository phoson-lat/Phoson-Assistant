"""What the agent's browser shows now, for the user to watch.

Only the latest step of each conversation is kept, with its attachments, and not for long:
it holds whatever was on screen.
"""
from __future__ import annotations

import json
import os
import time

from backend.api.attachments import attachments_dir

NAME = "browser-live.json"
SECONDS = 2 * 60 * 60


def _path(conversation_id: int):
    return attachments_dir() / str(int(conversation_id)) / NAME


def _expired(path) -> bool:
    return time.time() - path.stat().st_mtime > SECONDS


def sweep() -> None:
    """Remove what has expired; the worker calls this even when nobody is browsing."""
    for old in attachments_dir().glob(f"*/{NAME}"):
        try:
            if _expired(old):
                old.unlink()
        except OSError:
            pass


def save(conversation_id: int, *, frames: list[str], url: str, title: str) -> None:
    sweep()
    path = _path(conversation_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    # Replaced whole, so the server never reads half a step.
    temporary = path.with_name(f"{NAME}.{os.getpid()}")
    temporary.write_text(json.dumps({"url": url, "title": title, "frames": frames}))
    temporary.replace(path)


def load(conversation_id: int) -> dict | None:
    path = _path(conversation_id)
    try:
        return None if _expired(path) else json.loads(path.read_text())
    except (OSError, ValueError):
        return None
