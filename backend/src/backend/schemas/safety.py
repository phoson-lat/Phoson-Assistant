from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class SafetyView(BaseModel):
    paused: bool
    monthly_limit_usd: float | None
    spent_usd: float
    # Some model calls had no known price, so more was spent than shown.
    unpriced: bool
    # Where the agent's commands run; "host" is the server itself, with nothing isolating them.
    commands: Literal["sandbox", "host", "other", "off"]
    # Whether the agent learns from conversations on its own.
    learn: bool


class SafetyUpdate(BaseModel):
    """Only what is being changed; a null limit removes it."""
    model_config = ConfigDict(extra="forbid")
    paused: bool | None = None
    learn: bool | None = None
    monthly_limit_usd: float | None = Field(default=None, ge=0.01, le=1_000_000)
