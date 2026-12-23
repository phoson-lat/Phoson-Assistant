from pydantic import BaseModel, ConfigDict, Field


class SafetyView(BaseModel):
    paused: bool
    monthly_limit_usd: float | None
    spent_usd: float
    # Some model calls had no known price, so more was spent than shown.
    unpriced: bool


class SafetyUpdate(BaseModel):
    """Only what is being changed; a null limit removes it."""
    model_config = ConfigDict(extra="forbid")
    paused: bool | None = None
    monthly_limit_usd: float | None = Field(default=None, ge=0.01, le=1_000_000)
