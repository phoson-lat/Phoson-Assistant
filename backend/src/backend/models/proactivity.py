from datetime import datetime
from decimal import Decimal

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, Numeric, String, Text, false, func, true
from sqlalchemy.orm import Mapped, mapped_column

from backend.models.user import Base


class Proactivity(Base):
    """A user's background checks: what their primary agent looks at on its own, and when."""
    __tablename__ = "proactivity"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    # What the user asked to be watched, in their words.
    watch: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    suggestions: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
    interval_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=30, server_default="30")
    # Local hours, start included and end excluded.
    start_hour: Mapped[int] = mapped_column(Integer, nullable=False, default=8, server_default="8")
    end_hour: Mapped[int] = mapped_column(Integer, nullable=False, default=20, server_default="20")
    daily_budget_usd: Mapped[Decimal] = mapped_column(Numeric(8, 2), nullable=False, default=Decimal("0.50"), server_default="0.50")
    # Where the checks run; only what deserves attention is copied to the chat.
    conversation_id: Mapped[int | None] = mapped_column(ForeignKey("conversations.id", ondelete="SET NULL"))
    next_check_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_check_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_suggested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    brief_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    brief_hour: Mapped[int] = mapped_column(Integer, nullable=False, default=8, server_default="8")
    brief_voice: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    last_brief_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AgentNote(Base):
    """Something the primary agent means to follow up on."""
    __tablename__ = "agent_notes"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    content: Mapped[str] = mapped_column(String(500), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
