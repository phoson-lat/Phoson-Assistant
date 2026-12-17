"""Cron and timezone helpers for scheduled delegated tasks."""
from __future__ import annotations

from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from croniter import croniter


def normalize_timezone(name: str | None) -> str:
    """Return a valid IANA timezone name, defaulting to UTC."""
    candidate = (name or "UTC").strip() or "UTC"
    try:
        ZoneInfo(candidate)
    except ZoneInfoNotFoundError as exc:
        raise ValueError("Unknown timezone") from exc
    return candidate


def valid_cron(expression: str) -> bool:
    expression = (expression or "").strip()
    if not expression or len(expression) > 120:
        return False
    try:
        return bool(croniter.is_valid(expression))
    except Exception:
        return False


def next_run_at(cron: str, timezone_name: str, after: datetime | None = None) -> datetime:
    """Compute the next UTC occurrence strictly after `after` (defaults to now)."""
    tz = ZoneInfo(normalize_timezone(timezone_name))
    base = (after or datetime.now(timezone.utc)).astimezone(tz)
    upcoming = croniter(cron.strip(), base).get_next(datetime)
    if upcoming.tzinfo is None:
        upcoming = upcoming.replace(tzinfo=tz)
    return upcoming.astimezone(timezone.utc)


def resolve_run_at(value: datetime, timezone_name: str) -> datetime:
    """Return a one-off run time in UTC; a time without an offset is read in `timezone_name`."""
    if value.tzinfo is None:
        value = value.replace(tzinfo=ZoneInfo(normalize_timezone(timezone_name)))
    return value.astimezone(timezone.utc)
