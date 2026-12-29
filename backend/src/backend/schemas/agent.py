from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


def _strip(value: str | None) -> str | None:
    return value.strip() if isinstance(value, str) else value


class _ModelChoice(BaseModel):
    """An agent's own provider and model: both set, or both null for the user's default model."""

    provider_connection_id: int | None = Field(default=None, gt=0)
    model: str | None = Field(default=None, min_length=1, max_length=200)

    @field_validator("model", mode="before")
    @classmethod
    def _trim_model(cls, value):
        return value.strip() or None if isinstance(value, str) else value

    @model_validator(mode="after")
    def _together(self):
        if (self.provider_connection_id is None) != (self.model is None):
            raise ValueError("provider_connection_id and model must be set together")
        return self


class AgentCreate(_ModelChoice):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=100)
    role: str = Field(default="", max_length=200)
    instructions: str = Field(default="", max_length=20_000)
    goals: str = Field(default="", max_length=5_000)

    @field_validator("name", "role", "instructions", "goals")
    @classmethod
    def _trim(cls, value: str) -> str:
        return _strip(value)

    @field_validator("name")
    @classmethod
    def _name_not_blank(cls, value: str) -> str:
        if not value:
            raise ValueError("must not be blank")
        return value


class AgentUpdate(_ModelChoice):
    """Fields to change; omitted fields keep their value."""
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=100)
    role: str | None = Field(default=None, max_length=200)
    instructions: str | None = Field(default=None, max_length=20_000)
    goals: str | None = Field(default=None, max_length=5_000)

    @field_validator("name", "role", "instructions", "goals")
    @classmethod
    def _trim(cls, value: str | None) -> str | None:
        return _strip(value)

    @field_validator("name")
    @classmethod
    def _name_not_blank(cls, value: str | None) -> str | None:
        if value is not None and not value:
            raise ValueError("must not be blank")
        return value


class AgentView(BaseModel):
    id: int
    name: str
    role: str
    instructions: str
    goals: str
    is_primary: bool
    # Null when the agent uses the user's default model.
    provider_connection_id: int | None = None
    provider_connection_name: str | None = None
    provider: str | None = None
    model: str | None = None
    task_count: int = 0
    running_count: int = 0
    queued_count: int = 0
    created_at: datetime
    updated_at: datetime


class AgentMemoryView(BaseModel):
    content: str
    # Increases on every write; send it back when saving to avoid overwriting newer notes.
    version: int
    updated_at: datetime | None
    limit: int


class AgentMemoryUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    content: str
    version: int = Field(ge=0)


class MemoryTopicView(BaseModel):
    name: str
    content: str
    version: int
    updated_at: datetime
    limit: int


class MemoryTopicUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=60)
    # Empty deletes the topic.
    content: str
    # The version that was read; 0 for a new topic.
    version: int = Field(ge=0)


class MemoryChangeView(BaseModel):
    id: int
    topic: str | None
    before: str
    after: str
    author: str
    created_at: datetime
