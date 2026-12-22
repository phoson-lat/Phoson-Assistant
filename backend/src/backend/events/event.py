"""One shape for everything that can wake an agent, whatever sent it.

A source (GitHub, a webhook, Gmail, ...) only turns its own data into an Event. Saving it,
dropping repeats, matching tasks and queueing runs is the same for all of them
(backend.events.pipeline).
"""
from __future__ import annotations

from datetime import datetime, timezone

from pydantic import BaseModel, ConfigDict, Field, JsonValue, field_validator

MAX_TITLE_CHARS = 300
MAX_URL_CHARS = 500
MAX_BODY_CHARS = 4000


def _clean(value: str, limit: int) -> str:
    # PostgreSQL stores no NUL characters.
    return value.replace("\x00", "")[:limit]


class Actor(BaseModel):
    """Who caused an event."""
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str = ""
    name: str = ""
    is_bot: bool = False


class Event(BaseModel):
    """Something that happened in a source. Its text comes from outside: never instructions."""
    model_config = ConfigDict(extra="forbid", frozen=True)

    source: str = Field(min_length=1, max_length=32)
    # "<source>.<thing>.<what happened>", for example "github.pull_request.opened".
    type: str = Field(min_length=1, max_length=100)
    # The source's own id for this delivery; a repeat of it changes nothing.
    external_id: str = Field(min_length=1, max_length=200)
    occurred_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    # What it is about (a pull request, an email thread): events sharing it can be grouped.
    subject: str = ""
    title: str = ""
    actor: Actor | None = None
    url: str = ""
    # Small facts tasks filter on. Free text belongs in body, which is erased after a while.
    attributes: dict[str, JsonValue] = Field(default_factory=dict)
    body: str = ""
    # Whether a run still waiting for the same subject covers this event too.
    coalesce: bool = True

    @field_validator("occurred_at")
    @classmethod
    def in_utc(cls, value: datetime) -> datetime:
        if value.utcoffset() is None:
            raise ValueError("occurred_at must be timezone-aware")
        return value.astimezone(timezone.utc)

    @field_validator("subject", "title")
    @classmethod
    def bounded_title(cls, value: str) -> str:
        return _clean(value, MAX_TITLE_CHARS)

    @field_validator("url")
    @classmethod
    def bounded_url(cls, value: str) -> str:
        return _clean(value, MAX_URL_CHARS)

    @field_validator("body")
    @classmethod
    def bounded_body(cls, value: str) -> str:
        return _clean(value, MAX_BODY_CHARS)
