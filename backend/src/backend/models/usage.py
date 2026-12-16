from datetime import datetime
from decimal import Decimal

from sqlalchemy import BigInteger, Boolean, DateTime, ForeignKey, Index, Integer, Numeric, String, func, text
from sqlalchemy.orm import Mapped, mapped_column

from backend.models import agent as _agent  # noqa: F401  (registers the agents table for the foreign key)
from backend.models import delegated_task as _delegated_task  # noqa: F401
from backend.models import worker_task as _worker_task  # noqa: F401
from backend.models.user import Base

# How the user pays for a model: per token (api), through a subscription, or not at all (local).
BILLING = ("api", "subscription", "local")


class UsageRecord(Base):
    """The tokens one model call used and what it cost.

    Kept when the conversation, task or agent it belonged to is deleted, so past spend
    stays accurate.
    """
    __tablename__ = "usage_records"
    __table_args__ = (Index("ix_usage_records_user_created", "user_id", "created_at"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    agent_id: Mapped[int | None] = mapped_column(ForeignKey("agents.id", ondelete="SET NULL"), index=True)
    worker_task_id: Mapped[int | None] = mapped_column(ForeignKey("worker_tasks.id", ondelete="SET NULL"), index=True)
    conversation_id: Mapped[int | None] = mapped_column(ForeignKey("conversations.id", ondelete="SET NULL"))
    delegated_task_id: Mapped[int | None] = mapped_column(ForeignKey("delegated_tasks.id", ondelete="SET NULL"), index=True)
    provider: Mapped[str] = mapped_column(String(32), nullable=False)
    model: Mapped[str] = mapped_column(String(200), nullable=False)
    billing: Mapped[str] = mapped_column(String(16), nullable=False)
    # The uncached part of the input; cached tokens are counted in the cache columns only.
    input_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    output_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    cache_read_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    cache_write_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    cost_usd: Mapped[Decimal] = mapped_column(Numeric(14, 8), nullable=False, default=0, server_default="0")
    # False when the price of a per-token model is unknown, so its cost reads as unknown, not free.
    cost_known: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=text("true"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
