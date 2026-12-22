"""Asking the host to update the installation.

The server cannot, and must not, control Docker. It leaves a request in a directory shared
with the updater container, which picks it up and writes its progress back (updater/update.sh).
"""
from __future__ import annotations

import json
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path

# How long a request may wait to be picked up before the updater is considered stopped.
PICKUP_TIMEOUT = timedelta(minutes=2)


class UpdateInProgress(RuntimeError):
    pass


def _directory() -> Path | None:
    value = os.getenv("PHOSON_UPDATE_DIR", "").strip()
    return Path(value) if value else None


def supported() -> bool:
    """Whether an updater is running and configured for this installation."""
    directory = _directory()
    return directory is not None and (directory / "updater.json").is_file()


def _read(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def status(now: datetime | None = None) -> dict:
    """The state of the last update: idle, requested, running, succeeded or failed."""
    idle = {"state": "idle", "version": None, "message": None, "updated_at": None}
    directory = _directory()
    if directory is None:
        return idle
    request = _read(directory / "request.json")
    if request is not None:
        requested_at = datetime.fromisoformat(request["updated_at"])
        if (now or datetime.now(UTC)) - requested_at > PICKUP_TIMEOUT:
            return {**request, "state": "failed",
                    "message": "The updater did not pick up the request. Check the updater service on the server."}
        return {**request, "state": "requested", "message": "Waiting for the updater"}
    return {**idle, **(_read(directory / "status.json") or {})}


def request_update(version: str) -> dict:
    directory = _directory()
    if directory is None:
        raise RuntimeError("Updates are not configured")
    current = status()["state"]
    if current in ("requested", "running"):
        raise UpdateInProgress
    path = directory / "request.json"
    path.unlink(missing_ok=True)  # A request nobody picked up.
    # Written aside and linked into place: the updater never reads half a file, and two
    # requests at once cannot both succeed.
    draft = directory / f"request.{os.getpid()}.tmp"
    draft.write_text(json.dumps({"version": version, "updated_at": datetime.now(UTC).isoformat()}))
    draft.chmod(0o644)
    try:
        os.link(draft, path)
    except FileExistsError:
        raise UpdateInProgress from None
    finally:
        draft.unlink(missing_ok=True)
    return status()
