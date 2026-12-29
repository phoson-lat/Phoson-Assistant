from datetime import datetime

from sqlalchemy import BigInteger, Boolean, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint, func, true
from sqlalchemy.orm import Mapped, mapped_column

from backend.models import agent as _agent  # noqa: F401  (registers the agents table for the foreign key)
from backend.models.user import Base


class AgentMemory(Base):
    """An agent's persistent Markdown notes, read into every conversation it runs.

    `version` increases on every write, so an edit made from the web app cannot
    silently overwrite notes the agent changed in the meantime.
    """
    __tablename__ = "agent_memories"

    agent_id: Mapped[int] = mapped_column(ForeignKey("agents.id", ondelete="CASCADE"), primary_key=True)
    content: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


class MemoryTopic(Base):
    """What an agent keeps about one subject, opened only when it is needed."""
    __tablename__ = "memory_topics"
    __table_args__ = (UniqueConstraint("agent_id", "name", name="uq_memory_topics_agent_name"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    agent_id: Mapped[int] = mapped_column(ForeignKey("agents.id", ondelete="CASCADE"), nullable=False)
    name: Mapped[str] = mapped_column(String(60), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


class MemoryRevision(Base):
    """One change to an agent's memory, kept so it can be read and undone."""
    __tablename__ = "memory_revisions"

    id: Mapped[int] = mapped_column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True)
    agent_id: Mapped[int] = mapped_column(ForeignKey("agents.id", ondelete="CASCADE"), nullable=False, index=True)
    # Null for the general notes.
    topic: Mapped[str | None] = mapped_column(String(60))
    before: Mapped[str] = mapped_column(Text, nullable=False)
    after: Mapped[str] = mapped_column(Text, nullable=False)
    # "agent" or "user".
    author: Mapped[str] = mapped_column(String(8), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class MemoryLearning(Base):
    """Whether a user's agent learns from their conversations on its own, and when it last did."""
    __tablename__ = "memory_learning"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=true())
    # Where the reviews run, so what they did can be read.
    conversation_id: Mapped[int | None] = mapped_column(ForeignKey("conversations.id", ondelete="SET NULL"))
    last_review_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_tidy_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
