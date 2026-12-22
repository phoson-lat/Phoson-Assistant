"""GitHub as an event source: deliveries become Events, and filters decide which wake a task.

A task with the "github" trigger lists the repositories it watches and optional filters
(base branches, drafts, labels, authors). A pull request that opens, is reopened, leaves
draft, or gets new commits wakes every matching task; so does a comment on a pull request
that mentions the app. The agent then reads the event against its goals and may skip it.
Every delivery is kept as an event, including the ones that wake nothing.
"""
from __future__ import annotations

import re
from typing import Any

from backend.events.event import MAX_BODY_CHARS, Actor, Event

PULL_REQUEST_ACTIONS = frozenset({"opened", "reopened", "ready_for_review", "synchronize"})
MENTION = "github.mention.created"
WAKING_TYPES = frozenset({MENTION} | {f"github.pull_request.{action}" for action in PULL_REQUEST_ACTIONS})
MAX_COMMENT_CHARS = 2000


def _text(value: Any, limit: int) -> str:
    return value[:limit] if isinstance(value, str) else ""


def _dict(value: Any) -> dict:
    return value if isinstance(value, dict) else {}


def _actor(user: Any) -> Actor | None:
    login = str(_dict(user).get("login") or "")
    return Actor(id=login, name=login, is_bot=_dict(user).get("type") == "Bot") if login else None


def mentions(body: str, slug: str) -> bool:
    """Whether a comment mentions the app as @slug (GitHub logins are case-insensitive)."""
    return bool(slug) and re.search(rf"(?<![\w-])@{re.escape(slug)}(?![\w-])", body, re.IGNORECASE) is not None


def to_event(name: str, payload: dict, delivery_id: str, app_slug: str) -> Event:
    """The event a delivery carries, bounded to what tasks and the history need."""
    action = payload.get("action") if isinstance(payload.get("action"), str) else None
    repository = _dict(payload.get("repository")).get("full_name")
    repository = repository[:200] if isinstance(repository, str) else None
    item_key = "pull_request" if name == "pull_request" else "issue" if name in {"issues", "issue_comment"} else None
    item = _dict(payload.get(item_key)) if item_key else {}
    comment = _dict(payload.get("comment")) if name == "issue_comment" else {}
    number = item.get("number") if isinstance(item.get("number"), int) else None

    attributes: dict = {"event": name[:64], "action": action[:64] if action else None, "repository": repository,
                        "installation_id": _dict(payload.get("installation")).get("id"), "number": number}
    if item:
        attributes["labels"] = [str(label.get("name"))[:100] for label in item.get("labels") or []
                                if isinstance(label, dict) and label.get("name")][:100]
        attributes["author_association"] = _text(item.get("author_association"), 32)
    if name == "pull_request" and item:
        head = _dict(item.get("head"))
        attributes.update(base=_text(_dict(item.get("base")).get("ref"), 200), draft=item.get("draft") is True,
                          head=_text(head.get("ref"), 200), head_sha=_text(head.get("sha"), 64))

    kind = ".".join(part for part in ("github", name, action) if part)
    actor = _actor(comment.get("user") if comment else item.get("user"))
    body = _text(comment.get("body"), MAX_COMMENT_CHARS) if comment else _text(item.get("body"), MAX_BODY_CHARS)
    url = _text((comment or item).get("html_url"), 500)
    coalesce = True
    # A mention on a pull request. Never the app's own comments: a reply that mentions itself would loop.
    if (name == "issue_comment" and action == "created" and isinstance(item.get("pull_request"), dict)
            and mentions(body, app_slug) and (actor is None or actor.name.lower() != f"{app_slug}[bot]".lower())):
        kind = MENTION
        attributes["pull_request_url"] = _text(item.get("html_url"), 300)
        # Each mention gets an answer, even while a run for the pull request waits.
        coalesce = False

    return Event(source="github", type=kind[:100], external_id=delivery_id, title=_text(item.get("title"), 300),
                 subject=f"{repository}#{number}" if repository and number is not None else "",
                 actor=actor, url=url, attributes=attributes, body=body, coalesce=coalesce)


def wakes(event: Event) -> bool:
    """Whether the event is one tasks react to; the rest is only kept."""
    return event.type in WAKING_TYPES and bool(event.subject)


def _names(values: Any) -> set[str]:
    return {str(value).strip().lower() for value in values or [] if str(value).strip()}


def matches(filters: dict, event: Event) -> bool:
    """Whether a task's filters let the event through."""
    facts = event.attributes
    author = event.actor.name.lower() if event.actor else ""
    author_is_bot = bool(event.actor and event.actor.is_bot)
    if str(facts.get("repository") or "").lower() not in _names(filters.get("repositories")):
        return False
    if author in _names(filters.get("ignore_authors")):
        return False
    if event.type == MENTION:
        # Someone asked for the agent by name: the pull request filters do not apply.
        return filters.get("mentions", True) is not False and not author_is_bot
    if author_is_bot and filters.get("ignore_bots", True) is not False:
        return False
    if facts.get("draft") and filters.get("include_drafts") is not True:
        return False
    branches = _names(filters.get("base_branches"))
    if branches and str(facts.get("base") or "").lower() not in branches:
        return False
    labels = _names(filters.get("labels"))
    return not labels or bool(labels & _names(facts.get("labels")))


GITHUB_EVENT_GUIDE = ("Read the pull request with the GitHub tools before you act on it. If this event does not fit "
                      "your instructions and goals, do not act: say in one line why you skip it.")


# GitHub has no threaded replies in a pull request's conversation: mentioning and quoting
# is how an answer is tied to the comment, and how its author gets notified.
MENTION_GUIDE = ("Someone mentioned you. Answer with github_comment, starting with @{author}, then a short quote of what "
                 "they asked (a line beginning with >), then your answer.")


def guidance(event: Event) -> str:
    """What the agent is told about this kind of event, after the event itself."""
    if event.type == MENTION and event.actor:
        return f"{GITHUB_EVENT_GUIDE}\n\n{MENTION_GUIDE.format(author=event.actor.name)}"
    return GITHUB_EVENT_GUIDE
