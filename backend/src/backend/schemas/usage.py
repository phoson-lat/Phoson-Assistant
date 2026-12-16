from datetime import date, datetime

from pydantic import BaseModel


class UsageTotals(BaseModel):
    """Tokens and estimated cost of a set of model calls."""
    calls: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    tokens: int = 0
    cost_usd: float = 0.0
    # Calls to per-token models with no known price; their cost is not in cost_usd.
    unpriced_calls: int = 0


class AgentUsage(UsageTotals):
    agent_id: int | None
    # None when the agent was deleted.
    name: str | None
    runs: int = 0


class ModelUsage(UsageTotals):
    provider: str
    model: str
    billing: str


class DailyUsage(BaseModel):
    date: date
    tokens: int
    cost_usd: float


class UsageSummary(BaseModel):
    days: int
    since: datetime
    timezone: str
    runs: int
    totals: UsageTotals
    agents: list[AgentUsage]
    models: list[ModelUsage]
    daily: list[DailyUsage]


class RunUsage(UsageTotals):
    worker_task_id: int | None
    conversation_id: int | None
    title: str | None
    agent_id: int | None
    agent_name: str | None
    task_id: int | None
    task_title: str | None
    model: str
    billing: str
    started_at: datetime


class MessageUsage(UsageTotals):
    model: str
    billing: str
