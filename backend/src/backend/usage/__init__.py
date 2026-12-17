"""Recording what each model call used and cost."""
from __future__ import annotations

import warnings
from decimal import Decimal
from typing import Any, Mapping

from phoson_llm.pricing import UnknownModelWarning, calculate_cost
from sqlalchemy import Integer, case, distinct, func, select

from backend.models.agent import Agent
from backend.models.delegated_task import DelegatedTask
from backend.models.usage import UsageRecord
from backend.models.worker_task import WorkerTask
from backend.models.conversation import Conversation

SUBSCRIPTION_PROVIDERS = frozenset({"chatgpt"})
LOCAL_PROVIDERS = frozenset({"ollama", "vllm"})
# Providers that report the charged cost themselves, so a zero cost is a free model, not a missing price.
SELF_PRICED_PROVIDERS = frozenset({"openrouter"})
# Providers whose input count leaves out the cached tokens. The others (OpenAI-compatible APIs and
# ChatGPT) count them in the input as well, so they are taken out to count each token once.
NET_INPUT_PROVIDERS = frozenset({"anthropic"})
TOKEN_FIELDS = ("input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens")
MAX_TOKENS = 2**31 - 1


def billing(provider: str) -> str:
    if provider in SUBSCRIPTION_PROVIDERS:
        return "subscription"
    if provider in LOCAL_PROVIDERS:
        return "local"
    return "api"


def _priced(model: str, provider: str) -> bool:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", UnknownModelWarning)
        return calculate_cost(model, 0, 0, provider=provider or None)[1]


def cost_known(provider: str, model: str, cost_usd: float) -> bool:
    """Whether the cost of a call is its real cost; only per-token models can lack a price."""
    if billing(provider) != "api" or cost_usd > 0 or provider in SELF_PRICED_PROVIDERS:
        return True
    return _priced(model, provider)


def _tokens(value: Any) -> int:
    try:
        number = int(value or 0)
    except (TypeError, ValueError):
        return 0
    return min(max(number, 0), MAX_TOKENS)


def record_usage(session, worker_task_id: int, event: Mapping[str, Any], provider: str = "",
                 agent_id: int | None = None) -> UsageRecord | None:
    """Store one model call of a run; None when the run's conversation is gone."""
    row = session.execute(select(Conversation.id, Conversation.user_id).join(
        WorkerTask, WorkerTask.conversation_id == Conversation.id).where(WorkerTask.id == worker_task_id)).one_or_none()
    if row is None:
        return None
    conversation_id, user_id = row
    delegated_id = session.scalar(select(DelegatedTask.id).where(DelegatedTask.conversation_id == conversation_id))
    model = str(event.get("model") or "")[:200]
    try:
        cost = max(float(event.get("cost_usd") or 0.0), 0.0)
    except (TypeError, ValueError):
        cost = 0.0
    tokens = {name: _tokens(event.get(name)) for name in TOKEN_FIELDS}
    if provider not in NET_INPUT_PROVIDERS:
        tokens["input_tokens"] = max(tokens["input_tokens"] - tokens["cache_read_tokens"] - tokens["cache_write_tokens"], 0)
    # A per-token call the provider sent no usage for has an unknown cost, not a zero one.
    known = cost_known(provider, model, cost) and (event.get("reported") is not False or billing(provider) != "api")
    record = UsageRecord(
        user_id=user_id, agent_id=agent_id, worker_task_id=worker_task_id, conversation_id=conversation_id,
        delegated_task_id=delegated_id, provider=(provider or "")[:32], model=model, billing=billing(provider),
        cost_usd=Decimal(str(round(cost, 8))), cost_known=known, **tokens,
    )
    session.add(record)
    return record


# ─── Reading ─────────────────────────────────────────────────────────────────

def _sums():
    record = UsageRecord
    return (
        func.count(record.id).label("calls"),
        func.coalesce(func.sum(record.input_tokens), 0).label("input_tokens"),
        func.coalesce(func.sum(record.output_tokens), 0).label("output_tokens"),
        func.coalesce(func.sum(record.cache_read_tokens), 0).label("cache_read_tokens"),
        func.coalesce(func.sum(record.cache_write_tokens), 0).label("cache_write_tokens"),
        func.coalesce(func.sum(record.cost_usd), 0).label("cost_usd"),
        func.coalesce(func.sum(case((record.cost_known.is_(False), 1), else_=0)), 0).cast(Integer).label("unpriced_calls"),
    )


def totals(row) -> dict:
    """The UsageTotals fields of a row selected with _sums()."""
    values = {name: int(getattr(row, name) or 0) for name in ("calls", *TOKEN_FIELDS, "unpriced_calls")}
    values["tokens"] = sum(values[name] for name in TOKEN_FIELDS)
    values["cost_usd"] = round(float(row.cost_usd or 0), 6)
    return values


def summary(session, user_id: int, since, timezone: str) -> dict:
    record = UsageRecord
    where = (record.user_id == user_id, record.created_at >= since)
    overall = session.execute(select(*_sums(), func.count(distinct(record.worker_task_id)).label("runs")).where(*where)).one()
    agents = session.execute(
        select(record.agent_id, Agent.name, func.count(distinct(record.worker_task_id)).label("runs"), *_sums())
        .outerjoin(Agent, Agent.id == record.agent_id).where(*where)
        .group_by(record.agent_id, Agent.name).order_by(func.sum(record.cost_usd).desc(), func.count(record.id).desc())).all()
    models = session.execute(
        select(record.provider, record.model, record.billing, *_sums()).where(*where)
        .group_by(record.provider, record.model, record.billing)
        .order_by(func.sum(record.cost_usd).desc(), func.count(record.id).desc())).all()
    day = func.date(func.timezone(timezone, record.created_at))
    daily = session.execute(
        select(day.label("day"), *_sums()).where(*where).group_by(day).order_by(day)).all()
    return {
        "runs": int(overall.runs or 0),
        "totals": totals(overall),
        "agents": [{"agent_id": row.agent_id, "name": row.name, "runs": int(row.runs or 0), **totals(row)} for row in agents],
        "models": [{"provider": row.provider, "model": row.model, "billing": row.billing, **totals(row)} for row in models],
        "daily": [{"date": row.day, "tokens": totals(row)["tokens"], "cost_usd": totals(row)["cost_usd"]} for row in daily],
    }


def recent_runs(session, user_id: int, limit: int, agent_id: int | None = None) -> list[dict]:
    record = UsageRecord
    query = (select(record.worker_task_id, func.min(record.created_at).label("started_at"),
                    func.max(record.model).label("model"), func.max(record.billing).label("billing"),
                    func.max(record.conversation_id).label("conversation_id"), func.max(record.agent_id).label("agent_id"),
                    func.max(record.delegated_task_id).label("task_id"), *_sums())
             .where(record.user_id == user_id, record.worker_task_id.is_not(None))
             .group_by(record.worker_task_id).order_by(func.min(record.created_at).desc()).limit(limit))
    if agent_id is not None:
        query = query.where(record.agent_id == agent_id)
    rows = session.execute(query).all()
    titles = dict(session.execute(select(Conversation.id, Conversation.title).where(
        Conversation.id.in_({row.conversation_id for row in rows if row.conversation_id}))).all())
    names = dict(session.execute(select(Agent.id, Agent.name).where(
        Agent.id.in_({row.agent_id for row in rows if row.agent_id}))).all())
    tasks = dict(session.execute(select(DelegatedTask.id, DelegatedTask.title).where(
        DelegatedTask.id.in_({row.task_id for row in rows if row.task_id}))).all())
    return [{
        "worker_task_id": row.worker_task_id, "conversation_id": row.conversation_id,
        "title": titles.get(row.conversation_id), "agent_id": row.agent_id, "agent_name": names.get(row.agent_id),
        "task_id": row.task_id, "task_title": tasks.get(row.task_id), "model": row.model, "billing": row.billing,
        "started_at": row.started_at, **totals(row),
    } for row in rows]


def by_worker_task(session, worker_task_ids) -> dict[int, dict]:
    """Usage of each run, keyed by its worker task: for the replies in a conversation."""
    ids = [item for item in worker_task_ids if item is not None]
    if not ids:
        return {}
    record = UsageRecord
    rows = session.execute(select(record.worker_task_id, func.max(record.model).label("model"),
                                  func.max(record.billing).label("billing"), *_sums())
                           .where(record.worker_task_id.in_(ids)).group_by(record.worker_task_id)).all()
    return {row.worker_task_id: {"model": row.model, "billing": row.billing, **totals(row)} for row in rows}
