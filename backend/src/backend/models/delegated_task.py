from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint, func, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from backend.models.agent import Agent
from backend.models.user import Base


class DelegatedTask(Base):
    """User-facing durable task with its own conversation, owned by one of the user's agents."""
    __tablename__ = "delegated_tasks"
    __table_args__ = (
        UniqueConstraint("conversation_id", name="uq_delegated_tasks_conversation_id"),
        UniqueConstraint("webhook_token_digest", name="uq_delegated_tasks_webhook_token_digest"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    conversation_id: Mapped[int] = mapped_column(ForeignKey("conversations.id", ondelete="CASCADE"), nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    instructions: Mapped[str] = mapped_column(Text, nullable=False)
    # An agent that owns tasks cannot be deleted until its tasks are deleted or moved.
    agent_id: Mapped[int] = mapped_column(ForeignKey("agents.id", ondelete="RESTRICT"), nullable=False, index=True)
    # Loaded in a separate query so locking a task row (FOR UPDATE) does not join or lock its agent.
    agent: Mapped[Agent] = relationship(lazy="selectin")
    trigger_kind: Mapped[str] = mapped_column(String(16), nullable=False, default="manual", server_default="manual")
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=text("true"))
    schedule_cron: Mapped[str | None] = mapped_column(String(120))
    schedule_timezone: Mapped[str | None] = mapped_column(String(64))
    next_run_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    last_run_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    webhook_token_digest: Mapped[str | None] = mapped_column(String(64))
    # For the "github" trigger: the repositories watched and the filters events must pass
    # (see backend.github.events).
    github_filter: Mapped[dict | None] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())
