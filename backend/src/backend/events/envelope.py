"""Minimal, transport-neutral event envelope."""

from datetime import datetime, timezone
from typing import Literal

from pydantic import JsonValue
from uuid import UUID, uuid4

from pydantic import BaseModel, ConfigDict, Field, field_validator


class EventEnvelope(BaseModel):
    """An event value; this model does not imply persistence or delivery guarantees."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    id: UUID = Field(default_factory=uuid4)
    source: str
    type: str
    timestamp: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    payload: dict[str, JsonValue]
    metadata: dict[str, JsonValue] = Field(default_factory=dict)
    priority: Literal["low", "normal", "high"] = "normal"

    @field_validator("source", "type")
    @classmethod
    def must_be_nonempty(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("must be non-empty")
        return value

    @field_validator("timestamp")
    @classmethod
    def must_be_timezone_aware(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("timestamp must be timezone-aware")
        return value.astimezone(timezone.utc)

    @field_validator("payload", "metadata")
    @classmethod
    def must_be_json_serializable(cls, value: dict[str, JsonValue]) -> dict[str, JsonValue]:
        # Pydantic's JSON serializer accepts some values which are not JSON data
        # (for example arbitrary Python objects); enforce the standard format.
        import json

        try:
            json.dumps(value, allow_nan=False)
        except (TypeError, ValueError) as exc:
            raise ValueError("must contain only JSON-serializable values") from exc
        return value
