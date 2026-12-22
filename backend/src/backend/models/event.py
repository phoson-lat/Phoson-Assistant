from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Integer, String, Text, UniqueConstraint, func, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from backend.models.user import Base


class EventRecord(Base):
    """A stored backend.events.Event, kept to drop repeats and to show what arrived."""
    __tablename__ = "events"
    __table_args__ = (
        UniqueConstraint("user_id", "source", "external_id", name="uq_events_user_source_external"),
        Index("ix_events_user_source_received", "user_id", "source", "received_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    source: Mapped[str] = mapped_column(String(32), nullable=False)
    type: Mapped[str] = mapped_column(String(100), nullable=False)
    external_id: Mapped[str] = mapped_column(String(200), nullable=False)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    subject: Mapped[str] = mapped_column(String(300), nullable=False, default="", server_default="")
    title: Mapped[str] = mapped_column(String(300), nullable=False, default="", server_default="")
    actor: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    url: Mapped[str] = mapped_column(String(500), nullable=False, default="", server_default="")
    attributes: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb"))
    # Erased after backend.events.pipeline.BODY_RETENTION.
    body: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    coalesce: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=text("true"))
    outcome: Mapped[str] = mapped_column(String(32), nullable=False)
