from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, Text, func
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
