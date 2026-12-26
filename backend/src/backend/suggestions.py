"""Things the agent proposes doing, for the user to accept or dismiss.

Once a day (or when asked) a read-only run looks at what the user has been doing and
replies with a few proposals as JSON. Nothing is done until the user accepts one.
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from backend.models.delegated_task import DelegatedTask
from backend.models.github import GitHubApp
from backend.models.mcp import McpServer
from backend.models.suggestion import Suggestion
from backend.tasks.scheduling import valid_cron

TRIGGER = "suggest"
MAX_NEW = 3
MAX_REQUEST = 1000
# Starts the summary kept in the checks' conversation: it was offered, not told.
SUMMARY = "Suggestions:"
# A proposal left unanswered this long is stale.
LIFETIME = timedelta(days=5)


def pending(session: Session, user_id: int) -> list[Suggestion]:
    return list(session.scalars(select(Suggestion).where(
        Suggestion.user_id == user_id, Suggestion.status == "pending",
        Suggestion.created_at > datetime.now(timezone.utc) - LIFETIME).order_by(Suggestion.id.desc()).limit(MAX_NEW * 2)))


def open_suggestion(session: Session, user_id: int, suggestion_id: int) -> Suggestion | None:
    """The suggestion if it can still be decided, locked until the transaction ends."""
    suggestion = session.scalar(select(Suggestion).where(
        Suggestion.id == suggestion_id, Suggestion.user_id == user_id)
        .with_for_update().execution_options(populate_existing=True))
    if suggestion is None or suggestion.status != "pending" or suggestion.created_at <= datetime.now(timezone.utc) - LIFETIME:
        return None
    return suggestion


def decide(session: Session, user_id: int, suggestion_id: int, status: str) -> Suggestion | None:
    """Accept or dismiss a pending suggestion; None when there is no such one to decide."""
    suggestion = open_suggestion(session, user_id, suggestion_id)
    if suggestion is None:
        return None
    suggestion.status = status
    suggestion.decided_at = func.now()
    return suggestion


def context(session: Session, user_id: int) -> list[tuple[str, list[str]]]:
    """What the user has connected, set up and already been offered."""
    connected = [f"MCP server: {name}" for name in session.scalars(select(McpServer.name).where(
        McpServer.user_id == user_id, McpServer.enabled.is_(True)).limit(20))]
    if session.scalar(select(GitHubApp.id).where(GitHubApp.user_id == user_id)) is not None:
        connected.append("GitHub")
    tasks = list(session.scalars(select(DelegatedTask.title).where(
        DelegatedTask.user_id == user_id, DelegatedTask.enabled.is_(True)).limit(20)))
    offered = list(session.scalars(select(Suggestion.title).where(Suggestion.user_id == user_id)
                                   .order_by(Suggestion.id.desc()).limit(30)))
    return [("Connected services:", connected), ("Tasks that already exist:", tasks),
            ("Already suggested; do not propose these again:", offered)]


INSTRUCTIONS = f"""Propose up to {MAX_NEW} things that would save the user work: something worth doing now, or
an automation. Propose only what their requests, events, notes or connected services clearly point to, that you
could carry out with your tools, and that is not already a task. Reply with only a JSON array, [] if nothing is
worth proposing. Each item: "title" (a few words), "reason" (one sentence: why now), "kind" ("action" to do once,
or "automation" to repeat), "request" (what you should do, written as the user would ask you, under {MAX_REQUEST} characters) and, for an
automation that runs on a schedule, "cron" (five fields, the user's local time). Write title, reason and request
in the user's language."""


def parse(reply: str) -> list[dict]:
    """The proposals in a reply; anything malformed is left out."""
    found = re.search(r"\[.*\]", reply, re.DOTALL)
    if found is None:
        return []
    try:
        items = json.loads(found.group(0))
    except ValueError:
        return []
    out = []
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict):
            continue
        title, reason = (" ".join(str(item.get(key) or "").split()) for key in ("title", "reason"))
        request = str(item.get("request") or "").strip()  # Run as written, spaces and lines included.
        if not title or not request or len(request) > MAX_REQUEST or item.get("kind") not in ("action", "automation"):
            continue
        cron = str(item.get("cron") or "").strip()
        out.append({"title": title[:120], "reason": reason[:300], "kind": item["kind"], "request": request,
                    "cron": cron if item["kind"] == "automation" and valid_cron(cron) else ""})
    return out


def save(session: Session, user_id: int, reply: str) -> str:
    """Keep the new proposals of a reply; returns them as readable text for the checks' conversation."""
    seen = {title.casefold() for title in session.scalars(select(Suggestion.title).where(Suggestion.user_id == user_id))}
    added = []
    for item in parse(reply):
        if len(added) < MAX_NEW and item["title"].casefold() not in seen:
            seen.add(item["title"].casefold())
            session.add(Suggestion(user_id=user_id, **item))
            added.append(f"- **{item['title']}**: {item['reason']}")
    return "\n".join([SUMMARY, *added]) if added else "NOTHING"
