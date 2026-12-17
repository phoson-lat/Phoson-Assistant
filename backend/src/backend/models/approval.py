from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, Integer, String, func, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from backend.models import agent as _agent  # noqa: F401  (registers the agents table for the foreign key)
from backend.models import worker_task as _worker_task  # noqa: F401
from backend.models.user import Base

POLICIES = ("allow", "ask", "deny")
APPROVAL_STATUSES = ("pending", "approved", "rejected", "cancelled")


class ToolPolicy(Base):
    """The user's rule for one tool: run it, ask first, or never run it."""
    __tablename__ = "tool_policies"
    __table_args__ = (CheckConstraint("policy IN ('allow', 'ask', 'deny')", name="ck_tool_policies_policy"),)

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    tool_name: Mapped[str] = mapped_column(String(100), primary_key=True)
    policy: Mapped[str] = mapped_column(String(8), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


class Approval(Base):
    """A tool call an agent wants to make, waiting for the user's decision.

    The run that asked is paused (`waiting`) with its turn saved, and resumes once the
    approval is decided.
    """
    __tablename__ = "approvals"
    __table_args__ = (
        CheckConstraint("status IN ('pending', 'approved', 'rejected', 'answered', 'cancelled')", name="ck_approvals_status"),
        # A paused run waits for one decision at a time.
        Index("uq_approvals_pending_task", "worker_task_id", unique=True, postgresql_where=text("status = 'pending'")),
        Index("ix_approvals_user_status", "user_id", "status"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    worker_task_id: Mapped[int] = mapped_column(ForeignKey("worker_tasks.id", ondelete="CASCADE"), nullable=False, index=True)
    agent_id: Mapped[int | None] = mapped_column(ForeignKey("agents.id", ondelete="SET NULL"))
    tool_name: Mapped[str] = mapped_column(String(100), nullable=False)
    call_id: Mapped[str] = mapped_column(String(128), nullable=False)
    args: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending", server_default="pending")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # For ask_user: the user's answers, {question id: {"selected": [...], "other": "..."}}.
    answer: Mapped[dict | None] = mapped_column(JSONB)
