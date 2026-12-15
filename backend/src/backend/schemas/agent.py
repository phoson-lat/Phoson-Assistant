from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator


def _strip(value: str | None) -> str | None:
    return value.strip() if isinstance(value, str) else value


class AgentCreate(BaseModel):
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


class AgentUpdate(BaseModel):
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
    task_count: int = 0
    running_count: int = 0
    queued_count: int = 0
    created_at: datetime
    updated_at: datetime
