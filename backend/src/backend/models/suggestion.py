from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Integer, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from backend.models.user import Base


class Suggestion(Base):
    """Something the agent proposes doing, until the user accepts or dismisses it."""
    __tablename__ = "suggestions"
    __table_args__ = (
        CheckConstraint("kind IN ('action', 'automation')", name="ck_suggestions_kind"),
        CheckConstraint("status IN ('pending', 'accepted', 'dismissed')", name="ck_suggestions_status"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(120), nullable=False)
    reason: Mapped[str] = mapped_column(String(300), nullable=False, default="", server_default="")
    # "action": done once. "automation": becomes a task the user reviews first.
    kind: Mapped[str] = mapped_column(String(12), nullable=False)
    # What the agent is asked to do if it is accepted.
    request: Mapped[str] = mapped_column(Text, nullable=False)
    cron: Mapped[str] = mapped_column(String(120), nullable=False, default="", server_default="")
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="pending", server_default="pending")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
