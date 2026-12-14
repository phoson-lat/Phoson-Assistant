"""Connector configuration schemas. Secrets are write-only and never returned."""
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class ConnectorCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    kind: str = Field(min_length=1, max_length=50)
    name: str = Field(min_length=1, max_length=100)
    enabled: bool = True
    secret: dict[str, str] | None = None
    config: dict = Field(default_factory=dict)


class ConnectorPatch(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str | None = Field(default=None, min_length=1, max_length=100)
    enabled: bool | None = None
    # Omitted preserves the stored secret; explicit null clears it.
    secret: dict[str, str] | None = None
    config: dict | None = None


class ConnectorView(BaseModel):
    id: int
    kind: str
    name: str
    enabled: bool
    has_secret: bool
    status: str
    config: dict
    created_at: datetime
    updated_at: datetime


class ToolView(BaseModel):
    id: str
    name: str
    description: str
    group: str
    policy: str
    source: str | None = None
    locked: bool = False


class ToolPolicyPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    policy: Literal["allow", "ask", "deny"]


class AutonomyView(BaseModel):
    default_level: int
    require_approval_sensitive: bool
    paused_all: bool
    monthly_token_budget: int | None = None
    monthly_cost_limit_usd: float | None = None


class AutonomyPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    default_level: int | None = Field(default=None, ge=0, le=4)
    require_approval_sensitive: bool | None = None
    paused_all: bool | None = None
    monthly_token_budget: int | None = Field(default=None, ge=0)
    monthly_cost_limit_usd: float | None = Field(default=None, ge=0)
